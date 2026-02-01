import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { logger } from '@elizaos/core';
import { ResearchService } from '../services/researchService';
import { FactsService } from '../services/factsService';
import { CodebaseService } from '../services/codebaseService';

const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 5000;
const HIGH_SIMILARITY_THRESHOLD = 0.7;

const SHORT_AFFIRMATIVE =
  /^(yes|yeah|yep|sure|go|do it|please|ok|let'?s go|go ahead|absolutely|definitely)[\s!.]*$/i;

// Dedup cache: validate() fires 7+ times per message cycle
const validateCache = new Map<string, { result: boolean; ts: number }>();
const VALIDATE_CACHE_TTL = 30_000;

/**
 * Validate and sanitize question text
 */
function validateQuestion(text: string | undefined | null): {
  valid: boolean;
  question: string;
  error?: string;
} {
  if (!text || typeof text !== 'string') {
    return { valid: false, question: '', error: 'No question provided' };
  }

  const trimmed = text.trim();
  if (trimmed.length < MIN_QUESTION_LENGTH) {
    return {
      valid: false,
      question: '',
      error: `Question too short (min ${MIN_QUESTION_LENGTH} characters)`,
    };
  }

  if (trimmed.length > MAX_QUESTION_LENGTH) {
    return {
      valid: true,
      question: trimmed.slice(0, MAX_QUESTION_LENGTH),
    };
  }

  return { valid: true, question: trimmed };
}

/**
 * Check if question needs clarification before research.
 * Returns clarifying questions for ambiguous queries.
 */
function needsClarification(question: string): { needs: boolean; questions?: string[] } {
  const lower = question.toLowerCase();

  // Ambiguous patterns requiring clarification
  const ambiguousCases = [
    {
      keywords: ['setup', 'configure', 'install'],
      missing: ['mainnet', 'devnet', 'testnet'],
      questions: [
        'Which network? (mainnet/devnet/testnet)',
        'Is this for a new developer or existing one?',
      ],
    },
    {
      keywords: ['developer bonds', 'developer bond'],
      missing: ['cli', 'program', 'command'],
      questions: ['Do you need CLI commands or program integration?'],
    },
    {
      keywords: ['how', 'work'],
      minWords: 8,
      questions: ['What specific aspect? (architecture/setup/usage/troubleshooting)'],
    },
  ];

  for (const check of ambiguousCases) {
    const hasKeyword = check.keywords.some((kw) => lower.includes(kw));
    if (!hasKeyword) continue;

    // Check if clarification needed
    const needsContext =
      ('missing' in check && check.missing && !check.missing.some((m) => lower.includes(m))) ||
      ('minWords' in check && check.minWords && question.split(' ').length < check.minWords);

    if (needsContext) {
      return { needs: true, questions: check.questions };
    }
  }

  return { needs: false };
}

/**
 * Action triggered when the agent isn't confident about its knowledge.
 * Queues a research request for background processing.
 *
 * IMPORTANT FOR LLM: When using this action, craft a SPECIFIC, FOCUSED research question:
 *
 * ✅ GOOD research questions:
 * - "How does the plugin system register and initialize services in ElizaOS?"
 * - "What are the specific steps in the message processing flow from client to action handler?"
 * - "How do evaluators get triggered and what context do they receive?"
 *
 * ❌ BAD research questions (too vague):
 * - "How do plugins work?"
 * - "Tell me about the architecture"
 * - "What is ElizaOS?"
 *
 * Extract the CORE question from user's message. If they ask "how do I create a plugin?",
 * research "plugin creation process and required components in ElizaOS"
 */
export const researchNeededAction: Action = {
  name: 'RESEARCH_NEEDED',
  description:
    'Deep research for external systems and codebases. Clones repos, searches code, explores docs. ' +
    'IMPORTANT: When using this action, include <research_question>your specific question</research_question> in your XML response.',
  similes: [
    'need to research',
    'not sure about',
    'let me look into',
    'need more information',
    'research this',
    'investigate',
    'dig deeper',
    'explore thoroughly',
    'deep dive',
    'analyze in detail',
  ],

  validate: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<boolean> => {
    const rawText = message.content?.text;
    if (!rawText || typeof rawText !== 'string') {
      return false;
    }

    // Use resolved context if available (from conversationContextProvider)
    const resolvedContext = state?.data?.resolvedContext as {
      originalMessage?: string;
      resolvedQuestion?: string | null;
      isConfirmation?: boolean;
      resolutionFailed?: boolean;
    } | undefined;

    // If short message couldn't be resolved, don't offer research - ask for clarification instead
    if (resolvedContext?.isConfirmation && resolvedContext?.resolutionFailed) {
      logger.info('[research] validate: short message unresolvable, skipping research');
      validateCache.set(cacheKey, { result: false, ts: Date.now() });
      return false;
    }

    const text = resolvedContext?.resolvedQuestion || rawText;

    // Dedup: validate() fires multiple times per message cycle
    const cacheKey = text.slice(0, 100);
    const cached = validateCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < VALIDATE_CACHE_TTL) {
      return cached.result;
    }

    if (resolvedContext?.resolvedQuestion) {
      logger.info(`[research] validate using resolved: "${text.slice(0, 50)}"`);
    }

    const lowerText = text.toLowerCase().trim();

    // Skip greetings and common non-questions
    const skipPatterns = [
      'hello',
      'hi',
      'hey',
      'help',
      'start',
      'thanks',
      'thank you',
      'ok',
      'okay',
    ];
    if (skipPatterns.some((p) => lowerText === p)) {
      validateCache.set(cacheKey, { result: false, ts: Date.now() });
      return false;
    }

    // External system detection - keywords indicating external systems
    // These indicate user is asking about external systems, not this bot
    const researchSettings = runtime.character?.settings?.research as any;
    const externalKeywords = researchSettings?.externalKeywords || [
      'external',
      'upstream',
      'dependency',
      'library',
      'framework',
      'third-party',
      'api',
      'sdk',
    ];

    const isExternalQuestion = externalKeywords.some((kw: string) => lowerText.includes(kw));

    if (isExternalQuestion) {
      // Check if local codebase has it
      const service = runtime.getService<CodebaseService>('codebase');
      if (service) {
        try {
          const results = await service.search(text, { maxResults: 1 });
          if (results.length === 0) {
            // External topic + not in local code = FORCE RESEARCH
            logger.info('[research] external topic detected, forcing research');
            validateCache.set(cacheKey, { result: true, ts: Date.now() });
            return true;
          }
        } catch (error) {
          // Search failed - assume external and trigger research
          const msg = error instanceof Error ? error.message : String(error);
          logger.warn(`[research] codebase search failed during validation: ${msg}`);
          validateCache.set(cacheKey, { result: true, ts: Date.now() });
          return true;
        }
      }
    }

    // Strong triggers - always research regardless of facts
    const strongTriggers = [
      'research',
      'investigate',
      'dig deeper',
      'deep dive',
      'analyze in detail',
      'thorough',
      'comprehensive',
      'in depth',
      'full analysis',
    ];

    for (const trigger of strongTriggers) {
      if (lowerText.includes(trigger)) {
        logger.debug(`[research] strong trigger matched: ${trigger}`);
        validateCache.set(cacheKey, { result: true, ts: Date.now() });
        return true;
      }
    }

    // Check if we have relevant facts - auto-trigger if knowledge gap
    const factsService = runtime.getService<FactsService>('facts');
    if (!factsService) {
      logger.debug('[research] facts service not available, triggering research');
      validateCache.set(cacheKey, { result: true, ts: Date.now() });
      return true;
    }

    const factCount = factsService.getFactCount();
    if (factCount === 0) {
      logger.debug('[research] no facts loaded, triggering research');
      validateCache.set(cacheKey, { result: true, ts: Date.now() });
      return true;
    }

    // Search for relevant facts
    try {
      // Get threshold from character settings with default fallback
      const researchSettings = runtime.character?.settings?.research as any;
      const highSimThreshold = researchSettings?.knowledgeGapThreshold ?? HIGH_SIMILARITY_THRESHOLD;

      const facts = await factsService.search(text, 3);
      const hasGoodFacts =
        facts.length > 0 &&
        facts.some((f) => f.similarity != null && f.similarity > highSimThreshold);

      if (!hasGoodFacts) {
        const topSim = facts[0]?.similarity ?? 0;
        logger.debug(
          `[research] knowledge gap detected (top similarity: ${(topSim * 100).toFixed(0)}%)`
        );
        validateCache.set(cacheKey, { result: true, ts: Date.now() });
        return true;
      }

      // Have good facts - let LLM answer from knowledge
      validateCache.set(cacheKey, { result: false, ts: Date.now() });
      return false;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`[research] search failed during validation: ${msg}`);
      validateCache.set(cacheKey, { result: true, ts: Date.now() });
      return true;
    }
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state: State | undefined,
    _options: Record<string, unknown> | undefined,
    callback?: HandlerCallback,
    responses?: Memory[]
  ): Promise<ActionResult> => {
    logger.info('[research] HANDLER CALLED - starting research action');
    logger.info(`[research] message text: "${message.content?.text?.slice(0, 100)}"`);

    // Check for resolved context from conversationContextProvider (highest priority)
    const resolvedContext = state?.data?.resolvedContext as {
      originalMessage?: string;
      resolvedQuestion?: string | null;
      isConfirmation?: boolean;
      resolutionFailed?: boolean;
    } | undefined;

    if (resolvedContext?.resolvedQuestion) {
      logger.info(`[research] using pre-resolved context: "${resolvedContext.resolvedQuestion.slice(0, 80)}"`);
    }

    // Extract research_question from LLM response if available
    const llmResponse = responses?.[0]?.content;
    const llmResearchQuestion = typeof llmResponse?.research_question === 'string'
      ? llmResponse.research_question.trim()
      : null;

    if (llmResearchQuestion && llmResearchQuestion.length > 10) {
      logger.info(`[research] using LLM-formulated question: "${llmResearchQuestion.slice(0, 80)}"`);
    }

    // Priority: 1) LLM research_question, 2) resolved context, 3) raw message
    const rawText = message.content?.text;
    const questionSource = llmResearchQuestion || resolvedContext?.resolvedQuestion || rawText;
    const validation = validateQuestion(questionSource);
    if (!validation.valid) {
      logger.debug(`[research] validation failed: ${validation.error}`);
      return {
        success: false,
        error: validation.error || 'Invalid question',
      };
    }

    let question = validation.question;

    // Only do manual resolution if we don't have resolved context or LLM question
    const needsManualResolution = !llmResearchQuestion && !resolvedContext?.resolvedQuestion &&
      question.length < 20 && SHORT_AFFIRMATIVE.test(question);
    logger.info(`[research] needs manual resolution: ${needsManualResolution} (llmQ=${!!llmResearchQuestion}, resolved=${!!resolvedContext?.resolvedQuestion}, len=${question.length})`);

    if (needsManualResolution) {
      const memories = await runtime.getMemories({
        roomId: message.roomId,
        tableName: 'memories',
        count: 10,
        unique: false,
      });
      logger.info(`[research] got ${memories.length} memories for context resolution`);

      // Get recent conversation (both user and bot messages)
      const recentMessages = memories
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .slice(0, 6);

      // Build conversation context
      const conversationContext = recentMessages
        .reverse()
        .map(m => {
          const role = m.agentId === runtime.agentId ? 'Bot' : 'User';
          return `${role}: ${m.content?.text?.slice(0, 300) || ''}`;
        })
        .join('\n');

      logger.info(`[research] context length: ${conversationContext.length}`);

      if (conversationContext.length > 50) {
        const resolved = await runtime.generateText(
          `Given this conversation:\n\n${conversationContext}\n\nThe user just said "${question}" to confirm they want research.\n\nFormulate a specific, focused research question based on the conversation context. Output ONLY the question, nothing else.`,
          { modelType: 'TEXT_SMALL' }
        );
        const resolvedText = resolved?.text?.trim();
        logger.info(`[research] generateText returned: "${resolvedText?.slice(0, 80) || 'null'}"`);
        if (resolvedText && resolvedText.length > 10) {
          question = resolvedText;
          logger.info(
            `[research] resolved from context to: "${question.slice(0, 80)}"`
          );
        }
      } else {
        logger.warn(`[research] context too short (${conversationContext.length}), cannot resolve`);
      }
    }

    // Inform user what's being researched (especially after resolution)
    const originalText = message.content?.text?.trim() || '';
    if (question !== originalText && callback) {
      await callback({
        text: `🔍 Researching: *${question.slice(0, 120)}*`,
        action: 'RESEARCH_NEEDED',
      });
    }

    logger.info(`[research] validated question: "${question.slice(0, 100)}"`);

    // Check if clarification needed
    const clarificationCheck = needsClarification(question);
    if (clarificationCheck.needs && clarificationCheck.questions) {
      const questionsText = clarificationCheck.questions.map((q, i) => `${i + 1}. ${q}`).join('\n');

      logger.info('[research] clarification needed, asking user');
      await callback?.({
        text: `I'll research that for you! To make this most helpful, quick questions:\n\n${questionsText}\n\nJust answer briefly and I'll start the deep dive.`,
        action: 'RESEARCH_NEEDED',
      });

      // Don't queue yet - wait for clarification
      return {
        success: true,
        text: 'Clarification requested',
        values: { needsClarification: true, questions: clarificationCheck.questions },
      };
    }

    // Get research service
    logger.info('[research] getting research_processor service...');
    const researchService = runtime.getService<ResearchService>('research_processor');
    if (!researchService) {
      logger.warn('[research] service not available, falling back to direct queue');
      // Fall back to utility function if service not available
      const { queueResearch } = await import('../utils/research_utils');
      try {
        const request = await queueResearch(runtime, question, 'explicit', undefined, {
          roomId: message.roomId,
          entityId: message.entityId,
          worldId: message.worldId,
        });

        // Don't send message - LLM already generated response when deciding to use this action
        logger.info('[research] research queued (fallback path), LLM already notified user');

        return {
          success: true,
          text: 'Research started',
          values: {
            requestId: request.id,
            topic: request.topic,
          },
          data: { request },
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error(`[research] failed to queue: ${errorMessage}`);
        // Don't expose technical error to user
        return {
          success: false,
          error: errorMessage,
        };
      }
    }

    // Use service to queue request with validation
    try {
      logger.info(`[research] calling queueRequest with question: "${question.slice(0, 50)}"`);
      logger.info(`[research] context: roomId=${message.roomId}, entityId=${message.entityId}`);

      const request = await researchService.queueRequest(question, 'explicit', undefined, {
        roomId: message.roomId,
        entityId: message.entityId,
        worldId: message.worldId,
      });

      logger.info(
        `[research] queueRequest returned: ${request ? `id=${request.id}, status=${request.status}` : 'null'}`
      );

      if (!request) {
        logger.warn('[research] failed to queue request');
        // Don't send error to user - just silently fail
        return {
          success: false,
          error: 'Failed to queue research request',
        };
      }

      // Don't send message - LLM already generated response when deciding to use this action
      logger.info('[research] research queued, LLM already notified user');

      logger.info(`[research] returning success, requestId=${request.id}`);
      return {
        success: true,
        text: 'Research started',
        values: {
          requestId: request.id,
          topic: request.topic,
        },
        data: { request },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`[research] failed to queue via service: ${errorMessage}`);
      // Don't expose technical error to user
      return {
        success: false,
        error: errorMessage,
      };
    }
  },

  examples: [
    [
      { name: 'user', content: { text: 'How do plugins work in ElizaOS?' } },
      {
        name: 'CodeHelper',
        content: {
          text: "Let me dig into that for you - I'll explore the codebase and research this properly. This might take up to 5 minutes. I'll get back to you when I'm done!",
        },
      },
    ],
    [
      {
        name: 'user',
        content: { text: 'Can you investigate how the database adapter works?' },
      },
      {
        name: 'CodeHelper',
        content: {
          text: "Let me dig into that for you - I'll explore the codebase and research this properly. This might take up to 5 minutes. I'll get back to you when I'm done!",
        },
      },
    ],
    [
      {
        name: 'user',
        content: { text: 'I want to understand how message processing flows through the system' },
      },
      {
        name: 'CodeHelper',
        content: {
          text: "Let me dig into that for you - I'll explore the codebase and research this properly. This might take up to 5 minutes. I'll get back to you when I'm done!",
        },
      },
    ],
  ],
};
