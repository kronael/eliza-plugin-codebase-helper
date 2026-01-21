import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { logger } from '@elizaos/core';

/**
 * Provider that injects completed research notifications into context.
 * When research completes, the bot automatically mentions it in the next response.
 */
export const researchNotificationContextProvider: Provider = {
  name: 'researchNotificationContext',
  description: 'Provides completed research notifications',
  get: async (runtime: IAgentRuntime, message: Memory, _state?: State): Promise<ProviderResult> => {
    if (!message.roomId) {
      return { text: '' };
    }

    try {
      // Check for pending notification for this room
      const cacheKey = `research_notification:${message.roomId}`;
      const notification = await runtime.getCache<{
        requestId: string;
        topic: string;
        question: string;
        answer?: string;
        sources?: string[];
        completedAt?: string;
        error?: string;
        errorType?: string;
        text: string;
        status: 'completed' | 'failed';
      }>(cacheKey);

      if (!notification) {
        return { text: '' };
      }

      // Clear the notification so it doesn't repeat
      await runtime.setCache(cacheKey, null);

      if (notification.status === 'failed') {
        logger.info(`[research] injecting failure notification for ${notification.topic}`);

        return {
          text: `# Research Failed - User Needs Help

You recently queued research for "${notification.topic}" but it ${notification.errorType || 'failed'}.

## Context
Research Question: ${notification.question}
Error: ${notification.error}

## Your Task
The user just received an apologetic message about the failure. Now you should:
1. Acknowledge their frustration empathetically
2. Offer to help them refine their question
3. Suggest specific ways to narrow down (based on the error and question)
4. Offer alternative approaches (quick search, different phrasing, breaking into parts)

IMPORTANT: Be helpful and encouraging. The user is trying to learn something - help them ask better questions rather than just saying "be more specific."

Consider:
- What makes their question too broad or unclear?
- What specific aspects could they focus on?
- Are there alternative approaches that might work better?`,
        };
      }

      logger.info(`[research] injecting completion notification for ${notification.topic}`);

      const sourcesText =
        notification.sources && notification.sources.length > 0
          ? `## Sources\n${notification.sources.map((s) => `- ${s}`).join('\n')}`
          : '';

      return {
        text: `# Research Completed

You recently queued research for "${notification.topic}" and it has now completed.

IMPORTANT: Include this research result in your response to the user.

## Research Question
${notification.question}

## Answer
${notification.answer}

${sourcesText}

The user may ask follow-up questions about this research. Use the findings above to inform your response.`,
      };
    } catch (error) {
      logger.error(
        '[research] error getting notification:',
        error instanceof Error ? error.message : String(error)
      );
      return { text: '' };
    }
  },
};
