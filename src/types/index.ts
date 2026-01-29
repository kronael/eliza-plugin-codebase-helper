/**
 * Type definitions for plugin-evangelist
 */

// Re-export research types
export * from './research';

// Codebase service types
export interface SearchResult {
  file: string;
  line: number;
  content: string;
  context?: string[];
}

export interface FileInfo {
  path: string;
  content: string;
  lines: number;
}

export interface CodebaseConfig {
  rootPath: string;
  docsPath?: string;
  includePatterns?: string[];
  excludePatterns?: string[];
  /** Keywords to extract from user messages for searching */
  domainKeywords?: string[];
}

// Help session types
export interface HelpSession {
  id: string;
  channelId: string;
  userId: string;
  userName?: string;
  startedBy: string;
  startedByName?: string;
  startedAt: string;
  endedAt?: string;
  status: HelpSessionStatus;
  messageCount: number;
  topic?: string;
}

export type HelpSessionStatus = 'active' | 'resolved' | 'stopped';

// Conversation logger types
export interface ConversationEntry {
  id: string;
  timestamp: string;
  userId: string;
  userName?: string;
  channel?: string;
  query: string;
  action: string;
  response: string;
  success: boolean;
  duration?: number;
  metadata?: Record<string, unknown>;
}

export interface ConversationStats {
  totalQueries: number;
  uniqueUsers: number;
  actionBreakdown: Record<string, number>;
  successRate: number;
  avgResponseTime: number;
  topQueries: { query: string; count: number }[];
  recentActivity: ConversationEntry[];
}

// Message content extension for Discord-like platforms
export interface ExtendedMessageContent {
  text?: string;
  userName?: string;
  roles?: string[];
  [key: string]: unknown;
}

// Resolved context from conversationContextProvider
export interface ResolvedContext {
  originalMessage: string;
  resolvedQuestion: string | null;
  isConfirmation: boolean;
  resolutionFailed?: boolean;
}
