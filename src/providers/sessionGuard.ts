import type { Provider, IAgentRuntime, Memory, State, ProviderResult } from '@elizaos/core';
import { HelpSessionManager } from '../services/helpSessionManager';

/**
 * Provider that adds session context and controls response behavior.
 * When restrictToSessions is true (configured in character settings),
 * the bot will only provide full help to users with active sessions.
 */
export const sessionGuardProvider: Provider = {
  name: 'sessionGuard',
  description: 'Controls bot responses based on active help sessions',

  get: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<ProviderResult> => {
    const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
    if (!sessionManager) {
      return { text: '' }; // No session management, respond to everyone
    }

    const userId = message.entityId || '';
    const channelId = message.roomId || '';
    const userRoles = (message.content as Record<string, unknown>)?.roles as string[] | undefined;

    // Check if user is banned - silently ignore
    if (sessionManager.isBanned(userId)) {
      return {
        text: `
## User Banned
This user is banned. Do NOT respond to them at all. Completely ignore their message.
`,
      };
    }

    // Masters can always interact
    if (sessionManager.isMaster(userId, userRoles)) {
      return {
        text: `
## Session Control
You are interacting with a master/admin user. You should:
- Respond to all their messages
- Process commands like "help @user", "stop helping", "list sessions", "ban @user", "unban @user"
- They can start and stop help sessions for other users
- They can ban/unban users
`,
      };
    }

    // Check for active session
    const session = sessionManager.getSession(channelId, userId);

    if (session) {
      // User has an active session - provide full help
      sessionManager.recordMessage(channelId, userId);
      return {
        text: `
## Active Help Session
There is an active help session for this user.
- Session ID: ${session.id.slice(0, 8)}
- Started by: ${session.startedByName || session.startedBy}
- Topic: ${session.topic || 'General assistance'}
- Messages so far: ${session.messageCount}

Provide full codebase assistance to this user. When they say "resolved" or "fixed", acknowledge and the session will end.
`,
      };
    }

    // Check settings for restricted mode
    const settings = runtime.character?.settings as Record<string, unknown>;
    const restrictToSessions = settings?.restrictToSessions === true;

    if (restrictToSessions) {
      // No active session and in restricted mode
      // Check if user is asking for help
      const text = (message.content?.text || '').toLowerCase();
      const isAskingForHelp =
        text.includes('i need help') ||
        text.includes('help me') ||
        text.includes('can you help') ||
        text.includes('need assistance') ||
        text.includes('need your help') ||
        (text.includes('help') && text.includes('please'));

      if (isAskingForHelp) {
        // Let the requestHelpAction handle this
        return {
          text: `
## Help Request
User is asking for help. The REQUEST_HELP action should handle this and start a session.
`,
        };
      }

      return {
        text: `
## No Active Session
This user does not have an active help session. You should:
- Invite them to start a session by saying "I need help" or "help me please"
- Do NOT provide detailed codebase help yet
- Keep response brief

Respond with something like:
"Hi! I can help you explore the codebase. Just say **'I need help'** to start a session, and I'll assist you."
`,
      };
    }

    // Not in restricted mode - help everyone
    return {
      text: `
## Open Mode
No session restrictions. Provide full codebase assistance to all users.
`,
    };
  },
};
