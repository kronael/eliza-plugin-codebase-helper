import type { Evaluator, IAgentRuntime, Memory, State } from '@elizaos/core';
import { ConversationLoggerService } from '../services/conversationLogger';

export const conversationTrackerEvaluator: Evaluator = {
  name: 'conversationTracker',
  description: 'Tracks all conversations for analytics and debugging',
  alwaysRun: true,
  similes: ['log conversation', 'track interaction'],

  validate: async (): Promise<boolean> => {
    return true; // Always run
  },

  handler: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<void> => {
    const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
    if (!logger) return;

    // Extract info from state/message
    const query = message.content?.text || '';
    const action = (state?.lastAction as string) || 'UNKNOWN';
    const response = (state?.lastResponse as string) || '';
    const success = state?.actionSuccess !== false;
    const startTime = state?.actionStartTime as number;
    const duration = startTime ? Date.now() - startTime : undefined;

    await logger.log({
      userId: message.entityId || 'unknown',
      userName: (message.content as Record<string, unknown>)?.userName as string,
      channel: message.roomId,
      query,
      action,
      response: response.slice(0, 500), // Truncate long responses
      success,
      duration,
      metadata: {
        roomId: message.roomId,
        agentId: message.agentId,
      },
    });
  },

  examples: [],
};
