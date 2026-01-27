import type { Route, RouteRequest, RouteResponse, IAgentRuntime } from '@elizaos/core';
import { ConversationLoggerService } from './services/conversationLogger';
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

export const routes: Route[] = [
  {
    path: '/evangelist/stats',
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
    path: '/evangelist/recent',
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
    path: '/evangelist/search',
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
    path: '/evangelist/dashboard',
    type: 'GET',
    public: true,
    name: 'Evangelist',
    handler: async (req: RouteRequest, res: RouteResponse): Promise<void> => {
      try {
        // ESM-compatible way to get __dirname
        const currentDir = dirname(fileURLToPath(import.meta.url));
        const dashboardPath = join(currentDir, '..', 'public', 'dashboard.html');
        let html = readFileSync(dashboardPath, 'utf-8');

        // Inject URL prefix from reverse proxy headers or env
        // Common headers: X-Forwarded-Prefix, X-Script-Name, X-Ingress-Path
        const headers = req.headers || {};
        const prefix = (headers['x-forwarded-prefix'] as string)
          || (headers['x-script-name'] as string)
          || (headers['x-ingress-path'] as string)
          || process.env.URL_PREFIX
          || '';

        // Inject prefix as meta tag in <head>
        if (prefix) {
          html = html.replace(
            '<head>',
            `<head>\n  <meta name="api-prefix" content="${prefix}">`
          );
        }

        res.setHeader?.('Content-Type', 'text/html');
        res.send(html);
      } catch {
        res.status(404).send('<h1>Dashboard not found</h1>');
      }
    },
  },
];
