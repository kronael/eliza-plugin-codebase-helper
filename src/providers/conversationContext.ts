import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';

const SHORT_PATTERNS = /^(yes|yeah|yep|sure|go|do it|please|ok|okay|continue|go ahead|absolutely|definitely|let'?s go)[\s!.]*$/i;

// Cache to avoid re-resolving same message
const resolveCache = new Map<string, { resolved: string | null; ts: number }>();
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 50;

function isShortMessage(text: string): boolean {
  return text.length < 20 && SHORT_PATTERNS.test(text.trim());
}

async function resolveFromContext(
  runtime: IAgentRuntime,
  message: Memory
): Promise<string | null> {
  const memories = await runtime.getMemories({
    roomId: message.roomId,
    tableName: 'memories',
    count: 10,
    unique: false,
  });

  if (memories.length < 2) {
    logger.debug('[conversationContext] not enough memories for resolution');
    return null;
  }

  const recentMessages = memories
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
    .slice(0, 6);

  const context = recentMessages
    .reverse()
    .map((m) => {
      const role = m.agentId === runtime.agentId ? 'Bot' : 'User';
      return `${role}: ${m.content?.text?.slice(0, 300) || ''}`;
    })
    .join('\n');

  if (context.length < 50) {
    logger.debug('[conversationContext] context too short for resolution');
    return null;
  }

  logger.info(`[conversationContext] resolving "${message.content?.text}" from ${memories.length} memories`);

  try {
    const resolved = await runtime.generateText(
      `Given this conversation:\n\n${context}\n\nThe user just said "${message.content?.text}" to confirm they want something.\n\nWhat is the actual question or request they're confirming? Extract the specific topic/question from the conversation.\n\nOutput ONLY the question/request, nothing else. Be specific and include key terms.`,
      { modelType: 'TEXT_SMALL' }
    );

    const resolvedText = resolved?.text?.trim();
    if (resolvedText && resolvedText.length > 10 && resolvedText.length < 500) {
      logger.info(`[conversationContext] resolved to: "${resolvedText.slice(0, 80)}"`);
      return resolvedText;
    }

    logger.warn('[conversationContext] resolution returned invalid result');
    return null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`[conversationContext] resolution failed: ${msg}`);
    return null;
  }
}

/**
 * Provider that resolves short confirmation messages (like "yes", "go", "sure")
 * to the full question/request from conversation context.
 *
 * Runs early and stores resolved context in state.data.resolvedContext
 * for other providers and actions to use.
 */
export const conversationContextProvider: Provider = {
  name: 'conversationContext',
  description: 'Resolves short confirmation messages to full context from conversation history',

  get: async (runtime: IAgentRuntime, message: Memory, state: State): Promise<ProviderResult> => {
    const text = message.content?.text?.trim() || '';

    if (!isShortMessage(text)) {
      return { text: '' };
    }

    // Check cache
    const cacheKey = `${message.roomId}:${text}`;
    const cached = resolveCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      logger.debug('[conversationContext] cache hit');
      if (cached.resolved && state?.data) {
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: cached.resolved,
          isConfirmation: true,
        };
      }
      return {
        text: cached.resolved
          ? `## Conversation Context\nUser confirmed: "${cached.resolved}"`
          : '',
        data: { resolvedQuestion: cached.resolved },
      };
    }

    // Resolve from conversation history
    const resolved = await resolveFromContext(runtime, message);

    // Cache result
    if (resolveCache.size >= CACHE_MAX) {
      const oldest = resolveCache.keys().next().value;
      if (oldest) resolveCache.delete(oldest);
    }
    resolveCache.set(cacheKey, { resolved, ts: Date.now() });

    // Store in state for other providers/actions
    if (state?.data) {
      if (resolved) {
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: resolved,
          isConfirmation: true,
        };
      } else {
        // Mark that we tried but failed - prevents research on unresolvable "yes"
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: null,
          isConfirmation: true,
          resolutionFailed: true,
        };
        logger.info('[conversationContext] marked as unresolvable short message');
      }
    }

    return {
      text: resolved
        ? `## Conversation Context\nUser confirmed: "${resolved}"`
        : '## Conversation Context\nShort message without clear context - ask user to clarify.',
      data: { resolvedQuestion: resolved, resolutionFailed: !resolved },
    };
  },
};
