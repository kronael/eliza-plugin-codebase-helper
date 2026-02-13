import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';

const CONTEXT_WINDOW = 10;
const MAX_LINE_CHARS = 300;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Minimal provider: always packages recent conversation context in XML.
 * Intent decisions are handled by the main LLM prompt/action flow.
 */
export const conversationContextProvider: Provider = {
  name: 'conversationContext',
  description: 'Provides recent conversation context as XML (no heuristic routing)',

  get: async (runtime: IAgentRuntime, message: Memory, state: State): Promise<ProviderResult> => {
    const text = message.content?.text?.trim() || '';

    try {
      const memories = await runtime.getMemories({
        roomId: message.roomId,
        tableName: 'messages',
        count: CONTEXT_WINDOW,
        unique: false,
      });

      const recent = memories
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
        .slice(-CONTEXT_WINDOW);

      const rows = recent
        .map((m) => {
          const role = m.agentId === runtime.agentId ? 'assistant' : 'user';
          const ts = m.createdAt ? new Date(m.createdAt).toISOString() : '';
          const line = escapeXml((m.content?.text || '').slice(0, MAX_LINE_CHARS));
          return `  <message id="${m.id || ''}" role="${role}" timestamp="${ts}">${line}</message>`;
        })
        .join('\n');

      const xml = [
        '<conversation_context>',
        `  <current_message id="${message.id || ''}">${escapeXml(text)}</current_message>`,
        `  <recent_messages window="${CONTEXT_WINDOW}">`,
        rows,
        '  </recent_messages>',
        '</conversation_context>',
      ].join('\n');

      if (state?.data) {
        state.data.resolvedContext = {
          originalMessage: text,
          resolvedQuestion: null,
          isConfirmation: false,
          resolutionFailed: false,
        };
      }

      return {
        text: xml,
        data: {
          contextWindow: CONTEXT_WINDOW,
          messageCount: recent.length,
        },
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      logger.warn(`[conversationContext] failed to build context: ${msg}`);
      return { text: '' };
    }
  },
};
