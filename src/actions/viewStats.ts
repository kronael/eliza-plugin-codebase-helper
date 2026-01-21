import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { ConversationLoggerService } from '../services/conversationLogger';

export const viewStatsAction: Action = {
  name: 'VIEW_STATS',
  description: 'View conversation statistics and recent activity',
  similes: ['show stats', 'analytics', 'usage', 'activity', 'how many questions'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const statTerms = [
      'stats',
      'statistics',
      'analytics',
      'usage',
      'activity',
      'how many',
      'dashboard',
    ];
    return statTerms.some((term) => text.includes(term));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
    if (!logger) {
      await callback?.({ text: 'Conversation logging not available.' });
      return { success: false, error: 'Service not found' };
    }

    const stats = await logger.getStats();

    const actionList = Object.entries(stats.actionBreakdown)
      .sort((a, b) => b[1] - a[1])
      .map(([action, count]) => `  - ${action}: ${count}`)
      .join('\n');

    const topQueriesList = stats.topQueries
      .map((q, i) => `  ${i + 1}. "${q.query}" (${q.count}x)`)
      .join('\n');

    const recentList = stats.recentActivity
      .slice(0, 5)
      .map(
        (e) =>
          `  - [${e.timestamp.split('T')[1].slice(0, 5)}] ${e.userName || 'user'}: "${e.query.slice(0, 40)}..."`
      )
      .join('\n');

    const output = `
**Conversation Statistics**

📊 **Overview**
- Total queries: ${stats.totalQueries}
- Unique users: ${stats.uniqueUsers}
- Success rate: ${stats.successRate}%
- Avg response time: ${stats.avgResponseTime}ms

📈 **Actions Used**
${actionList || '  No data yet'}

🔥 **Top Queries**
${topQueriesList || '  No data yet'}

🕐 **Recent Activity**
${recentList || '  No activity yet'}
`.trim();

    await callback?.({ text: output });
    return { success: true, values: { stats } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'show me the stats' } },
      {
        name: 'CodeHelper',
        content: { text: '**Conversation Statistics**\n\nTotal queries: 150...' },
      },
    ],
  ],
};

export const viewRecentAction: Action = {
  name: 'VIEW_RECENT',
  description: 'View recent conversations',
  similes: ['recent conversations', 'last questions', 'history', 'what did people ask'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const recentTerms = ['recent', 'last', 'history', 'previous', 'what did'];
    const convTerms = ['conversation', 'question', 'ask', 'queries', 'chat'];
    return recentTerms.some((r) => text.includes(r)) && convTerms.some((c) => text.includes(c));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
    if (!logger) {
      await callback?.({ text: 'Conversation logging not available.' });
      return { success: false, error: 'Service not found' };
    }

    const recent = await logger.getRecent(20);

    if (recent.length === 0) {
      await callback?.({ text: 'No recent conversations recorded yet.' });
      return { success: true, values: { recent: [] } };
    }

    const formatted = recent
      .map((e) => {
        const time = e.timestamp.split('T')[1].slice(0, 8);
        const status = e.success ? '✓' : '✗';
        return `**${time}** ${status} [${e.action}]\n> ${e.userName || 'user'}: ${e.query.slice(0, 60)}${e.query.length > 60 ? '...' : ''}`;
      })
      .join('\n\n');

    await callback?.({
      text: `**Recent Conversations** (${recent.length})\n\n${formatted}`,
    });

    return { success: true, values: { recent } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'show recent conversations' } },
      {
        name: 'CodeHelper',
        content: { text: '**Recent Conversations** (20)\n\n**10:30:15** ✓ [SEARCH_CODE]...' },
      },
    ],
  ],
};
