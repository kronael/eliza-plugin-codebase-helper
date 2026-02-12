import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { isMetaQuestion } from '../utils/research_utils';

const SHORT_PATTERNS = /^(yes|yeah|yep|sure|go|do it|please|ok|okay|continue|go ahead|absolutely|definitely|let'?s go)[\s!.]*$/i;

// Patterns indicating unresolved context needing resolution
const UNRESOLVED_PATTERNS = {
  // Demonstrative pronouns (when used as objects, not subjects of full questions)
  pronouns: /\b(research|explain|tell me about|look into|investigate|analyze|check|find|show me|describe)\s+(that|this|it|those|these|them)\b/i,

  // Positional references
  positional: /\b(the above|the previous|the last one|the first one|what you said|what you mentioned|mentioned earlier|discussed before)\b/i,

  // Continuation/elaboration requests
  continuation: /^(more|tell me more|go on|continue|elaborate|expand on that|go deeper|keep going|and\?*)[\s!.?]*$/i,

  // Single-word follow-ups (questions about previous context)
  followUp: /^(why|how|when|where|meaning|example|really|seriously|and|but why|but how)[\s!.?]*$/i,

  // "What/how about" patterns
  whatAbout: /^(what about|how about|and what about|what of|speaking of|and also)\b/i,

  // Comparison/alternative references
  comparison: /\b(the other one|another one|the alternative|the second one|option [0-9]|instead of that)\b/i,

  // Short messages ending with unresolved object
  shortWithPronoun: /^.{0,30}\b(that|this|it)\s*[.?!]*$/i,
};

/**
 * Check if text matches any unresolved reference pattern
 */
function matchesUnresolvedPattern(text: string): boolean {
  return Object.values(UNRESOLVED_PATTERNS).some((pattern) => pattern.test(text));
}

// Cache to avoid re-resolving same message
const resolveCache = new Map<string, { resolved: string | null; ts: number }>();
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 50;

/**
 * Check if message is a short confirmation (yes, sure, go ahead)
 */
function isShortConfirmation(text: string): boolean {
  return text.length < 20 && SHORT_PATTERNS.test(text.trim());
}

/**
 * Check if message has unresolved references needing context
 * e.g., "research that", "tell me about it", "explain the above", "why?", "more"
 */
function hasUnresolvedReference(text: string): boolean {
  return matchesUnresolvedPattern(text);
}

/**
 * Check if message needs context resolution
 */
function needsContextResolution(text: string): boolean {
  return isShortConfirmation(text) || hasUnresolvedReference(text);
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
 * Provider that resolves messages needing context:
 * - Short confirmations (like "yes", "go", "sure")
 * - Unresolved references ("research that", "tell me about it", "explain the above")
 *
 * Runs early and stores resolved context in state.data.resolvedContext
 * for other providers and actions to use.
 */
export const conversationContextProvider: Provider = {
  name: 'conversationContext',
  description: 'Resolves short confirmations and unresolved references to full context',

  get: async (runtime: IAgentRuntime, message: Memory, state: State): Promise<ProviderResult> => {
    const text = message.content?.text?.trim() || '';

    // Meta questions get a clarification hint, not resolution
    if (isMetaQuestion(text)) {
      logger.info(`[conversationContext] meta question detected: "${text.slice(0, 50)}"`);
      if (state?.data) {
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: null,
          isConfirmation: false,
          resolutionFailed: true,
        };
      }
      return {
        text: '## Conversation Context\n' +
          'User asked a meta/reflexive question about your answers.\n' +
          'Do NOT research. Instead, reply directly addressing their concern.\n' +
          'If you cannot verify from existing context, ask:\n' +
          '"Which repo, file, or feature should I verify?"',
        data: { isMeta: true, resolutionFailed: true },
      };
    }

    if (!needsContextResolution(text)) {
      return { text: '' };
    }

    const isConfirmation = isShortConfirmation(text);

    // Check cache
    const cacheKey = `${message.roomId}:${text}`;
    const cached = resolveCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      logger.debug('[conversationContext] cache hit');
      if (cached.resolved && state?.data) {
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: cached.resolved,
          isConfirmation,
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
          isConfirmation,
        };
      } else {
        // Mark that we tried but failed - prevents research on unresolvable "yes"
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: null,
          isConfirmation,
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
