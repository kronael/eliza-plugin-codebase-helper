import { Service, type IAgentRuntime, logger } from '@elizaos/core';
import { writeFileSync, readFileSync, existsSync, mkdirSync } from 'fs';
import { join } from 'path';
import type { ConversationEntry, ConversationStats } from '../types';

// Re-export types for backwards compatibility
export type { ConversationEntry, ConversationStats } from '../types';

export class ConversationLoggerService extends Service {
  static serviceType = 'conversation_logger' as const;
  capabilityDescription = 'Log and analyze conversations for monitoring';
  private logPath: string;
  private conversations: ConversationEntry[] = [];
  private maxInMemory = 1000;

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
    const dataDir = process.env.DATADIR
      || process.env.PGLITE_DATA_DIR?.replace('/database', '')
      || process.cwd();
    this.logPath = join(dataDir, 'logs', 'conversations');
  }

  static async start(runtime: IAgentRuntime): Promise<Service> {
    const service = new ConversationLoggerService(runtime);

    // Ensure log directory exists
    if (!existsSync(service.logPath)) {
      mkdirSync(service.logPath, { recursive: true });
    }

    // Load recent conversations
    service.loadRecent();

    logger.info(`ConversationLogger started, logging to: ${service.logPath}`);
    return service;
  }

  async stop(): Promise<void> {
    logger.info('ConversationLogger stopped');
  }

  private loadRecent(): void {
    const todayFile = this.getTodayLogFile();
    if (existsSync(todayFile)) {
      try {
        const content = readFileSync(todayFile, 'utf-8');
        const lines = content.trim().split('\n').filter(Boolean);
        this.conversations = lines.slice(-this.maxInMemory).map((l) => JSON.parse(l));
      } catch {
        logger.warn('Could not load recent conversations');
      }
    }
  }

  private getTodayLogFile(): string {
    const date = new Date().toISOString().split('T')[0];
    return join(this.logPath, `conversations-${date}.jsonl`);
  }

  async log(entry: Omit<ConversationEntry, 'id' | 'timestamp'>): Promise<string> {
    const fullEntry: ConversationEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...entry,
    };

    // Add to memory
    this.conversations.push(fullEntry);
    if (this.conversations.length > this.maxInMemory) {
      this.conversations.shift();
    }

    // Append to file
    const logFile = this.getTodayLogFile();
    try {
      writeFileSync(logFile, JSON.stringify(fullEntry) + '\n', { flag: 'a' });
    } catch (e) {
      logger.error('Failed to write conversation log', e instanceof Error ? e.message : String(e));
    }

    return fullEntry.id;
  }

  async getRecent(limit = 50): Promise<ConversationEntry[]> {
    return this.conversations.slice(-limit).reverse();
  }

  async getStats(): Promise<ConversationStats> {
    const entries = this.conversations;

    // Unique users
    const users = new Set(entries.map((e) => e.userId));

    // Action breakdown
    const actionBreakdown: Record<string, number> = {};
    entries.forEach((e) => {
      actionBreakdown[e.action] = (actionBreakdown[e.action] || 0) + 1;
    });

    // Success rate
    const successful = entries.filter((e) => e.success).length;
    const successRate = entries.length > 0 ? (successful / entries.length) * 100 : 0;

    // Average response time
    const withDuration = entries.filter((e) => e.duration);
    const avgResponseTime =
      withDuration.length > 0
        ? withDuration.reduce((sum, e) => sum + (e.duration || 0), 0) / withDuration.length
        : 0;

    // Top queries (normalized)
    const queryCounts: Record<string, number> = {};
    entries.forEach((e) => {
      const normalized = e.query.toLowerCase().trim().slice(0, 50);
      queryCounts[normalized] = (queryCounts[normalized] || 0) + 1;
    });
    const topQueries = Object.entries(queryCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([query, count]) => ({ query, count }));

    return {
      totalQueries: entries.length,
      uniqueUsers: users.size,
      actionBreakdown,
      successRate: Math.round(successRate * 10) / 10,
      avgResponseTime: Math.round(avgResponseTime),
      topQueries,
      recentActivity: entries.slice(-10).reverse(),
    };
  }

  async search(query: string): Promise<ConversationEntry[]> {
    const q = query.toLowerCase();
    return this.conversations
      .filter(
        (e) =>
          e.query.toLowerCase().includes(q) ||
          e.response.toLowerCase().includes(q) ||
          e.userName?.toLowerCase().includes(q)
      )
      .slice(-50);
  }

  async getById(id: string): Promise<ConversationEntry | undefined> {
    return this.conversations.find((e) => e.id === id);
  }

  async logFeedback(
    entryId: string, reaction: string, userId: string
  ): Promise<void> {
    await this.log({
      userId,
      query: '',
      action: 'FEEDBACK',
      response: '',
      success: true,
      metadata: { originalEntryId: entryId, reaction, feedbackUserId: userId },
    });
  }

  async getReactionCounts(): Promise<Record<string, Record<string, number>>> {
    const counts: Record<string, Record<string, number>> = {};
    for (const entry of this.conversations) {
      if (entry.action !== 'FEEDBACK') continue;
      const meta = entry.metadata as any;
      if (!meta?.originalEntryId || !meta?.reaction) continue;
      const id = meta.originalEntryId as string;
      if (!counts[id]) counts[id] = {};
      const r = meta.reaction as string;
      counts[id][r] = (counts[id][r] || 0) + 1;
    }
    return counts;
  }

}
