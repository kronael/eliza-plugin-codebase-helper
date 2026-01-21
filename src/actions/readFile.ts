import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

export const readFileAction: Action = {
  name: 'READ_FILE',
  description: 'Read and display the contents of a specific file from the codebase',
  similes: ['show file', 'open file', 'cat file', 'display file', 'read file', 'show me the file'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const readTerms = ['read', 'show', 'open', 'cat', 'display', 'view'];
    const fileTerms = ['file', '.ts', '.tsx', '.js', '.md', '.json', 'package.json', 'tsconfig'];
    return readTerms.some((r) => text.includes(r)) && fileTerms.some((f) => text.includes(f));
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

    // Extract file path from message
    const pathMatch = text.match(/(?:packages\/|src\/|\.\/)?[\w\-./]+\.(?:ts|tsx|js|jsx|json|md)/i);
    const filePath = pathMatch?.[0];

    if (!filePath) {
      await callback?.({
        text: 'Please specify a file path. Example: "show packages/core/src/runtime.ts"',
      });
      return { success: false, error: 'No file path found' };
    }

    // Check for line range
    const lineMatch = text.match(/lines?\s*(\d+)(?:\s*-\s*(\d+))?/i);
    const startLine = lineMatch ? parseInt(lineMatch[1]) : undefined;
    const endLine = lineMatch?.[2]
      ? parseInt(lineMatch[2])
      : startLine
        ? startLine + 50
        : undefined;

    const file = await service.readFile(filePath, { startLine, endLine });

    if (!file) {
      // Try to find similar files
      const similar = await service.searchFiles(filePath.split('/').pop() || filePath);
      if (similar.length > 0) {
        const suggestions = similar
          .slice(0, 5)
          .map((f) => `- ${f}`)
          .join('\n');
        await callback?.({
          text: `File not found: "${filePath}"\n\nDid you mean one of these?\n${suggestions}`,
        });
        return { success: false, values: { suggestions: similar } };
      }
      await callback?.({ text: `File not found: "${filePath}"` });
      return { success: false, error: 'File not found' };
    }

    const lineInfo = startLine
      ? ` (lines ${startLine}-${endLine || startLine + file.lines})`
      : ` (${file.lines} lines)`;
    const truncated =
      file.content.length >= 10000
        ? '\n\n*[Content truncated - ask for specific line ranges]*'
        : '';

    await callback?.({
      text: `**${file.path}**${lineInfo}\n\`\`\`typescript\n${file.content}\n\`\`\`${truncated}`,
    });

    return { success: true, values: { file } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'show packages/core/src/runtime.ts' } },
      { name: 'CodeHelper', content: { text: '**packages/core/src/runtime.ts** (500 lines)...' } },
    ],
    [
      { name: 'user', content: { text: 'read the package.json lines 1-20' } },
      { name: 'CodeHelper', content: { text: '**package.json** (lines 1-20)...' } },
    ],
  ],
};
