import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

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

// Extract search terms from message
function extractSearchTerms(text: string): string[] {
  const terms: string[] = [];

  // Quoted terms
  const quoted = text.match(/["']([^"']+)["']/g);
  if (quoted) terms.push(...quoted.map((q) => q.replace(/["']/g, '')));

  // Code terms (PascalCase, camelCase, snake_case)
  const codeTerms = text.match(
    /\b[A-Z][a-zA-Z0-9]*(?:[A-Z][a-z]+)+\b|\b[a-z]+(?:[A-Z][a-z]+)+\b|\b[a-z]+_[a-z_]+\b/g
  );
  if (codeTerms) terms.push(...codeTerms);

  // File paths
  const paths = text.match(/[\w\-./]+\.(ts|tsx|js|json|md)\b/g);
  if (paths) terms.push(...paths);

  // Keywords after question words (broader pattern)
  const qMatch = text.match(
    /(?:where|what|how|find|show|search|explain)\s+(?:\w+\s+)*?(?:the\s+)?(\w{3,})/i
  );
  if (qMatch && qMatch[1]) terms.push(qMatch[1]);

  return [...new Set(terms)].filter((t) => t.length > 2);
}

// Extract domain keywords from text using configurable keyword list
function extractDomainKeywords(text: string, keywords: string[]): string[] {
  const lower = text.toLowerCase();
  return keywords.filter((keyword) => lower.includes(keyword.toLowerCase()));
}

export const codebaseContextProvider: Provider = {
  name: 'codebaseContext',
  description: 'Provides codebase context and search results when relevant',

  get: async (runtime: IAgentRuntime, message: Memory, state: State): Promise<ProviderResult> => {
    const text = message.content?.text || '';
    const cacheKey = message.id || text.slice(0, 100);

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

    const service = runtime.getService<CodebaseService>('codebase');
    logger.debug(
      { hasService: !!service, root: service?.getConfig()?.rootPath },
      '[CODEBASE_PROVIDER] Service check'
    );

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

    logger.info('[CODEBASE_PROVIDER] Code question detected, searching...');

    // Code question - search proactively
    let searchResults = '';
    let foundResults = false;
    if (service) {
      // Extract search terms from patterns + configurable domain keywords
      const patternTerms = extractSearchTerms(text);
      const domainKeywords = service.getConfig()?.domainKeywords || [];
      const domainTerms = extractDomainKeywords(text, domainKeywords);
      const terms = [...new Set([...patternTerms, ...domainTerms])];
      logger.debug(
        { terms, patternTerms, domainTerms },
        '[CODEBASE_PROVIDER] Code question, searching'
      );

      for (const term of terms.slice(0, 3)) {
        try {
          const results = await service.search(term, { maxResults: 5, contextLines: 1 });
          if (results.length > 0) {
            foundResults = true;
            searchResults += `\n### "${term}" found in:\n`;
            for (const r of results.slice(0, 3)) {
              searchResults += `- ${r.file}:${r.line} - \`${r.content.trim().substring(0, 80)}\`\n`;
            }
          }
        } catch (e) {
          logger.debug({ error: e, term }, '[CODEBASE_PROVIDER] Search error');
        }
      }
    }

    // Check if this seems like a complex/deep question
    const lower = text.toLowerCase();
    const isComplex =
      text.length > 80 ||
      lower.includes('how does') ||
      lower.includes('why') ||
      lower.includes('architecture') ||
      lower.includes('design') ||
      lower.includes('pattern') ||
      lower.includes('explain');

    // Build response hints
    let responseHint = '';
    if (!foundResults) {
      responseHint = `
**No results found.** Help the user:
- Ask them to be more specific
- Suggest terms they might search for
- Offer to do deep research: "Want me to dig deeper? Say 'research [topic]'"`;
    } else if (isComplex) {
      responseHint = `
**Complex question detected.** After answering what you can:
- Mention you can do deeper research
- Suggest: "Want me to dig deeper? Say 'research [topic]' for thorough analysis!"`;
    }

    return cacheAndReturn({
      text: `
## Codebase Search Results
${searchResults || '\nNo specific code matches found.'}
${responseHint}

## Response Rules
- ONLY reference code you can see above - never make up paths
- Provide file:line when referencing code
- Be honest when you don't have enough info
- Suggest research for complex topics you can't fully answer
`.trim(),
    });
  },
};
