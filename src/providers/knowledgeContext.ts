import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { FactsService, Fact } from '../services/factsService';

/** High similarity threshold for primary/direct answer facts */
const HIGH_SIMILARITY = 0.7;
/** Lower threshold for context/related facts */
const LOW_SIMILARITY = 0.4;
/** Max primary facts (direct answers) */
const MAX_PRIMARY = 3;
/** Max context facts (related background) */
const MAX_CONTEXT = 5;
const MAX_FACT_DISPLAY_LENGTH = 500;
const MIN_QUERY_LENGTH = 3;

/**
 * Format facts for display in context.
 * Returns empty string if no valid facts.
 */
function formatFacts(facts: Fact[]): string {
  if (!Array.isArray(facts) || facts.length === 0) {
    return '';
  }

  return facts
    .filter((fact) => fact && fact.text && fact.path)
    .map((fact, i) => {
      const sim = fact.similarity != null ? ` (${(fact.similarity * 100).toFixed(0)}% match)` : '';
      const truncatedText =
        fact.text.length > MAX_FACT_DISPLAY_LENGTH
          ? fact.text.slice(0, MAX_FACT_DISPLAY_LENGTH) + '...'
          : fact.text;
      return `${i + 1}. [${fact.path}] ${truncatedText}${sim}`;
    })
    .join('\n');
}

/**
 * Provider that injects relevant knowledge from YAML facts files.
 * Uses FactsService for file-based knowledge management.
 */
export const knowledgeContextProvider: Provider = {
  name: 'knowledgeContext',
  description: 'Provides relevant codebase knowledge from facts files',
  dynamic: true,

  get: async (runtime: IAgentRuntime, message: Memory, _state: State): Promise<ProviderResult> => {
    const query = message.content?.text?.trim();
    if (!query || query.length < MIN_QUERY_LENGTH) {
      logger.debug('[knowledge] query too short, skipping search');
      return { text: '' };
    }

    const factsService = runtime.getService<FactsService>('facts');
    if (!factsService) {
      logger.debug('[knowledge] facts service not available');
      return {
        text: `
## Knowledge Status
Facts service not initialized. Knowledge base unavailable.
You should answer based on general knowledge, but be honest about uncertainty.
`,
      };
    }

    const factCount = factsService.getFactCount();
    if (factCount === 0) {
      return {
        text: `
## Knowledge Status
No facts loaded yet. Knowledge base is empty.
If you cannot answer confidently, the RESEARCH_NEEDED action will auto-trigger to gather information.
`,
      };
    }

    try {
      // Fetch more facts to split into primary and context
      const allFacts = await factsService.search(query, MAX_PRIMARY + MAX_CONTEXT);

      if (allFacts.length === 0) {
        return {
          text: `
## Knowledge Gap
No relevant facts found for this query.
Total facts available: ${factCount}

The RESEARCH_NEEDED action will auto-trigger to gather information about this topic.
`,
        };
      }

      // Split into primary (high similarity) and context (lower similarity)
      const primary = allFacts
        .filter((f) => f.similarity != null && f.similarity >= HIGH_SIMILARITY)
        .slice(0, MAX_PRIMARY);

      const context = allFacts
        .filter(
          (f) =>
            f.similarity != null &&
            f.similarity >= LOW_SIMILARITY &&
            f.similarity < HIGH_SIMILARITY
        )
        .slice(0, MAX_CONTEXT);

      const topSimilarity = allFacts[0]?.similarity ?? 0;

      // No high-confidence facts - trigger research
      if (primary.length === 0 && topSimilarity < LOW_SIMILARITY) {
        return {
          text: `
## Knowledge Gap
No relevant facts found (best match: ${(topSimilarity * 100).toFixed(0)}%).
Total facts available: ${factCount}

The RESEARCH_NEEDED action will auto-trigger to gather information about this topic.
`,
        };
      }

      // Build response with both tiers
      let result = '';

      if (primary.length > 0) {
        const formatted = formatFacts(primary);
        result += `
## Primary Knowledge (${(primary[0].similarity! * 100).toFixed(0)}%+ match)
These facts directly answer the question:

${formatted}
`;
      }

      if (context.length > 0) {
        const formatted = formatFacts(context);
        result += `
## Related Context (${LOW_SIMILARITY * 100}-${HIGH_SIMILARITY * 100}% match)
Additional background that may be helpful:

${formatted}
`;
      }

      // If only context facts (no primary), note lower confidence
      if (primary.length === 0 && context.length > 0) {
        result += `
Note: No high-confidence facts found. The RESEARCH_NEEDED action may auto-trigger for deeper research.
`;
      } else {
        result += `
Use these facts to answer accurately. If insufficient, suggest the user ask for deeper research.
`;
      }

      logger.debug(`[knowledge] found ${primary.length} primary, ${context.length} context facts`);
      return { text: result };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`[knowledge] search error: ${msg}`);
      return {
        text: `
## Knowledge Status
Error searching facts: ${msg}
Answer based on general knowledge, but be honest about uncertainty.
`,
      };
    }
  },
};
