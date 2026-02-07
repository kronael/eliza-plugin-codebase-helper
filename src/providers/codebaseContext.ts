import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';

// Per-message cache to avoid repeated searches for the same message
const resultCache = new Map<string, { result: ProviderResult; ts: number }>();
const CACHE_TTL_MS = 30_000; // 30s
const CACHE_MAX = 50;

// Check if this is likely a first/greeting message
function isGreeting(text: string): boolean {
  const greetings = [
    // Original greetings
    'hello', 'hi', 'hey', 'helo', 'help', 'start', '/start', 'yo', 'sup',
    // Time-based greetings
    'morning', 'afternoon', 'evening', 'night',
    'good morning', 'good afternoon', 'good evening', 'good night',
    // Formal/informal variations
    'greetings', 'howdy', 'hiya', 'heya', 'hoi', 'aloha',
    // Common casual
    'wassup', 'what\'s up', 'whats up',
    // Question variations
    'how are you', 'how do you do', 'how\'s it going',
    // Wave emoji
    '👋', '👍',
  ];
  const lower = text.toLowerCase().trim();
  return greetings.some((g) => lower === g || lower.startsWith(g + ' '));
}

interface UserCheckResult {
  isFirstTime: boolean;
  messageCount: number;
  error?: string;
}

async function isFirstTimeUser(
  runtime: IAgentRuntime,
  message: Memory
): Promise<UserCheckResult> {
  // Safety checks
  if (!message.entityId) {
    return { isFirstTime: false, messageCount: 0, error: 'no_entity_id' };
  }
  if (!message.roomId) {
    return { isFirstTime: false, messageCount: 0, error: 'no_room_id' };
  }

  try {
    // Query messages from this user in this room
    const userMessages = await runtime.getMemories({
      tableName: 'messages',
      roomId: message.roomId,
      entityId: message.entityId,
      count: 5,
      unique: false,
    });

    // Filter out current message (handle race condition)
    const previousMessages = userMessages.filter(m => m.id !== message.id);
    const messageCount = previousMessages.length;
    const isFirstTime = messageCount === 0;

    if (isFirstTime) {
      logger.info(
        `[CODEBASE_PROVIDER] First-time user detected: ${message.entityId}`
      );
    }

    return { isFirstTime, messageCount };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.error(`[CODEBASE_PROVIDER] Error checking user history: ${msg}`);
    return { isFirstTime: false, messageCount: 0, error: msg };
  }
}

// Check if message is asking about code
function isCodeQuestion(text: string): boolean {
  const codeKeywords = [
    'where',
    'find',
    'search',
    'show',
    'how',
    'what is',
    'explain',
    'function',
    'class',
    'file',
    'package',
    'runtime',
    'action',
    'service',
    'provider',
    'plugin',
    'code',
    'implement',
    'define',
    'located',
  ];
  const lower = text.toLowerCase();
  return codeKeywords.some((k) => lower.includes(k));
}

export const codebaseContextProvider: Provider = {
  name: 'codebaseContext',
  description: 'Provides codebase context and guidance for code questions',

  get: async (runtime: IAgentRuntime, message: Memory, state: State): Promise<ProviderResult> => {
    // Use resolved context if available (from conversationContextProvider)
    const resolvedContext = state?.data?.resolvedContext as {
      originalMessage?: string;
      resolvedQuestion?: string;
      isConfirmation?: boolean;
    } | undefined;

    const rawText = message.content?.text || '';
    const text = resolvedContext?.resolvedQuestion || rawText;
    const cacheKey = message.id || text.slice(0, 100);

    if (resolvedContext?.resolvedQuestion) {
      logger.info(`[CODEBASE_PROVIDER] Using resolved context: "${text.slice(0, 50)}"`);
    }

    // Return cached result for same message
    const cached = resultCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      logger.debug('[CODEBASE_PROVIDER] Cache hit');
      return cached.result;
    }

    logger.info({ text: text.slice(0, 50) }, '[CODEBASE_PROVIDER] Called');

    const cacheAndReturn = (result: ProviderResult): ProviderResult => {
      // Evict oldest if full
      if (resultCache.size >= CACHE_MAX) {
        const oldest = resultCache.keys().next().value;
        if (oldest) resultCache.delete(oldest);
      }
      resultCache.set(cacheKey, { result, ts: Date.now() });
      return result;
    };

    // Check if this is a first-time user
    const userCheck = await isFirstTimeUser(runtime, message);

    // Show first-contact intro if:
    // 1. Message is a greeting, OR
    // 2. User is first-time AND message is short/vague (<20 chars)
    const showFirstContact =
      isGreeting(text) ||
      (userCheck.isFirstTime && text.length < 20);

    if (showFirstContact) {
      const greetingType = isGreeting(text) ? 'greeting' : 'first_message';
      logger.info(
        `[CODEBASE_PROVIDER] Showing first contact (${greetingType}, ` +
        `first_time: ${userCheck.isFirstTime}, msg_count: ${userCheck.messageCount})`
      );

      const prompts = runtime.character?.settings?.prompts as any;
      const botName = prompts?.botName || 'CodeHelper';
      const botGreeting = prompts?.botGreeting || 'You are a codebase explorer assistant';
      const research = runtime.character?.settings?.research as any;
      const specialty = research?.githubOrg || null;

      // Add context about user status
      const userContext = userCheck.isFirstTime
        ? '\n- This is their first message - be extra welcoming!'
        : '';

      return cacheAndReturn({
        text: `
## First Contact

This is a ${userCheck.isFirstTime ? 'first-time user' : 'greeting message'}. Introduce yourself:
- ${botGreeting}${userContext}
- You can research any GitHub repo or codebase on demand
${specialty ? `- Your specialty is the ${specialty} ecosystem (repos already cloned and indexed)` : ''}
- You can search code, explain architecture, trace bugs
- Ask the user what they want to explore

Keep it short and energetic!
`.trim(),
      });
    }

    // Not a code question - minimal context
    if (!isCodeQuestion(text)) {
      logger.info('[CODEBASE_PROVIDER] Not a code question, returning minimal context');
      return cacheAndReturn({
        text: `
## Context
You have access to cloned repositories. If the user asks about code, you can search and show files.
`.trim(),
      });
    }

    logger.info('[CODEBASE_PROVIDER] Code question detected');

    // Code question - provide guidance for RESEARCH_NEEDED
    return cacheAndReturn({
      text: `
## Code Question Detected

For questions about external systems (ds-sam, validator-bonds, marinade repos):
- Use RESEARCH_NEEDED action for deep code research
- Check knowledge facts first (provided by knowledgeContext)

## Response Rules
- NEVER claim code behavior without citing specific file:line evidence
- If you don't have evidence, say "Let me research that" and use RESEARCH_NEEDED
- Be honest about uncertainty
`.trim(),
    });
  },
};
