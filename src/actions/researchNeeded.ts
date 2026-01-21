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

// Re-export for backwards compatibility
export { queueResearch } from '../utils/research_utils';

const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 5000;
const MIN_MESSAGE_LENGTH = 10;
const HIGH_SIMILARITY_THRESHOLD = 0.7;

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
 * Action triggered when the agent isn't confident about its knowledge.
 * Queues a research request for background processing.
 */
export const researchNeededAction: Action = {
  name: 'RESEARCH_NEEDED',
  description: 'Trigger background research when knowledge is insufficient to answer confidently',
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

  validate: async (runtime: IAgentRuntime, message: Memory, _state?: State): Promise<boolean> => {
    const text = message.content?.text;
    if (!text || typeof text !== 'string') {
      return false;
    }

    // Skip very short messages
    if (text.length < MIN_MESSAGE_LENGTH) {
      return false;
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
      return false;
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
        return true;
      }
    }

    // Check if we have relevant facts - auto-trigger if knowledge gap
    const factsService = runtime.getService<FactsService>('facts');
    if (!factsService) {
      // No facts service = definitely need research
      logger.debug('[research] facts service not available, triggering research');
      return true;
    }

    const factCount = factsService.getFactCount();
    if (factCount === 0) {
      // No facts loaded at all
      logger.debug('[research] no facts loaded, triggering research');
      return true;
    }

    // Search for relevant facts
    try {
      const facts = await factsService.search(text, 3);
      const hasGoodFacts =
        facts.length > 0 &&
        facts.some((f) => f.similarity != null && f.similarity > HIGH_SIMILARITY_THRESHOLD);

      if (!hasGoodFacts) {
        const topSim = facts[0]?.similarity ?? 0;
        logger.debug(
          `[research] knowledge gap detected (top similarity: ${(topSim * 100).toFixed(0)}%)`
        );
        return true;
      }

      // Have good facts - let LLM answer from knowledge
      return false;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`[research] search failed during validation: ${msg}`);
      // On search failure, trigger research to be safe
      return true;
    }
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    _state: State | undefined,
    _options: Record<string, unknown> | undefined,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    // Validate question
    const validation = validateQuestion(message.content?.text);
    if (!validation.valid) {
      const errorMsg = validation.error || 'Invalid question';
      await callback?.({ text: `Cannot research: ${errorMsg}` });
      return {
        success: false,
        error: errorMsg,
      };
    }

    const question = validation.question;

    // Get research service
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

        await callback?.({
          text: `I need to research this topic more thoroughly. I've queued a research request for "${request.topic}". I'll have a better answer once the research is complete.`,
          action: 'RESEARCH_NEEDED',
        });

        return {
          success: true,
          text: 'Research request queued',
          values: {
            requestId: request.id,
            topic: request.topic,
          },
          data: { request },
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.error(`[research] failed to queue: ${errorMessage}`);
        await callback?.({
          text: `Failed to queue research request: ${errorMessage}`,
        });
        return {
          success: false,
          error: errorMessage,
        };
      }
    }

    // Use service to queue request with validation
    try {
      const request = await researchService.queueRequest(question, 'explicit', undefined, {
        roomId: message.roomId,
        entityId: message.entityId,
        worldId: message.worldId,
      });

      if (!request) {
        await callback?.({
          text: 'Unable to queue research request. The request may be invalid or the queue may be full.',
        });
        return {
          success: false,
          error: 'Failed to queue research request',
        };
      }

      await callback?.({
        text: `I need to research this topic more thoroughly. I've queued a research request for "${request.topic}". I'll have a better answer once the research is complete.`,
        action: 'RESEARCH_NEEDED',
      });

      return {
        success: true,
        text: 'Research request queued',
        values: {
          requestId: request.id,
          topic: request.topic,
        },
        data: { request },
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error(`[research] failed to queue via service: ${errorMessage}`);
      await callback?.({
        text: `Failed to queue research request: ${errorMessage}`,
      });
      return {
        success: false,
        error: errorMessage,
      };
    }
  },

  examples: [
    [
      { name: 'user', content: { text: 'I need you to research how plugins work' } },
      {
        name: 'CodeHelper',
        content: {
          text: 'I need to research this topic more thoroughly. I\'ve queued a research request for "plugins".',
        },
      },
    ],
    [
      {
        name: 'user',
        content: { text: 'Can you investigate the database adapter implementation?' },
      },
      {
        name: 'CodeHelper',
        content: {
          text: 'I need to research this topic more thoroughly. I\'ve queued a research request for "database".',
        },
      },
    ],
  ],
};
