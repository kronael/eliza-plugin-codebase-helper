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
import type { ResolvedContext } from '../types';

const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 5000;
const HIGH_SIMILARITY_THRESHOLD = 0.7;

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

    // Use resolved context if available (set by MESSAGE_RECEIVED handler)
    const resolvedContext = (message.content as any)?.resolvedContext as
      | ResolvedContext
      | undefined;
    const text = resolvedContext?.resolvedQuestion || rawText;

    // Dedup: validate() fires multiple times per message cycle
    const cacheKey = text.slice(0, 100);

    if (resolvedContext?.isConfirmation && resolvedContext?.resolutionFailed) {
      validateCache.set(cacheKey, { result: false, ts: Date.now() });
      return false;
    }

    const cached = validateCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < VALIDATE_CACHE_TTL) {
      return cached.result;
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
            validateCache.set(cacheKey, { result: true, ts: Date.now() });
            return true;
          }
        } catch {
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
        validateCache.set(cacheKey, { result: true, ts: Date.now() });
        return true;
      }
    }

    const factsService = runtime.getService<FactsService>('facts');
    if (!factsService || factsService.getFactCount() === 0) {
      validateCache.set(cacheKey, { result: true, ts: Date.now() });
      return true;
    }

    try {
      const facts = await factsService.search(text, 3);
      const hasGoodFacts =
        facts.length > 0 &&
        facts.some((f) => f.similarity != null && f.similarity > HIGH_SIMILARITY_THRESHOLD);

      validateCache.set(cacheKey, { result: !hasGoodFacts, ts: Date.now() });
      return !hasGoodFacts;
    } catch {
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
    // Use resolved context if available (set by MESSAGE_RECEIVED handler)
    const resolvedContext = (message.content as any)?.resolvedContext as
      | ResolvedContext
      | undefined;

    const llmResponse = responses?.[0]?.content;
    const llmResearchQuestion = typeof llmResponse?.research_question === 'string'
      ? llmResponse.research_question.trim()
      : null;

    const rawText = message.content?.text;
    const questionSource = llmResearchQuestion || resolvedContext?.resolvedQuestion || rawText;
    const validation = validateQuestion(questionSource);
    if (!validation.valid) {
      return { success: false, error: validation.error || 'Invalid question' };
    }

    const question = validation.question;
    logger.info(`[research] question: "${question.slice(0, 80)}"`);

    const clarificationCheck = needsClarification(question);
    if (clarificationCheck.needs && clarificationCheck.questions) {
      const questionsText = clarificationCheck.questions.map((q, i) => `${i + 1}. ${q}`).join('\n');
      await callback?.({
        text: `To make this most helpful, quick questions:\n\n${questionsText}\n\nJust answer briefly and I'll start the deep dive.`,
        action: 'RESEARCH_NEEDED',
      });
      return {
        success: true,
        text: 'Clarification requested',
        values: { needsClarification: true, questions: clarificationCheck.questions },
      };
    }

    // Generate LLM start message
    const generateStartMessage = async (): Promise<string> => {
      try {
        const result = await runtime.generateText(
          `You're MARINADE ATLAS, an enthusiastic code research bot starting to research:
"${question.slice(0, 150)}"

Write a short (1-2 lines) message telling the user you're starting the research. Be specific about what you'll look into. High energy, one emoji, dev-friendly tone.

Output ONLY the message, no quotes.`,
          { modelType: 'TEXT_SMALL' }
        );
        let msg = result?.text?.trim()
          ?.replace(/^\s*<response>\s*/i, '')
          ?.replace(/\s*<\/response>\s*$/i, '')
          ?.trim();
        if (msg && msg.length >= 5) return msg;
      } catch { /* fall through */ }
      return `🔬 Diving into: ${question.slice(0, 80)}`;
    };

    const researchService = runtime.getService<ResearchService>('research_processor');
    if (!researchService) {
      const { queueResearch } = await import('../utils/research_utils');
      try {
        const request = await queueResearch(runtime, question, 'explicit', undefined, {
          roomId: message.roomId,
          entityId: message.entityId,
          worldId: message.worldId,
        });

        // Send LLM-generated start acknowledgment
        if (callback) {
          const startMsg = await generateStartMessage();
          await callback({ text: startMsg, action: 'RESEARCH_NEEDED' });
        }

        return {
          success: true,
          text: 'Research started',
          values: { requestId: request.id, topic: request.topic },
          data: { request },
        };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        logger.error(`[research] queue failed: ${msg}`);
        return { success: false, error: msg };
      }
    }

    try {
      const request = await researchService.queueRequest(question, 'explicit', undefined, {
        roomId: message.roomId,
        entityId: message.entityId,
        worldId: message.worldId,
      });

      if (!request) {
        return { success: false, error: 'Failed to queue research request' };
      }

      logger.info(`[research] queued id=${request.id}`);

      // Send LLM-generated start acknowledgment
      if (callback) {
        const startMsg = await generateStartMessage();
        await callback({ text: startMsg, action: 'RESEARCH_NEEDED' });
      }

      return {
        success: true,
        text: 'Research started',
        values: { requestId: request.id, topic: request.topic },
        data: { request },
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.error(`[research] queue failed: ${msg}`);
      return { success: false, error: msg };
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
