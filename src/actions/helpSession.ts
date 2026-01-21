import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { HelpSessionManager } from '../services/helpSessionManager';

export const startHelpAction: Action = {
  name: 'START_HELP',
  description: 'Master command to start helping a specific user',
  similes: ['help user', 'assist', 'start helping', 'engage'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    // Check for patterns like "help @user" or "assist @user" or "start helping @user"
    return (
      (text.includes('help') || text.includes('assist') || text.includes('engage')) &&
      (text.includes('@') || text.includes('user'))
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const senderRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;

    // Check if sender is a master - silently fail if not (don't spam error messages)
    if (!sessionManager.isMaster(senderId, senderRoles)) {
      return { success: false, error: 'Not authorized' };
    }

    const text = message.content?.text || '';

    // Extract target user - look for @mention or "user X"
    const mentionMatch = text.match(/<@!?(\d+)>|@(\w+)|user\s+(\w+)/i);
    if (!mentionMatch) {
      await callback?.({
        text: '❓ Please specify who to help. Example: `help @username` or `help user123`',
      });
      return { success: false, error: 'No target user specified' };
    }

    const targetUserId = mentionMatch[1] || mentionMatch[2] || mentionMatch[3];
    const targetUserName = mentionMatch[2] || mentionMatch[3];

    // Extract topic if provided
    const topicMatch = text.match(/(?:with|about|regarding)\s+(.+)/i);
    const topic = topicMatch?.[1]?.trim();

    const session = sessionManager.startSession(message.roomId || '', targetUserId, senderId, {
      userName: targetUserName,
      masterName: (message.content as Record<string, unknown>)?.userName as string,
      topic,
    });

    const topicText = topic ? `\n📋 **Topic:** ${topic}` : '';

    await callback?.({
      text: `✅ **Help session started**

👤 **Helping:** ${targetUserName || targetUserId}
🎫 **Session ID:** \`${session.id.slice(0, 8)}\`${topicText}

I'll now respond to messages from this user in this channel.

**To end the session:**
- Say \`stop helping\` or \`end session\`
- Or \`resolved\` when the issue is fixed`,
    });

    return { success: true, values: { session } };
  },

  examples: [
    [
      { name: 'admin', content: { text: 'help @newuser with plugin development' } },
      {
        name: 'CodeHelper',
        content: { text: '✅ **Help session started**\n\n👤 **Helping:** newuser...' },
      },
    ],
  ],
};

export const stopHelpAction: Action = {
  name: 'STOP_HELP',
  description: 'End an active help session',
  similes: ['stop helping', 'end session', 'done helping', 'back off', 'disengage'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return ['stop help', 'end session', 'done help', 'back off', 'disengage', 'stop assist'].some(
      (p) => text.includes(p)
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const senderRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;

    // Check if sender is a master
    if (!sessionManager.isMaster(senderId, senderRoles)) {
      await callback?.({
        text: "⛔ You don't have permission to end help sessions.",
      });
      return { success: false, error: 'Not authorized' };
    }

    // Get active sessions in this channel
    const activeSessions = sessionManager
      .getActiveSessions()
      .filter((s) => s.channelId === message.roomId);

    if (activeSessions.length === 0) {
      await callback?.({
        text: '❓ No active help sessions in this channel.',
      });
      return { success: false, error: 'No active sessions' };
    }

    // End all sessions in this channel
    for (const session of activeSessions) {
      sessionManager.endSession(session.channelId, session.userId, 'stopped');
    }

    await callback?.({
      text: `🛑 **Help session${activeSessions.length > 1 ? 's' : ''} ended**

Stopped helping ${activeSessions.map((s) => s.userName || s.userId).join(', ')}.

I'll no longer respond to their messages in this channel until a new session is started.`,
    });

    return { success: true, values: { endedSessions: activeSessions } };
  },

  examples: [
    [
      { name: 'admin', content: { text: 'stop helping' } },
      { name: 'CodeHelper', content: { text: '🛑 **Help session ended**...' } },
    ],
  ],
};

export const resolvedAction: Action = {
  name: 'RESOLVED',
  description: 'Mark the help session as resolved',
  similes: ['resolved', 'fixed', 'solved', 'issue resolved', 'problem solved'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return ['resolved', 'fixed', 'solved', 'figured it out', 'got it working'].some((p) =>
      text.includes(p)
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const channelId = message.roomId || '';

    // Check if sender has an active session or is a master
    const session = sessionManager.getSession(channelId, senderId);
    const senderRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;
    const isMaster = sessionManager.isMaster(senderId, senderRoles);

    if (!session && !isMaster) {
      // Not in a session and not a master - just acknowledge
      await callback?.({
        text: "👍 Great to hear it's resolved!",
      });
      return { success: true };
    }

    // End session as resolved
    if (session) {
      sessionManager.endSession(channelId, senderId, 'resolved');
    } else if (isMaster) {
      // Master marking sessions as resolved
      const activeSessions = sessionManager
        .getActiveSessions()
        .filter((s) => s.channelId === channelId);
      for (const s of activeSessions) {
        sessionManager.endSession(s.channelId, s.userId, 'resolved');
      }
    }

    await callback?.({
      text: `✅ **Issue resolved!**

Glad I could help! This session has been marked as resolved.

📊 **Session summary:**
- Messages exchanged: ${session?.messageCount || 'N/A'}
- Duration: ${session ? getSessionDuration(session.startedAt) : 'N/A'}

Feel free to start a new session anytime you need help!`,
    });

    return { success: true, values: { session } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'resolved! thanks for the help' } },
      { name: 'CodeHelper', content: { text: '✅ **Issue resolved!**...' } },
    ],
  ],
};

export const listSessionsAction: Action = {
  name: 'LIST_SESSIONS',
  description: 'List active help sessions (master only)',
  similes: ['list sessions', 'active sessions', 'who am i helping', 'current sessions'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return [
      'list session',
      'active session',
      'who am i help',
      'current session',
      'show session',
    ].some((p) => text.includes(p));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const senderRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;

    if (!sessionManager.isMaster(senderId, senderRoles)) {
      await callback?.({
        text: "⛔ You don't have permission to view sessions.",
      });
      return { success: false, error: 'Not authorized' };
    }

    const activeSessions = sessionManager.getActiveSessions();

    if (activeSessions.length === 0) {
      await callback?.({
        text: '📋 No active help sessions.',
      });
      return { success: true, values: { sessions: [] } };
    }

    const sessionList = activeSessions
      .map(
        (s) =>
          `• **${s.userName || s.userId}** in <#${s.channelId}>
  Started: ${getSessionDuration(s.startedAt)} ago | Messages: ${s.messageCount}${s.topic ? ` | Topic: ${s.topic}` : ''}`
      )
      .join('\n\n');

    await callback?.({
      text: `📋 **Active Help Sessions** (${activeSessions.length})

${sessionList}

Use \`stop helping\` in a channel to end a session.`,
    });

    return { success: true, values: { sessions: activeSessions } };
  },

  examples: [
    [
      { name: 'admin', content: { text: 'list active sessions' } },
      { name: 'CodeHelper', content: { text: '📋 **Active Help Sessions** (2)...' } },
    ],
  ],
};

function getSessionDuration(startedAt: string): string {
  const start = new Date(startedAt).getTime();
  const now = Date.now();
  const minutes = Math.floor((now - start) / 60000);

  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

export const requestHelpAction: Action = {
  name: 'REQUEST_HELP',
  description: 'User requests help from the bot (self-service)',
  similes: ['i need help', 'help me', 'can you help', 'need assistance'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return (
      (text.includes('i need help') ||
        text.includes('help me') ||
        text.includes('can you help') ||
        text.includes('need assistance') ||
        text.includes('need your help') ||
        (text.includes('help') && text.includes('please'))) &&
      !text.includes('@') // Not mentioning someone else
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const senderName = (message.content as Record<string, unknown>)?.userName as string;

    // Check if user is banned
    if (sessionManager.isBanned(senderId)) {
      await callback?.({
        text: '⛔ You have been banned from using this bot. Please contact an administrator.',
      });
      return { success: false, error: 'User banned' };
    }

    // Check if already has a session
    const existing = sessionManager.getSession(message.roomId || '', senderId);
    if (existing) {
      await callback?.({
        text: `You already have an active session. Just ask your question and I'll help!`,
      });
      return { success: true, values: { session: existing } };
    }

    // Extract topic from message
    const text = message.content?.text || '';
    const topicMatch = text.match(/(?:with|about|regarding)\s+(.+)/i);
    const topic = topicMatch?.[1]?.trim();

    const session = sessionManager.startSession(message.roomId || '', senderId, senderId, {
      userName: senderName,
      masterName: senderName,
      topic,
    });

    const topicText = topic ? `\n📋 **Topic:** ${topic}` : '';

    await callback?.({
      text: `✅ **Help session started**

Hi ${senderName || 'there'}! I'm ready to help you explore the codebase.${topicText}

**What I can do:**
- Search for code: \`where is X\` or \`search for X\`
- Read files: \`show path/to/file.ts\`
- Show structure: \`show structure of packages/core\`
- Search docs: \`search docs for X\`

When you're done, just say \`resolved\` or \`thanks\`.`,
    });

    return { success: true, values: { session } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'I need help with plugins' } },
      {
        name: 'CodeHelper',
        content: { text: "✅ **Help session started**\n\nHi! I'm ready to help..." },
      },
    ],
  ],
};

export const banUserAction: Action = {
  name: 'BAN_USER',
  description: 'Ban a user from using the bot (master only)',
  similes: ['ban user', 'block user', 'blacklist'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return (
      (text.includes('ban') || text.includes('block') || text.includes('blacklist')) &&
      text.includes('@')
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const senderRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;

    if (!sessionManager.isMaster(senderId, senderRoles)) {
      await callback?.({ text: "⛔ You don't have permission to ban users." });
      return { success: false, error: 'Not authorized' };
    }

    const text = message.content?.text || '';
    const mentionMatch = text.match(/<@!?(\d+)>|@(\w+)/);
    if (!mentionMatch) {
      await callback?.({ text: '❓ Please specify who to ban. Example: `ban @username`' });
      return { success: false, error: 'No target user specified' };
    }

    const targetUserId = mentionMatch[1] || mentionMatch[2];
    const targetUserName = mentionMatch[2];

    // Don't allow banning masters
    if (sessionManager.isMaster(targetUserId)) {
      await callback?.({ text: "⛔ Can't ban an admin/moderator." });
      return { success: false, error: 'Cannot ban master' };
    }

    sessionManager.banUser(targetUserId);

    // End any active sessions for this user
    const activeSessions = sessionManager
      .getActiveSessions()
      .filter((s) => s.userId === targetUserId);
    for (const session of activeSessions) {
      sessionManager.endSession(session.channelId, session.userId, 'stopped');
    }

    await callback?.({
      text: `🚫 **User banned**

${targetUserName || targetUserId} can no longer use this bot.

Use \`unban @${targetUserName || targetUserId}\` to restore access.`,
    });

    return { success: true, values: { bannedUser: targetUserId } };
  },

  examples: [
    [
      { name: 'admin', content: { text: 'ban @spammer' } },
      { name: 'CodeHelper', content: { text: '🚫 **User banned**...' } },
    ],
  ],
};

export const unbanUserAction: Action = {
  name: 'UNBAN_USER',
  description: 'Unban a user (master only)',
  similes: ['unban user', 'unblock user', 'remove from blacklist'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return (text.includes('unban') || text.includes('unblock')) && text.includes('@');
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      await callback?.({ text: 'Session manager not available.' });
      return { success: false, error: 'Service not found' };
    }

    const senderId = message.entityId || '';
    const senderRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;

    if (!sessionManager.isMaster(senderId, senderRoles)) {
      await callback?.({ text: "⛔ You don't have permission to unban users." });
      return { success: false, error: 'Not authorized' };
    }

    const text = message.content?.text || '';
    const mentionMatch = text.match(/<@!?(\d+)>|@(\w+)/);
    if (!mentionMatch) {
      await callback?.({ text: '❓ Please specify who to unban. Example: `unban @username`' });
      return { success: false, error: 'No target user specified' };
    }

    const targetUserId = mentionMatch[1] || mentionMatch[2];
    const targetUserName = mentionMatch[2];

    const wasBanned = sessionManager.unbanUser(targetUserId);

    if (wasBanned) {
      await callback?.({
        text: `✅ **User unbanned**

${targetUserName || targetUserId} can now use this bot again.`,
      });
    } else {
      await callback?.({
        text: `❓ ${targetUserName || targetUserId} wasn't banned.`,
      });
    }

    return { success: true, values: { unbannedUser: targetUserId, wasBanned } };
  },

  examples: [
    [
      { name: 'admin', content: { text: 'unban @user' } },
      { name: 'CodeHelper', content: { text: '✅ **User unbanned**...' } },
    ],
  ],
};
