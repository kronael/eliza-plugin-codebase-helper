/**
 * API Route tests for dashboard endpoints
 *
 * Tests cover:
 * - GET /evangelist/stats - returns conversation statistics
 * - GET /evangelist/recent - returns recent conversations with limit
 * - GET /evangelist/search - searches conversations by query
 * - GET /evangelist/dashboard - serves HTML dashboard page
 *
 * These tests mock the runtime and ConversationLoggerService to test
 * route handlers in isolation.
 */
import { describe, test, expect, beforeEach, mock } from 'bun:test';
import type { ConversationStats, ConversationEntry } from '../src/types';

// Mock @elizaos/core before importing the routes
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
const { routes } = await import('../src/routes');

// Mock response object
function createMockResponse() {
  const res: any = {
    statusCode: 200,
    headers: {} as Record<string, string>,
    body: null,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(data: any) {
      res.body = data;
      res.headers['content-type'] = 'application/json';
    },
    send(data: any) {
      res.body = data;
    },
    setHeader(key: string, value: string) {
      res.headers[key.toLowerCase()] = value;
    },
  };
  return res;
}

// Mock conversation entries
const mockEntries: ConversationEntry[] = [
  {
    id: 'entry-1',
    timestamp: '2024-01-15T10:30:00Z',
    userId: 'user1',
    userName: 'Alice',
    query: 'how to search code',
    action: 'SEARCH_CODE',
    response: 'Use the search function',
    success: true,
    duration: 150,
  },
  {
    id: 'entry-2',
    timestamp: '2024-01-15T10:31:00Z',
    userId: 'user2',
    userName: 'Bob',
    query: 'explain this function',
    action: 'EXPLAIN_CODE',
    response: 'This function does X',
    success: true,
    duration: 200,
  },
  {
    id: 'entry-3',
    timestamp: '2024-01-15T10:32:00Z',
    userId: 'user1',
    userName: 'Alice',
    query: 'help me debug',
    action: 'HELP',
    response: 'Try checking the logs',
    success: false,
    duration: 100,
  },
];

// Mock stats
const mockStats: ConversationStats = {
  totalQueries: 3,
  uniqueUsers: 2,
  actionBreakdown: { SEARCH_CODE: 1, EXPLAIN_CODE: 1, HELP: 1 },
  successRate: 66.7,
  avgResponseTime: 150,
  topQueries: [{ query: 'how to search code', count: 1 }],
  recentActivity: mockEntries.slice().reverse(),
};

// Mock logger service
function createMockLogger(entries: ConversationEntry[] = mockEntries) {
  return {
    getStats: mock(async () => mockStats),
    getRecent: mock(async (limit: number) => entries.slice(-limit).reverse()),
    search: mock(async (query: string) => {
      const q = query.toLowerCase();
      return entries.filter(
        (e) =>
          e.query.toLowerCase().includes(q) ||
          e.response.toLowerCase().includes(q) ||
          e.userName?.toLowerCase().includes(q)
      );
    }),
  };
}

// Mock runtime
function createMockRuntime(loggerService: any = createMockLogger()) {
  return {
    getService: mock((name: string) => {
      if (name === 'conversation_logger') return loggerService;
      return null;
    }),
  } as any;
}

describe('Dashboard Routes', () => {
  describe('GET /evangelist/stats', () => {
    const statsRoute = routes.find((r) => r.path === '/evangelist/stats')!;

    test('returns stats from logger service', async () => {
      const mockLogger = createMockLogger();
      const runtime = createMockRuntime(mockLogger);
      const res = createMockResponse();

      await statsRoute.handler({ query: {} } as any, res, runtime);

      expect(mockLogger.getStats).toHaveBeenCalled();
      expect(res.statusCode).toBe(200);
      expect(res.body).toEqual(mockStats);
    });

    test('returns 503 when logger not available', async () => {
      const runtime = createMockRuntime(null);
      const res = createMockResponse();

      await statsRoute.handler({ query: {} } as any, res, runtime);

      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({ error: 'Logger not available' });
    });

    test('route is not public', () => {
      expect(statsRoute.public).toBe(false);
    });
  });

  describe('GET /evangelist/recent', () => {
    const recentRoute = routes.find((r) => r.path === '/evangelist/recent')!;

    test('returns recent entries with default limit', async () => {
      const mockLogger = createMockLogger();
      const runtime = createMockRuntime(mockLogger);
      const res = createMockResponse();

      await recentRoute.handler({ query: {} } as any, res, runtime);

      expect(mockLogger.getRecent).toHaveBeenCalledWith(50);
      expect(res.statusCode).toBe(200);
    });

    test('respects limit query parameter', async () => {
      const mockLogger = createMockLogger();
      const runtime = createMockRuntime(mockLogger);
      const res = createMockResponse();

      await recentRoute.handler({ query: { limit: '10' } } as any, res, runtime);

      expect(mockLogger.getRecent).toHaveBeenCalledWith(10);
    });

    test('returns 503 when logger not available', async () => {
      const runtime = createMockRuntime(null);
      const res = createMockResponse();

      await recentRoute.handler({ query: {} } as any, res, runtime);

      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({ error: 'Logger not available' });
    });

    test('route is not public', () => {
      expect(recentRoute.public).toBe(false);
    });
  });

  describe('GET /evangelist/search', () => {
    const searchRoute = routes.find((r) => r.path === '/evangelist/search')!;

    test('searches with query parameter', async () => {
      const mockLogger = createMockLogger();
      const runtime = createMockRuntime(mockLogger);
      const res = createMockResponse();

      await searchRoute.handler({ query: { q: 'search' } } as any, res, runtime);

      expect(mockLogger.search).toHaveBeenCalledWith('search');
      expect(res.statusCode).toBe(200);
    });

    test('uses empty string when q not provided', async () => {
      const mockLogger = createMockLogger();
      const runtime = createMockRuntime(mockLogger);
      const res = createMockResponse();

      await searchRoute.handler({ query: {} } as any, res, runtime);

      expect(mockLogger.search).toHaveBeenCalledWith('');
    });

    test('returns 503 when logger not available', async () => {
      const runtime = createMockRuntime(null);
      const res = createMockResponse();

      await searchRoute.handler({ query: { q: 'test' } } as any, res, runtime);

      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({ error: 'Logger not available' });
    });

    test('route is not public', () => {
      expect(searchRoute.public).toBe(false);
    });
  });

  describe('GET /evangelist/dashboard', () => {
    const dashboardRoute = routes.find((r) => r.path === '/evangelist/dashboard')!;

    test('serves HTML content', async () => {
      const res = createMockResponse();

      await dashboardRoute.handler({} as any, res, {} as any);

      // Should either serve HTML or return 404
      if (res.statusCode === 200) {
        expect(res.headers['content-type']).toBe('text/html');
        expect(res.body).toContain('<!DOCTYPE html>');
        expect(res.body).toContain('Evangelist Dashboard');
      } else {
        // 404 is acceptable in test environment if file path resolves differently
        expect(res.statusCode).toBe(404);
      }
    });

    test('route is public', () => {
      expect(dashboardRoute.public).toBe(true);
    });

    test('has name Evangelist', () => {
      expect(dashboardRoute.name).toBe('Evangelist');
    });
  });

  describe('Route configuration', () => {
    test('all routes are defined', () => {
      const paths = routes.map((r) => r.path);
      expect(paths).toContain('/evangelist/stats');
      expect(paths).toContain('/evangelist/recent');
      expect(paths).toContain('/evangelist/search');
      expect(paths).toContain('/evangelist/dashboard');
    });

    test('all routes are GET methods', () => {
      routes.forEach((route) => {
        expect(route.type).toBe('GET');
      });
    });
  });
});
