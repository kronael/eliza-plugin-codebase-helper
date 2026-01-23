import type { Evaluator, IAgentRuntime, Memory, State } from '@elizaos/core';
import { logger as coreLogger } from '@elizaos/core';
import { ConversationLoggerService } from '../services/conversationLogger';
import { FeedbackService } from '../services/feedbackService';

export const conversationTrackerEvaluator: Evaluator = {
  name: 'conversationTracker',
  description: 'Tracks all conversations for analytics and debugging',
  alwaysRun: true,
  similes: ['log conversation', 'track interaction'],

  validate: async (): Promise<boolean> => {
    return true; // Always run
  },

  handler: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<void> => {
    const convLogger = runtime.getService<ConversationLoggerService>('conversation_logger');
    if (!convLogger) return;

    // Extract info from state/message
    const query = message.content?.text || '';
    const action = (state?.lastAction as string) || 'UNKNOWN';
    const response = (state?.lastResponse as string) || '';
    const success = state?.actionSuccess !== false;
    const startTime = state?.actionStartTime as number;
    const duration = startTime ? Date.now() - startTime : undefined;

    const entryId = await convLogger.log({
      userId: message.entityId || 'unknown',
      userName: (message.content as Record<string, unknown>)?.userName as string,
      channel: message.roomId,
      query,
      action,
      response: response.slice(0, 500),
      success,
      duration,
      metadata: {
        roomId: message.roomId,
        agentId: message.agentId,
      },
    });

    // Send reaction buttons for substantive Telegram responses
    const source = (message.content as any)?.source || '';
    const feedbackService = runtime.getService<FeedbackService>('feedback');
    if (feedbackService?.shouldSendButtons(action, response, source)) {
      const chatId = (message.metadata as any)?.fromId;
      if (chatId) {
        feedbackService.sendButtons(Number(chatId), entryId).catch((e) => {
          coreLogger.debug({ error: e }, '[conversationTracker] button send failed');
        });
      }
    }
  },

  examples: [],
};
