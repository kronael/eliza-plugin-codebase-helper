/**
 * Unit tests for ConversationLoggerService
 *
 * Tests cover:
 * - log() - adding conversation entries
 * - getRecent() - retrieving recent entries with limit
 * - getStats() - aggregating statistics
 * - search() - searching conversations
 * - getById() - finding entry by ID
 * - logFeedback() - logging user feedback
 * - getReactionCounts() - aggregating reactions
 */
import { describe, test, expect, beforeEach, afterEach, mock } from 'bun:test';
import { mkdirSync, rmSync, existsSync, readFileSync } from 'fs';
import { join } from 'path';

// Mock @elizaos/core before importing the service
mock.module('@elizaos/core', () => ({
  Service: class Service {
    runtime?: any;
    constructor(runtime?: any) {
      this.runtime = runtime;
    }
    static serviceType = 'base' as const;
    capabilityDescription = '';
  },
  logger: {
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
  },
}));

// Import after mocking
const { ConversationLoggerService } = await import('./conversationLogger');

const TEST_DATA_DIR = join(process.cwd(), 'tmp', 'test-logger');

// Mock minimal runtime
const mockRuntime = {} as any;

describe('ConversationLoggerService', () => {
  let service: ConversationLoggerService;

  beforeEach(async () => {
    // Clean test directory
    if (existsSync(TEST_DATA_DIR)) {
      rmSync(TEST_DATA_DIR, { recursive: true });
    }
    mkdirSync(TEST_DATA_DIR, { recursive: true });

    // Set env for test data dir
    process.env.DATADIR = TEST_DATA_DIR;

    // Start service
    service = (await ConversationLoggerService.start(mockRuntime)) as ConversationLoggerService;
  });

  afterEach(async () => {
    await service.stop();
    if (existsSync(TEST_DATA_DIR)) {
      rmSync(TEST_DATA_DIR, { recursive: true });
    }
    delete process.env.DATADIR;
  });

  describe('log()', () => {
    test('creates entry with generated id and timestamp', async () => {
      const id = await service.log({
        userId: 'user1',
        query: 'test query',
        action: 'SEARCH_CODE',
        response: 'test response',
        success: true,
      });

      expect(id).toBeDefined();
      expect(typeof id).toBe('string');
      expect(id.length).toBeGreaterThan(0);

      const entry = await service.getById(id);
      expect(entry).toBeDefined();
      expect(entry!.timestamp).toBeDefined();
      expect(entry!.userId).toBe('user1');
      expect(entry!.query).toBe('test query');
    });

    test('includes optional fields', async () => {
      const id = await service.log({
        userId: 'user1',
        userName: 'Test User',
        channel: 'general',
        query: 'query',
        action: 'HELP',
        response: 'response',
        success: true,
        duration: 150,
        metadata: { key: 'value' },
      });

      const entry = await service.getById(id);
      expect(entry!.userName).toBe('Test User');
      expect(entry!.channel).toBe('general');
      expect(entry!.duration).toBe(150);
      expect(entry!.metadata).toEqual({ key: 'value' });
    });

    test('persists to JSONL file', async () => {
      await service.log({
        userId: 'user1',
        query: 'test',
        action: 'A',
        response: 'r',
        success: true,
      });

      const date = new Date().toISOString().split('T')[0];
      const logFile = join(TEST_DATA_DIR, 'logs', 'conversations', `conversations-${date}.jsonl`);
      expect(existsSync(logFile)).toBe(true);

      const content = readFileSync(logFile, 'utf-8');
      const lines = content.trim().split('\n');
      expect(lines.length).toBe(1);

      const entry = JSON.parse(lines[0]);
      expect(entry.query).toBe('test');
    });
  });

  describe('getRecent()', () => {
    test('returns empty array when no entries', async () => {
      const recent = await service.getRecent();
      expect(recent).toEqual([]);
    });

    test('returns entries in reverse chronological order', async () => {
      await service.log({ userId: 'u1', query: 'first', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u2', query: 'second', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u3', query: 'third', action: 'A', response: 'r', success: true });

      const recent = await service.getRecent(10);
      expect(recent.length).toBe(3);
      expect(recent[0].query).toBe('third');
      expect(recent[1].query).toBe('second');
      expect(recent[2].query).toBe('first');
    });

    test('respects limit parameter', async () => {
      for (let i = 0; i < 10; i++) {
        await service.log({ userId: 'u', query: `q${i}`, action: 'A', response: 'r', success: true });
      }

      const recent = await service.getRecent(3);
      expect(recent.length).toBe(3);
    });

    test('uses default limit of 50', async () => {
      for (let i = 0; i < 60; i++) {
        await service.log({ userId: 'u', query: `q${i}`, action: 'A', response: 'r', success: true });
      }

      const recent = await service.getRecent();
      expect(recent.length).toBe(50);
    });
  });

  describe('getStats()', () => {
    test('returns zero stats when empty', async () => {
      const stats = await service.getStats();
      expect(stats.totalQueries).toBe(0);
      expect(stats.uniqueUsers).toBe(0);
      expect(stats.successRate).toBe(0);
      expect(stats.avgResponseTime).toBe(0);
      expect(stats.topQueries).toEqual([]);
      expect(stats.recentActivity).toEqual([]);
    });

    test('counts total queries correctly', async () => {
      await service.log({ userId: 'u1', query: 'q1', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u2', query: 'q2', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u3', query: 'q3', action: 'A', response: 'r', success: true });

      const stats = await service.getStats();
      expect(stats.totalQueries).toBe(3);
    });

    test('counts unique users correctly', async () => {
      await service.log({ userId: 'u1', query: 'q1', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u1', query: 'q2', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u2', query: 'q3', action: 'A', response: 'r', success: true });

      const stats = await service.getStats();
      expect(stats.uniqueUsers).toBe(2);
    });

    test('calculates action breakdown correctly', async () => {
      await service.log({ userId: 'u1', query: 'q', action: 'SEARCH_CODE', response: 'r', success: true });
      await service.log({ userId: 'u1', query: 'q', action: 'SEARCH_CODE', response: 'r', success: true });
      await service.log({ userId: 'u1', query: 'q', action: 'HELP', response: 'r', success: true });

      const stats = await service.getStats();
      expect(stats.actionBreakdown).toEqual({
        SEARCH_CODE: 2,
        HELP: 1,
      });
    });

    test('calculates success rate correctly', async () => {
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: false });

      const stats = await service.getStats();
      expect(stats.successRate).toBe(75); // 3/4 = 75%
    });

    test('calculates average response time correctly', async () => {
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true, duration: 100 });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true, duration: 200 });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true, duration: 300 });

      const stats = await service.getStats();
      expect(stats.avgResponseTime).toBe(200); // (100+200+300)/3
    });

    test('ignores entries without duration in avg calculation', async () => {
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true, duration: 100 });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true, duration: 200 });

      const stats = await service.getStats();
      expect(stats.avgResponseTime).toBe(150); // (100+200)/2
    });

    test('aggregates top queries with normalization', async () => {
      await service.log({ userId: 'u', query: 'How do I search?', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: 'how do i search?', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: '  HOW DO I SEARCH?  ', action: 'A', response: 'r', success: true });
      await service.log({ userId: 'u', query: 'different query', action: 'A', response: 'r', success: true });

      const stats = await service.getStats();
      expect(stats.topQueries.length).toBe(2);
      expect(stats.topQueries[0].query).toBe('how do i search?');
      expect(stats.topQueries[0].count).toBe(3);
    });

    test('limits top queries to 10', async () => {
      for (let i = 0; i < 15; i++) {
        await service.log({ userId: 'u', query: `unique query ${i}`, action: 'A', response: 'r', success: true });
      }

      const stats = await service.getStats();
      expect(stats.topQueries.length).toBe(10);
    });

    test('returns last 10 recent activities', async () => {
      for (let i = 0; i < 15; i++) {
        await service.log({ userId: 'u', query: `q${i}`, action: 'A', response: 'r', success: true });
      }

      const stats = await service.getStats();
      expect(stats.recentActivity.length).toBe(10);
      // Most recent first
      expect(stats.recentActivity[0].query).toBe('q14');
    });
  });

  describe('search()', () => {
    beforeEach(async () => {
      await service.log({ userId: 'u1', userName: 'Alice', query: 'search for functions', action: 'A', response: 'found it', success: true });
      await service.log({ userId: 'u2', userName: 'Bob', query: 'how to debug', action: 'A', response: 'use console', success: true });
      await service.log({ userId: 'u3', userName: 'Charlie', query: 'test coverage', action: 'A', response: 'use jest', success: true });
    });

    test('searches in query text', async () => {
      const results = await service.search('functions');
      expect(results.length).toBe(1);
      expect(results[0].query).toBe('search for functions');
    });

    test('searches in response text', async () => {
      const results = await service.search('console');
      expect(results.length).toBe(1);
      expect(results[0].response).toBe('use console');
    });

    test('searches in userName', async () => {
      const results = await service.search('alice');
      expect(results.length).toBe(1);
      expect(results[0].userName).toBe('Alice');
    });

    test('search is case insensitive', async () => {
      const results = await service.search('DEBUG');
      expect(results.length).toBe(1);
    });

    test('returns empty for no matches', async () => {
      const results = await service.search('nonexistent');
      expect(results).toEqual([]);
    });

    test('limits results to 50', async () => {
      for (let i = 0; i < 60; i++) {
        await service.log({ userId: 'u', query: `searchable ${i}`, action: 'A', response: 'r', success: true });
      }

      const results = await service.search('searchable');
      expect(results.length).toBe(50);
    });
  });

  describe('getById()', () => {
    test('returns entry by id', async () => {
      const id = await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });
      const entry = await service.getById(id);
      expect(entry).toBeDefined();
      expect(entry!.id).toBe(id);
    });

    test('returns undefined for non-existent id', async () => {
      const entry = await service.getById('non-existent-id');
      expect(entry).toBeUndefined();
    });
  });

  describe('logFeedback()', () => {
    test('logs feedback with metadata', async () => {
      const originalId = await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });

      await service.logFeedback(originalId, '👍', 'feedback-user');

      const recent = await service.getRecent(1);
      expect(recent[0].action).toBe('FEEDBACK');
      expect(recent[0].metadata).toEqual({
        originalEntryId: originalId,
        reaction: '👍',
        feedbackUserId: 'feedback-user',
      });
    });
  });

  describe('getReactionCounts()', () => {
    test('aggregates reactions by entry', async () => {
      const id1 = await service.log({ userId: 'u', query: 'q1', action: 'A', response: 'r', success: true });
      const id2 = await service.log({ userId: 'u', query: 'q2', action: 'A', response: 'r', success: true });

      await service.logFeedback(id1, '👍', 'user1');
      await service.logFeedback(id1, '👍', 'user2');
      await service.logFeedback(id1, '👎', 'user3');
      await service.logFeedback(id2, '❤️', 'user1');

      const counts = await service.getReactionCounts();
      expect(counts[id1]).toEqual({ '👍': 2, '👎': 1 });
      expect(counts[id2]).toEqual({ '❤️': 1 });
    });

    test('returns empty object when no feedback', async () => {
      await service.log({ userId: 'u', query: 'q', action: 'A', response: 'r', success: true });
      const counts = await service.getReactionCounts();
      expect(counts).toEqual({});
    });
  });

  describe('memory management', () => {
    test('maintains maxInMemory limit', async () => {
      for (let i = 0; i < 100; i++) {
        await service.log({ userId: 'u', query: `q${i}`, action: 'A', response: 'r', success: true });
      }

      const recent = await service.getRecent(200);
      expect(recent.length).toBe(100);
    });
  });
});
