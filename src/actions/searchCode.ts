import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

export const searchCodeAction: Action = {
  name: 'SEARCH_CODE',
  description:
    'Search THIS codebase for code. Use for bot implementation questions (plugins, services, actions). For external systems, use RESEARCH_NEEDED.',
  similes: [
    'find in code',
    'search files',
    'grep code',
    'look for',
    'where is',
    'find definition',
    'search for',
  ],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const searchTerms = ['search', 'find', 'where', 'look for', 'grep', 'locate', 'show me'];
    return searchTerms.some((term) => text.includes(term));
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
    // Extract search query - remove common prefixes
    const query = text
      .replace(/^(search|find|where is|look for|grep|locate|show me)\s*/i, '')
      .replace(/\?$/, '')
      .trim();

    if (!query) {
      await callback?.({ text: 'What would you like me to search for in the codebase?' });
      return { success: false, error: 'No query provided' };
    }

    const results = await service.search(query, { maxResults: 10, contextLines: 1 });

    if (results.length === 0) {
      // Try file search
      const files = await service.searchFiles(query);
      if (files.length > 0) {
        return { success: true, values: { files, query } };
      }
      // Don't send "not found" message to user - let LLM handle it naturally
      return { success: true, values: { results: [], query } };
    }

    // Return results for LLM to process - don't send to user directly
    return { success: true, values: { results, query } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'search for AgentRuntime' } },
      { name: 'CodeHelper', content: { text: 'Found 15 matches for "AgentRuntime"...' } },
    ],
    [
      { name: 'user', content: { text: 'where is the database adapter defined?' } },
      { name: 'CodeHelper', content: { text: 'Found in packages/plugin-sql/src/base.ts...' } },
    ],
  ],
};
