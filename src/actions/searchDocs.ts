import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

export const searchDocsAction: Action = {
  name: 'SEARCH_DOCS',
  description: 'Search through documentation files for information',
  similes: ['search docs', 'find in docs', 'documentation', 'how to', 'what is', 'explain'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const docTerms = ['doc', 'documentation', 'readme', 'how to', 'guide', 'tutorial', 'explain'];
    return docTerms.some((term) => text.includes(term));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const service = runtime.getService<CodebaseService>('codebase');
    if (!service) {
      await callback?.({ text: 'Codebase service not available.' });
      return { success: false, error: 'Service not found' };
    }

    const text = message.content?.text || '';
    // Extract search query
    const query = text
      .replace(/^(search|find|in)\s*(docs?|documentation)?\s*/i, '')
      .replace(/\?$/, '')
      .trim();

    if (!query) {
      await callback?.({ text: 'What would you like me to find in the documentation?' });
      return { success: false, error: 'No query provided' };
    }

    const results = await service.searchDocs(query);

    if (results.length === 0) {
      // Fall back to code search
      const codeResults = await service.search(query, { maxResults: 5 });
      if (codeResults.length > 0) {
        return { success: true, values: { codeResults, query } };
      }
      // Don't send "not found" message to user - let LLM handle it naturally
      return { success: true, values: { results: [], query } };
    }

    // Return results for LLM to process - don't send to user directly
    return { success: true, values: { results, query } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'search docs for plugin development' } },
      { name: 'CodeHelper', content: { text: 'Found 5 documentation matches...' } },
    ],
    [
      { name: 'user', content: { text: 'how to create an action?' } },
      { name: 'CodeHelper', content: { text: 'From the documentation...' } },
    ],
  ],
};
