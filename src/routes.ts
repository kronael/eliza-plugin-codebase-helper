import type { Route, RouteRequest, RouteResponse, IAgentRuntime } from '@elizaos/core';
import { ConversationLoggerService } from './services/conversationLogger';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

export const routes: Route[] = [
  {
    path: '/codebase-helper/stats',
    type: 'GET',
    public: false,
    handler: async (
      req: RouteRequest,
      res: RouteResponse,
      runtime: IAgentRuntime
    ): Promise<void> => {
      const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
      if (!logger) {
        res.status(503).json({ error: 'Logger not available' });
        return;
      }

      const stats = await logger.getStats();
      res.json(stats);
    },
  },
  {
    path: '/codebase-helper/recent',
    type: 'GET',
    public: false,
    handler: async (
      req: RouteRequest,
      res: RouteResponse,
      runtime: IAgentRuntime
    ): Promise<void> => {
      const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
      if (!logger) {
        res.status(503).json({ error: 'Logger not available' });
        return;
      }

      const limit = parseInt((req.query?.limit as string) || '50');
      const recent = await logger.getRecent(limit);
      res.json(recent);
    },
  },
  {
    path: '/codebase-helper/search',
    type: 'GET',
    public: false,
    handler: async (
      req: RouteRequest,
      res: RouteResponse,
      runtime: IAgentRuntime
    ): Promise<void> => {
      const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
      if (!logger) {
        res.status(503).json({ error: 'Logger not available' });
        return;
      }

      const query = (req.query?.q as string) || '';
      const results = await logger.search(query);
      res.json(results);
    },
  },
  {
    path: '/codebase-helper/dashboard',
    type: 'GET',
    public: true,
    name: 'CodeHelper',
    handler: async (req: RouteRequest, res: RouteResponse): Promise<void> => {
      try {
        // ESM-compatible way to get __dirname
        const currentDir = dirname(fileURLToPath(import.meta.url));
        const dashboardPath = join(currentDir, '..', 'public', 'dashboard.html');
        const html = readFileSync(dashboardPath, 'utf-8');
        res.setHeader?.('Content-Type', 'text/html');
        res.send(html);
      } catch {
        res.status(404).send('<h1>Dashboard not found</h1>');
      }
    },
  },
];
