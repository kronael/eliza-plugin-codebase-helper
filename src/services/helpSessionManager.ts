import { Service, type IAgentRuntime, logger } from '@elizaos/core';
import type { HelpSession, HelpSessionStatus } from '../types';

// Re-export types for backwards compatibility
export type { HelpSession, HelpSessionStatus } from '../types';

export class HelpSessionManager extends Service {
  static serviceType = 'help_session_manager' as const;
  capabilityDescription = 'Manage help sessions for users in channels';

  private activeSessions: Map<string, HelpSession> = new Map();
  private sessionHistory: HelpSession[] = [];
  private masterRoles: Set<string> = new Set(['admin', 'moderator', 'developer', 'maintainer']);
  private masterUsers: Set<string> = new Set();
  private bannedUsers: Set<string> = new Set();

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
  }

  static async start(runtime: IAgentRuntime): Promise<Service> {
    const service = new HelpSessionManager(runtime);

    // Load master users from settings
    const settings = runtime.character?.settings as Record<string, unknown>;
    if (settings?.masterUsers && Array.isArray(settings.masterUsers)) {
      settings.masterUsers.forEach((u: string) => service.masterUsers.add(u));
    }
    if (settings?.masterRoles && Array.isArray(settings.masterRoles)) {
      settings.masterRoles.forEach((r: string) => service.masterRoles.add(r));
    }

    // Load persisted sessions from cache
    try {
      const cachedSessions = await runtime.getCache<HelpSession[]>('help_sessions');
      if (cachedSessions) {
        const maxAge = 24 * 60 * 60 * 1000; // 24 hours
        const now = Date.now();
        for (const session of cachedSessions) {
          const age = now - new Date(session.startedAt).getTime();
          if (session.status === 'active' && age < maxAge) {
            service.activeSessions.set(`${session.channelId}:${session.userId}`, session);
          }
        }
        logger.info(`Loaded ${service.activeSessions.size} active sessions from cache`);
      }

      const cachedHistory = await runtime.getCache<HelpSession[]>('help_session_history');
      if (cachedHistory) {
        service.sessionHistory = cachedHistory;
        logger.info(`Loaded ${service.sessionHistory.length} sessions from history`);
      }

      const cachedBans = await runtime.getCache<string[]>('banned_users');
      if (cachedBans) {
        cachedBans.forEach((u) => service.bannedUsers.add(u));
        logger.info(`Loaded ${service.bannedUsers.size} banned users`);
      }
    } catch (e) {
      logger.warn('Could not load sessions from cache', e instanceof Error ? e.message : String(e));
    }

    logger.info(`HelpSessionManager started with ${service.masterUsers.size} master users`);
    return service;
  }

  async stop(): Promise<void> {
    // End all active sessions
    for (const session of this.activeSessions.values()) {
      session.status = 'stopped';
      session.endedAt = new Date().toISOString();
      this.sessionHistory.push(session);
    }
    this.activeSessions.clear();

    // Persist before shutdown
    await this.persistSessions();
    await this.persistHistory();

    logger.info('HelpSessionManager stopped');
  }

  /**
   * Check if a user is a master (can start/stop help sessions)
   */
  isMaster(userId: string, userRoles?: string[]): boolean {
    if (this.masterUsers.has(userId)) return true;
    if (userRoles) {
      return userRoles.some((role) => this.masterRoles.has(role.toLowerCase()));
    }
    return false;
  }

  /**
   * Start a help session for a user in a channel
   */
  startSession(
    channelId: string,
    targetUserId: string,
    masterId: string,
    options?: { userName?: string; masterName?: string; topic?: string }
  ): HelpSession {
    const sessionKey = `${channelId}:${targetUserId}`;

    // Check if session already exists
    if (this.activeSessions.has(sessionKey)) {
      return this.activeSessions.get(sessionKey)!;
    }

    const session: HelpSession = {
      id: crypto.randomUUID(),
      channelId,
      userId: targetUserId,
      userName: options?.userName,
      startedBy: masterId,
      startedByName: options?.masterName,
      startedAt: new Date().toISOString(),
      status: 'active',
      messageCount: 0,
      topic: options?.topic,
    };

    this.activeSessions.set(sessionKey, session);
    logger.info(`Help session started for user ${targetUserId} in channel ${channelId}`);

    // Persist to database
    this.persistSessions();

    return session;
  }

  /**
   * End a help session
   */
  endSession(
    channelId: string,
    targetUserId: string,
    status: 'resolved' | 'stopped' = 'stopped'
  ): HelpSession | null {
    const sessionKey = `${channelId}:${targetUserId}`;
    const session = this.activeSessions.get(sessionKey);

    if (!session) return null;

    session.status = status;
    session.endedAt = new Date().toISOString();

    this.activeSessions.delete(sessionKey);
    this.sessionHistory.push(session);

    logger.info(`Help session ended for user ${targetUserId} (${status})`);

    // Persist changes
    this.persistSessions();
    this.persistHistory();

    return session;
  }

  /**
   * Check if bot should respond to a message
   */
  shouldRespond(channelId: string, userId: string): boolean {
    const sessionKey = `${channelId}:${userId}`;
    return this.activeSessions.has(sessionKey);
  }

  /**
   * Check if there's any active session in a channel
   */
  hasActiveSessionInChannel(channelId: string): boolean {
    for (const session of this.activeSessions.values()) {
      if (session.channelId === channelId && session.status === 'active') {
        return true;
      }
    }
    return false;
  }

  /**
   * Get active session for a user in a channel
   */
  getSession(channelId: string, userId: string): HelpSession | null {
    const sessionKey = `${channelId}:${userId}`;
    return this.activeSessions.get(sessionKey) || null;
  }

  /**
   * Get all active sessions
   */
  getActiveSessions(): HelpSession[] {
    return Array.from(this.activeSessions.values());
  }

  /**
   * Increment message count for session
   */
  recordMessage(channelId: string, userId: string): void {
    const session = this.getSession(channelId, userId);
    if (session) {
      session.messageCount++;
    }
  }

  /**
   * Get session history
   */
  getHistory(limit = 50): HelpSession[] {
    return this.sessionHistory.slice(-limit);
  }

  /**
   * Add a master user
   */
  addMaster(userId: string): void {
    this.masterUsers.add(userId);
  }

  /**
   * Remove a master user
   */
  removeMaster(userId: string): void {
    this.masterUsers.delete(userId);
  }

  /**
   * Check if a user is banned
   */
  isBanned(userId: string): boolean {
    return this.bannedUsers.has(userId);
  }

  /**
   * Ban a user from using the bot
   */
  banUser(userId: string): void {
    this.bannedUsers.add(userId);
    this.persistBans();
    logger.info(`User ${userId} banned`);
  }

  /**
   * Unban a user
   */
  unbanUser(userId: string): boolean {
    const was = this.bannedUsers.delete(userId);
    if (was) {
      this.persistBans();
      logger.info(`User ${userId} unbanned`);
    }
    return was;
  }

  /**
   * Get list of banned users
   */
  getBannedUsers(): string[] {
    return Array.from(this.bannedUsers);
  }

  /**
   * Persist banned users to cache
   */
  private async persistBans(): Promise<void> {
    try {
      await this.runtime.setCache('banned_users', Array.from(this.bannedUsers));
    } catch (e) {
      logger.error('Failed to persist bans', e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Persist active sessions to cache
   */
  private async persistSessions(): Promise<void> {
    try {
      const sessions = Array.from(this.activeSessions.values());
      await this.runtime.setCache('help_sessions', sessions);
    } catch (e) {
      logger.error('Failed to persist sessions', e instanceof Error ? e.message : String(e));
    }
  }

  /**
   * Persist session history to cache
   */
  private async persistHistory(): Promise<void> {
    try {
      await this.runtime.setCache('help_session_history', this.sessionHistory);
    } catch (e) {
      logger.error('Failed to persist history', e instanceof Error ? e.message : String(e));
    }
  }
}
