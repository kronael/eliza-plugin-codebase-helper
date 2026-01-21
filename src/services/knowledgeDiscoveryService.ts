import { Service } from '@elizaos/core';
import type { IAgentRuntime } from '@elizaos/core';
import type { UUID } from '@elizaos/core';
import { logger } from '@elizaos/core';

const TIMEOUT = 300000; // 5 min
const DEFAULT_WORLD_ID = '00000000-0000-0000-0000-000000000000' as UUID;

const DISCOVERY_PROMPT = `Analyze this repository and create a knowledge summary.

Output as YAML covering:
- structure: key directories and purposes
- patterns: how services, actions, providers work
- rules: from CLAUDE.md or README
- files: important entry points and types

Be concise but complete.`;

interface RepoConfig {
  path: string;
  include?: string[];
  exclude?: string[];
}

interface OnlineConfig {
  url: string;
  crawlDepth?: number;
  refreshInterval?: string;
}

interface DiscoveryConfig {
  enabled: boolean;
  repos: RepoConfig[];
  online: OnlineConfig[];
  refresh: {
    intervalMs: number;
    onKnowledgeGap: boolean;
  };
}

export class KnowledgeDiscoveryService extends Service {
  static serviceType = 'knowledge_discovery' as const;
  capabilityDescription = 'Discover and index knowledge sources';

  private discovering = false;
  private abortController: AbortController | null = null;

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
  }

  static async start(runtime: IAgentRuntime): Promise<Service> {
    const service = new KnowledgeDiscoveryService(runtime);
    const config = service.getConfig();

    if (!config.enabled) {
      logger.info('knowledge discovery disabled');
      return service;
    }

    runtime.registerTaskWorker({
      name: 'KNOWLEDGE_REFRESH',
      execute: async (rt) => {
        const svc = rt.getService<KnowledgeDiscoveryService>('knowledge_discovery');
        if (svc) await svc.runDiscovery();
      },
    });

    const existing = await runtime.getTasksByName('KNOWLEDGE_REFRESH');
    if (existing.length === 0 && config.refresh.intervalMs > 0) {
      await runtime.createTask({
        name: 'KNOWLEDGE_REFRESH',
        description: 'Refresh knowledge sources',
        worldId: DEFAULT_WORLD_ID,
        metadata: {
          updateInterval: config.refresh.intervalMs,
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        tags: ['queue', 'repeat'],
      });
      const mins = config.refresh.intervalMs / 1000 / 60;
      logger.info(`knowledge discovery: refresh every ${mins}min`);
    }

    service.runDiscovery().catch((e) => {
      logger.error('initial discovery failed:', e?.message || String(e));
    });

    return service;
  }

  async stop(): Promise<void> {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    logger.info('knowledge discovery stopped');
  }

  getConfig(): DiscoveryConfig {
    const settings = this.runtime.character?.settings as Record<string, unknown> | undefined;
    const knowledge = settings?.knowledge as Record<string, unknown> | undefined;
    const discovery = knowledge?.discovery as Partial<DiscoveryConfig> | undefined;

    return {
      enabled: discovery?.enabled ?? false,
      repos: (discovery?.repos as RepoConfig[]) ?? [],
      online: (discovery?.online as OnlineConfig[]) ?? [],
      refresh: {
        intervalMs: discovery?.refresh?.intervalMs ?? 86400000,
        onKnowledgeGap: discovery?.refresh?.onKnowledgeGap ?? true,
      },
    };
  }

  async runDiscovery(): Promise<void> {
    if (this.discovering) return;

    this.discovering = true;
    this.abortController = new AbortController();
    const config = this.getConfig();

    try {
      logger.info(`discovery: ${config.repos.length} repos, ${config.online.length} online`);

      for (const repo of config.repos) {
        if (this.abortController.signal.aborted) break;
        try {
          await this.discoverRepo(repo);
        } catch (error) {
          logger.error(`repo ${repo.path}:`, (error as Error)?.message || String(error));
        }
      }

      for (const source of config.online) {
        if (this.abortController.signal.aborted) break;
        try {
          await this.crawlOnline(source);
        } catch (error) {
          logger.error(`${source.url}:`, (error as Error)?.message || String(error));
        }
      }

      logger.info('discovery complete');
    } finally {
      this.discovering = false;
      this.abortController = null;
    }
  }

  private async discoverRepo(repo: RepoConfig): Promise<void> {
    logger.info(`discovering: ${repo.path}`);

    const output = await this.runClaude(DISCOVERY_PROMPT, repo.path);
    const now = new Date().toISOString();
    const text = `# Knowledge: ${repo.path}\nDiscovered: ${now}\n\n${output}`;

    await this.store(`repo:${this.slugify(repo.path)}`, text);
    logger.info(`discovered: ${repo.path}`);
  }

  private async crawlOnline(source: OnlineConfig): Promise<void> {
    logger.info(`crawling: ${source.url}`);

    const response = await fetch(source.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    const html = await response.text();
    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    const title = titleMatch?.[1]?.trim() || 'Untitled';
    const descMatch = html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i
    );
    const desc = descMatch?.[1]?.trim() || '';

    const now = new Date().toISOString();
    const text = `# Knowledge: ${source.url}\nTitle: ${title}\nFetched: ${now}\n\n${desc}`;

    await this.store(`online:${this.slugify(source.url)}`, text);
    logger.info(`crawled: ${source.url}`);
  }

  private async runClaude(prompt: string, cwd: string): Promise<string> {
    const proc = Bun.spawn(['claude', '-p', prompt], {
      cwd,
      stdout: 'pipe',
      stderr: 'pipe',
    });

    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // already exited
        }
        reject(new Error('discovery timeout'));
      }, TIMEOUT);
    });

    try {
      const [output, stderr, exitCode] = await Promise.race([
        Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]),
        timeout,
      ]);

      if (exitCode !== 0) {
        throw new Error(`exit ${exitCode}: ${stderr.trim()}`);
      }
      return output;
    } catch (error) {
      try {
        proc.kill();
      } catch {
        // already exited
      }
      throw error;
    }
  }

  private async store(key: string, text: string): Promise<void> {
    await this.runtime.createMemory(
      {
        content: { text },
        entityId: this.runtime.agentId as UUID,
        roomId: this.runtime.agentId as UUID,
      },
      'facts'
    );

    const cache = (await this.runtime.getCache<Record<string, string>>('knowledge')) || {};
    cache[key] = text;
    await this.runtime.setCache('knowledge', cache);
  }

  private slugify(str: string): string {
    return str
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);
  }

  async getKnowledge(): Promise<Record<string, string> | null> {
    return (await this.runtime.getCache<Record<string, string>>('knowledge')) || null;
  }
}
