import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { FactsService, Fact } from '../services/factsService';
import { ResearchService } from '../services/researchService';
import { isMetaQuestion, isVagueQuery } from '../utils/research_utils';

/** High similarity threshold for primary/direct answer facts */
const HIGH_SIMILARITY = 0.9;
/** Medium threshold for context/related facts */
const MEDIUM_SIMILARITY = 0.7;
/** Lower threshold for weak matches */
const LOW_SIMILARITY = 0.4;
/** Max primary facts (direct answers) */
const MAX_PRIMARY = 3;
/** Max context facts (related background) */
const MAX_CONTEXT = 5;
const MIN_QUERY_LENGTH = 3;

/**
 * Get similarity thresholds from character settings with fallback to defaults.
 */
function getSimilarityThresholds(runtime: IAgentRuntime): { high: number; medium: number; low: number } {
  const researchSettings = runtime.character?.settings?.research as any;
  return {
    high: researchSettings?.knowledgeGapThreshold ?? HIGH_SIMILARITY,
    medium: researchSettings?.contextSimilarityThreshold ?? MEDIUM_SIMILARITY,
    low: LOW_SIMILARITY,
  };
}

/**
 * Queue research when facts are insufficient.
 * Returns true if research was queued.
 */
async function queueAutoResearch(
  runtime: IAgentRuntime,
  query: string,
  message: Memory,
  reason: string
): Promise<boolean> {
  // Block vague/meta queries from auto-triggering research
  if (isVagueQuery(query) || isMetaQuestion(query)) {
    logger.info(
      '[knowledge] blocking auto-research: ' +
      `vague/meta query "${query.slice(0, 50)}"`
    );
    return false;
  }

  const researchService = runtime.getService<ResearchService>('research_processor');
  if (!researchService) {
    logger.warn('[knowledge] research service not available for auto-queue');
    return false;
  }

  logger.info(`[knowledge] auto-queuing research: ${reason} (query: ${query.slice(0, 50)}...)`);

  await researchService.queueRequest(query, 'auto_knowledge_gap', undefined, {
    roomId: message.roomId,
    entityId: message.entityId,
    worldId: message.worldId,
  });

  return true;
}

/**
 * Format a fact as a summary (max 50 lines) for context loading.
 * Full fact can be read on demand via path reference.
 */
function formatFactSummary(fact: Fact): string {
  const header: string[] = [
    `topic: ${fact.topic || 'unknown'}`,
    `date: ${fact.date || 'unknown'}`,
  ];

  // Add verification status if present
  if (fact.verification) {
    const verif = fact.verification;
    header.push(`verification: ${verif.status} (${verif.confidence})`);
    header.push(`verified: ${verif.verified_count} of ${verif.verified_count + verif.rejected_count}`);
    if (verif.notes) {
      // Include verification notes in summary (max 3 lines)
      const notes = verif.notes.split('\n').slice(0, 3).join('\n');
      header.push(`notes: |\n  ${notes.replace(/\n/g, '\n  ')}`);
    }
  }

  // Truncate text to first 80 chars or first line
  const summary = fact.text.length > 80
    ? fact.text.slice(0, 80) + '...'
    : fact.text.split('\n')[0];

  header.push(`summary: ${summary}`);
  header.push(`read_full: facts/${fact.path}.yml`);

  const matchAttr = fact.similarity != null ? ` match="${(fact.similarity * 100).toFixed(0)}%"` : '';
  return `<fact path="${fact.path}"${matchAttr}>\n${header.join('\n')}\n</fact>`;
}

/**
 * Format facts as XML-wrapped summaries for LLM consumption.
 * Returns empty string if no valid facts.
 */
function formatFactsXml(facts: Fact[]): string {
  if (!Array.isArray(facts) || facts.length === 0) {
    return '';
  }

  return facts
    .filter((fact) => fact && fact.text && fact.path)
    .map((fact) => formatFactSummary(fact))
    .join('\n\n');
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
    const thresholds = getSimilarityThresholds(runtime);

    const query = message.content?.text?.trim();
    if (!query || query.length < MIN_QUERY_LENGTH) {
      logger.debug('[knowledge] query too short, skipping search');
      return { text: '' };
    }

    const factsService = runtime.getService<FactsService>('facts');
    const embeddingHealth = factsService?.getEmbeddingHealth?.();
    const embeddingNotice = embeddingHealth && !embeddingHealth.ok
      ? `
## NOTICE: Embedding model unavailable (using keyword fallback).
Reason: ${embeddingHealth.error}`
      : '';
    if (!factsService) {
      logger.debug('[knowledge] facts service not available');
      return {
        text: `${embeddingNotice}
## Knowledge Status
Facts service not initialized. Knowledge base unavailable.
You should answer based on general knowledge, but be honest about uncertainty.
`,
      };
    }

    const factCount = factsService.getFactCount();
    if (factCount === 0) {
      await queueAutoResearch(runtime, query, message, 'empty knowledge base');
      return {
        text: `${embeddingNotice}
## Research Queued
No facts loaded yet. Research is now running to gather information.
Acknowledge to user that you're researching and will follow up with findings.
Do NOT guess or make claims - wait for research results.
`,
      };
    }

    try {
      // Fetch more facts to split into primary and context
      const allFacts = await factsService.search(query, MAX_PRIMARY + MAX_CONTEXT);

      if (allFacts.length === 0) {
        await queueAutoResearch(runtime, query, message, 'no matching facts');
        return {
          text: `${embeddingNotice}
## Research Queued
No relevant facts found for this query. Research is now running.
Total facts available: ${factCount}

Acknowledge to user that you're researching and will follow up with findings.
Do NOT guess or make claims - wait for research results.
`,
        };
      }

      // Split into three tiers: primary (90%+), context (70-90%), weak (40-70%)
      const primary = allFacts
        .filter((f) => f.similarity != null && f.similarity >= thresholds.high)
        .slice(0, MAX_PRIMARY);

      const context = allFacts
        .filter(
          (f) =>
            f.similarity != null && f.similarity >= thresholds.medium && f.similarity < thresholds.high
        )
        .slice(0, MAX_CONTEXT);

      const weak = allFacts
        .filter(
          (f) =>
            f.similarity != null && f.similarity >= thresholds.low && f.similarity < thresholds.medium
        )
        .slice(0, MAX_CONTEXT);

      const topSimilarity = allFacts[0]?.similarity ?? 0;

      // No high-confidence facts - trigger research
      if (primary.length === 0 && topSimilarity < thresholds.medium) {
        await queueAutoResearch(runtime, query, message, `low similarity (${(topSimilarity * 100).toFixed(0)}%)`);
        return {
          text: `${embeddingNotice}
## Research Queued
No high-confidence facts found (best match: ${(topSimilarity * 100).toFixed(0)}%). Research is now running.
Total facts available: ${factCount}

Acknowledge to user that you're researching and will follow up with findings.
Do NOT guess or make claims - wait for research results.
`,
        };
      }

      // Build response with three tiers
      let result = '';

      if (primary.length > 0) {
        const formatted = formatFactsXml(primary);
        result += `
## Primary Knowledge (High Confidence: ${(primary[0].similarity! * 100).toFixed(0)}%+ match, ≥90%)

${formatted}
`;
      }

      if (context.length > 0) {
        const formatted = formatFactsXml(context);
        // If only context facts (no primary), add explicit warning
        if (primary.length === 0) {
          result += `
## NOTICE: Only Medium-Confidence Context Available (70-90% match)

The following context may be related but is NOT sufficient for a confident answer.
You MUST use RESEARCH_NEEDED action if asked for specific details.

${formatted}
`;
        } else {
          result += `
## Related Context (70-90% match)

${formatted}
`;
        }
      }

      if (weak.length > 0) {
        const formatted = formatFactsXml(weak);
        result += `
## Weak Matches (40-70% match)

These facts have low similarity and should not be used for answering.
Included for potential context only.

${formatted}
`;
      }

      // If no primary facts, queue research for better answers
      if (primary.length === 0 && (context.length > 0 || weak.length > 0)) {
        await queueAutoResearch(runtime, query, message, 'no high-confidence facts (≥90%)');
        result += `
Note: Research is now running to find high-confidence answers.
Acknowledge to user that you're researching and will follow up with findings.
Do NOT attempt to answer from medium/low-confidence context alone.
`;
      } else if (primary.length > 0) {
        result += `

You have access to ${primary.length + context.length + weak.length} relevant knowledge facts (summaries shown above).

To read the full fact, use the Read tool with the path shown (e.g., "facts/research/testing.yml").
This loads the complete findings with all details.

You are encouraged to:
1. Read full facts when you need complete information
2. Improve fact quality when you find issues
3. Request re-research if facts are outdated

Use these facts to answer accurately. If insufficient, suggest the user ask for deeper research.
`;
      }

      logger.debug(`[knowledge] found ${primary.length} primary, ${context.length} context, ${weak.length} weak facts`);
      return {
        data: {
          factCount,
          primaryCount: primary.length,
          contextCount: context.length,
          weakCount: weak.length,
          hasHighConfidenceFacts: primary.length > 0,
        },
        text: result,
      };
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
