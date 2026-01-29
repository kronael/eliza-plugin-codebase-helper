import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';

// Greetings that don't need context resolution
const GREETING = /^(hi|hello|hey|help|start|thanks|thank you)[\s!.]*$/i;

// Words that reference something from context (unresolved references)
const UNRESOLVED_REF =
  /\b(that|this|it|they|them|those|these|one|same|previous|above|earlier|before|mentioned|more|again|another|also|too|continue|elaborate|expand|detail|deeper|instead|rather|different|other|like that|unlike|similar|better|worse|repeat|recap|summarize)\b/i;

// Clear questions with explicit subject (don't need resolution)
const CLEAR_QUESTION = /\b(how|what|where|why|when|which|who)\s+\w{4,}/i;

const resolveCache = new Map<string, { resolved: string | null; ts: number }>();
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 50;

/**
 * Detect if message needs context resolution from conversation history.
 * Returns true for short messages or longer messages with unresolved references.
 */
function needsContextResolution(text: string): boolean {
  const t = text.trim();
  if (GREETING.test(t)) return false;
  if (t.length < 25) return true;
  // Longer message with unresolved reference and no clear subject
  return UNRESOLVED_REF.test(t) && !CLEAR_QUESTION.test(t);
}

async function resolveFromContext(
  runtime: IAgentRuntime,
  message: Memory
): Promise<string | null> {
  const memories = await runtime.getMemories({
    roomId: message.roomId,
    tableName: 'messages',
    count: 10,
    unique: false,
  });

  if (memories.length < 2) {
    logger.info(`[context] skip: only ${memories.length} memories`);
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
    logger.info(`[context] skip: context too short (${context.length} chars)`);
    return null;
  }

  try {
    const resolved = await runtime.generateText(
      `Given this conversation:\n\n${context}\n\nThe user just said "${message.content?.text}" to confirm they want something.\n\nWhat is the actual question or request they're confirming? Extract the specific topic/question from the conversation.\n\nOutput ONLY the question/request, nothing else. Be specific and include key terms.`,
      { modelType: 'TEXT_SMALL' }
    );

    // Strip XML tags from response (model may wrap in <response> etc)
    const rawText = resolved?.text?.trim() || '';
    const resolvedText = rawText.replace(/<[^>]+>/g, '').trim();
    if (resolvedText && resolvedText.length > 10 && resolvedText.length < 500) {
      logger.info(`[context] resolved "${message.content?.text}" -> "${resolvedText.slice(0, 60)}"`);
      return resolvedText;
    }
    logger.info(`[context] no valid resolution (len=${resolvedText?.length || 0})`);
    return null;
  } catch (error) {
    logger.warn(`[context] resolution failed: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

export const conversationContextProvider: Provider = {
  name: 'conversationContext',
  description: 'Resolves short confirmation messages to full context from conversation history',

  get: async (runtime: IAgentRuntime, message: Memory, state: State): Promise<ProviderResult> => {
    const text = message.content?.text?.trim() || '';
    const needs = needsContextResolution(text);
    logger.info(`[context] check "${text.slice(0, 30)}" len=${text.length} needs=${needs}`);

    if (!needs) {
      return { text: '' };
    }

    const cacheKey = `${message.roomId}:${text}`;
    const cached = resolveCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      if (state?.data) {
        state.data.resolvedContext = cached.resolved
          ? {
              originalMessage: text,
              resolvedQuestion: cached.resolved,
              isConfirmation: true,
            }
          : {
              originalMessage: text,
              resolvedQuestion: null,
              isConfirmation: true,
              resolutionFailed: true,
            };
      }
      return {
        text: cached.resolved
          ? `## Conversation Context\nUser confirmed: "${cached.resolved}"`
          : '## Conversation Context\nShort message without clear context - ask user to clarify.',
        data: { resolvedQuestion: cached.resolved, resolutionFailed: !cached.resolved },
      };
    }

    const resolved = await resolveFromContext(runtime, message);

    if (resolveCache.size >= CACHE_MAX) {
      const oldest = resolveCache.keys().next().value;
      if (oldest) resolveCache.delete(oldest);
    }
    resolveCache.set(cacheKey, { resolved, ts: Date.now() });

    if (state?.data) {
      state.data.resolvedContext = {
        originalMessage: text,
        resolvedQuestion: resolved,
        isConfirmation: true,
        resolutionFailed: !resolved,
      };
    }

    return {
      text: resolved
        ? `## Conversation Context\nUser confirmed: "${resolved}"`
        : '## Conversation Context\nShort message without clear context - ask user to clarify.',
      data: { resolvedQuestion: resolved, resolutionFailed: !resolved },
    };
  },
};
