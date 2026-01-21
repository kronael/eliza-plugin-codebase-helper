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
  description: 'Search through the codebase for a specific term, function, class, or pattern',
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
        const fileList = files
          .slice(0, 10)
          .map((f) => `- ${f}`)
          .join('\n');
        await callback?.({
          text: `No code matches found, but I found these files matching "${query}":\n\n${fileList}`,
        });
        return { success: true, values: { files } };
      }
      await callback?.({ text: `No results found for "${query}". Try a different search term.` });
      return { success: true, values: { results: [] } };
    }

    // Detect channel for formatting
    const source = (message.content as any)?.source || 'discord';
    const isTelegram = source === 'telegram';

    // Format differently for Telegram (simpler) vs Discord (full markdown)
    const formatted = isTelegram
      ? results
          .map((r) => `*${r.file}:${r.line}*\n\`${r.content}\``)
          .join('\n\n')
      : results
          .map((r) => `**${r.file}:${r.line}**\n\`\`\`\n${r.content}\n\`\`\``)
          .join('\n\n');

    const moreDetailsText = isTelegram
      ? 'Want more details?'
      : 'Want me to show more details or read a specific file?';

    const responseText = `Found ${results.length} matches for "${query}":\n\n${formatted}\n\n${moreDetailsText}`;

    await callback?.({
      text: responseText,
    });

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
