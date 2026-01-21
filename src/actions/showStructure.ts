import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

export const showStructureAction: Action = {
  name: 'SHOW_STRUCTURE',
  description: 'Show the directory structure of the codebase or a specific path',
  similes: [
    'show structure',
    'list files',
    'tree',
    'directory structure',
    'folder structure',
    'what files',
  ],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const structureTerms = [
      'structure',
      'tree',
      'directory',
      'folder',
      'layout',
      'organization',
      'list files',
      'what files',
    ];
    return structureTerms.some((term) => text.includes(term));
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

    // Extract path if specified
    const pathMatch = text.match(/(?:of|in|for)\s+([\w\-./]+)/i);
    const targetPath = pathMatch?.[1];

    const structure = await service.getStructure(targetPath);

    if (!structure) {
      await callback?.({
        text: `Could not read structure${targetPath ? ` of "${targetPath}"` : ''}.`,
      });
      return { success: false, error: 'Could not read structure' };
    }

    const header = targetPath ? `Structure of **${targetPath}**` : '**Project Structure**';
    await callback?.({
      text: `${header}:\n\`\`\`\n${structure}\n\`\`\`\n\nWant me to explore any specific directory?`,
    });

    return { success: true, values: { structure, path: targetPath } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'show me the project structure' } },
      { name: 'CodeHelper', content: { text: '**Project Structure**:\n```\n├── packages/...' } },
    ],
    [
      { name: 'user', content: { text: 'what files are in packages/core/src' } },
      { name: 'CodeHelper', content: { text: 'Structure of **packages/core/src**:...' } },
    ],
  ],
};
