import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import type { ResolvedContext } from '../types';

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
    const resolvedContext = state?.data?.resolvedContext as ResolvedContext | undefined;

    const rawText = message.content?.text || '';
    const text = resolvedContext?.resolvedQuestion || rawText;
    const cacheKey = message.id || text.slice(0, 100);

    const cached = resultCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.result;
    }

    const cacheAndReturn = (result: ProviderResult): ProviderResult => {
      // Evict oldest if full
      if (resultCache.size >= CACHE_MAX) {
        const oldest = resultCache.keys().next().value;
        if (oldest) resultCache.delete(oldest);
      }
      resultCache.set(cacheKey, { result, ts: Date.now() });
      return result;
    };

    if (isGreeting(text)) {
      const prompts = runtime.character?.settings?.prompts as any;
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

    if (!isCodeQuestion(text)) {
      return cacheAndReturn({
        text: `
## Context
You have access to cloned repositories. If the user asks about code, you can search and show files.
`.trim(),
      });
    }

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
