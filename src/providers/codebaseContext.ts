import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';

// Per-message cache to avoid repeated searches for the same message
const resultCache = new Map<string, { result: ProviderResult; ts: number }>();
const CACHE_TTL_MS = 30_000; // 30s
const CACHE_MAX = 50;

// Check if this is likely a first/greeting message
function isGreeting(text: string): boolean {
  const greetings = ['hello', 'hi', 'hey', 'helo', 'help', 'start', '/start', 'yo', 'sup'];
  const lower = text.toLowerCase().trim();
  return greetings.some((g) => lower === g || lower.startsWith(g + ' '));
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

    // First message / greeting - provide intro
    if (isGreeting(text)) {
      logger.info('[CODEBASE_PROVIDER] Detected greeting, returning intro');
      const prompts = runtime.character?.settings?.prompts as any;
      const botName = prompts?.botName || 'CodeHelper';
      const botGreeting = prompts?.botGreeting || 'You are a codebase explorer assistant';
      const research = runtime.character?.settings?.research as any;
      const specialty = research?.githubOrg || null;
      return cacheAndReturn({
        text: `
## First Contact

This is a greeting or first message. Introduce yourself:
- ${botGreeting}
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
