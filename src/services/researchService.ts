import { Service } from '@elizaos/core';
import type { IAgentRuntime } from '@elizaos/core';
import { logger } from '@elizaos/core';
import type { ResearchRequest } from '../types/research';
import type { ResearchResult } from '../types/research';
import { FactsService } from './factsService';

const POLL_INTERVAL = 1000;
const TIMEOUT = 180000;
const MAX_QUESTION = 5000;
const MAX_QUEUE = 100;
const MIN_QUESTION = 3;
const MAX_AGE = 24 * 60 * 60 * 1000;
/** Minimum length for a finding to be considered valid */
const MIN_FINDING_LENGTH = 20;
/** Pattern to detect list item markers */
const LIST_MARKER_PATTERN = /^[\s]*[-*\d.)\]]+\s*/;

// Claude Code tool access - read-only operations plus git clone and web research
const ALLOWED_TOOLS = [
  'Read',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'Bash(ls:*)',
  'Bash(find:*)',
  'Bash(tree:*)',
  'Bash(head:*)',
  'Bash(tail:*)',
  'Bash(wc:*)',
  'Bash(cat:*)',
  'Bash(file:*)',
  'Bash(stat:*)',
  'Bash(git:*)',
  'Bash(curl:*)',
  'Bash(wget:*)',
  'Bash(npm:*)',
  'Bash(bun:*)',
].join(',');

const DISALLOWED_TOOLS = ['Edit', 'Write', 'NotebookEdit'].join(',');

const PROMPT = `Research the following question about this codebase or related topics.

QUESTION: {{QUESTION}}

Instructions:
1. Use WebSearch and WebFetch to research online documentation, articles, and resources
2. Clone relevant repositories using git commands if needed
3. Use ls, find, tree to explore directory structure
4. Search for relevant files using Glob and Grep
5. Read 2-4 key files to understand the answer
6. Run npm, bun, or other commands to gather information (read-only)
7. Provide a clear, accurate response with sources

Note: You have read-only access. You can:
- Research online (WebSearch, WebFetch)
- Clone repos (git clone)
- List files and explore directories
- Search and read code
- Run read-only commands
But you CANNOT edit or write files.

Format your response EXACTLY like this:

---COMPREHENSIVE---
[Detailed findings with file paths, code snippets, and sources]

---ANSWER---
[Concise 2-3 paragraph answer]

---SOURCES---
[List files you read and URLs you referenced, one per line]

---END---`;

export class ResearchService extends Service {
  static serviceType = 'research_processor' as const;
  capabilityDescription = 'Process research requests using Claude Code';

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private processing = false;
  private codebaseRoot: string = process.cwd();

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
  }

  static async start(runtime: IAgentRuntime): Promise<Service> {
    const service = new ResearchService(runtime);

    const settings = runtime.character?.settings as Record<string, unknown>;
    const codebaseSettings = settings?.codebase as Record<string, unknown>;
    if (codebaseSettings?.rootPath) {
      service.codebaseRoot = codebaseSettings.rootPath as string;
    }

    service.pollTimer = setInterval(() => {
      service.processQueue().catch((e) => {
        logger.error('[research] queue error:', e?.message || String(e));
      });
    }, POLL_INTERVAL);

    service.processQueue().catch((e) => {
      logger.error('[research] initial queue error:', e?.message || String(e));
    });

    logger.info(`[research] service started, polling every ${POLL_INTERVAL / 1000}s`);
    return service;
  }

  async stop(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    logger.info('[research] service stopped');
  }

  async processQueue(): Promise<void> {
    if (this.processing) return;

    this.processing = true;

    try {
      let queue = await this.getQueue();

      const cleaned = this.cleanup(queue);
      if (cleaned.length !== queue.length) {
        await this.saveQueue(cleaned);
        logger.debug(`cleaned ${queue.length - cleaned.length} old requests`);
        queue = cleaned;
      }

      const pending = queue.filter((r) => r.status === 'pending');
      if (pending.length === 0) return;

      logger.info(`[research] processing ${pending.length} pending requests`);

      for (const req of pending) {
        try {
          if (!this.validate(req)) {
            logger.warn(`invalid request ${req.id}, skipping`);
            req.status = 'failed';
            req.error = 'InvalidRequest: missing required fields';
            await this.saveQueue(queue);
            continue;
          }

          req.status = 'in_progress';
          await this.saveQueue(queue);

          const result = await this.research(req.question);

          await this.storeFact(req, result.comprehensive);

          req.status = 'completed';
          req.result = result;
          await this.saveQueue(queue);

          logger.info(`[research] completed: ${req.topic}`);

          // Send automatic notification to user
          await this.sendCompletionNotification(req);
        } catch (error) {
          const msg = (error as Error)?.message || String(error);
          logger.error(`[research] failed ${req.id}: ${msg}`);

          req.status = 'failed';
          req.error = msg;
          await this.saveQueue(queue);

          // Notify user of failure
          await this.sendFailureNotification(req, msg);
        }
      }
    } catch (error) {
      logger.error('[research] queue processing failed:', (error as Error)?.message || String(error));
    } finally {
      this.processing = false;
    }
  }

  private async getQueue(): Promise<ResearchRequest[]> {
    try {
      const queue = await this.runtime.getCache<ResearchRequest[]>('research_queue');
      return Array.isArray(queue) ? queue : [];
    } catch (error) {
      logger.error('[research] failed to get queue:', (error as Error)?.message || String(error));
      return [];
    }
  }

  private validate(req: ResearchRequest): boolean {
    return Boolean(
      req &&
      typeof req.id === 'string' &&
      req.id.length > 0 &&
      typeof req.question === 'string' &&
      req.question.trim().length >= MIN_QUESTION &&
      req.question.length <= MAX_QUESTION &&
      typeof req.topic === 'string' &&
      req.topic.length > 0
    );
  }

  private cleanup(queue: ResearchRequest[]): ResearchRequest[] {
    const now = Date.now();

    return queue.filter((r) => {
      if (r.status === 'pending' || r.status === 'in_progress') {
        return true;
      }

      const time = new Date(r.requestedAt).getTime();
      if (isNaN(time)) return false;

      return now - time < MAX_AGE;
    });
  }

  private async research(question: string): Promise<ResearchResult> {
    if (!question || question.trim().length < MIN_QUESTION) {
      throw new Error(`QuestionTooShort: min ${MIN_QUESTION} chars`);
    }
    if (question.length > MAX_QUESTION) {
      throw new Error(`QuestionTooLong: max ${MAX_QUESTION} chars`);
    }

    const sanitized = question.trim().slice(0, MAX_QUESTION);
    const prompt = PROMPT.replace('{{QUESTION}}', sanitized);

    const proc = Bun.spawn(
      [
        'claude',
        '-p',
        prompt,
        '--allowedTools',
        ALLOWED_TOOLS,
        '--disallowedTools',
        DISALLOWED_TOOLS,
      ],
      {
        cwd: this.codebaseRoot,
        stdout: 'pipe',
        stderr: 'pipe',
      }
    );

    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const timeout = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        try {
          proc.kill();
        } catch {
          // already exited
        }
        reject(new Error(`ResearchTimeout: exceeded ${TIMEOUT / 1000}s`));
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

      // Clear timeout on success
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      if (exitCode !== 0) {
        throw new Error(`ClaudeExit ${exitCode}: ${stderr.trim() || 'unknown'}`);
      }

      if (!output || output.trim().length === 0) {
        throw new Error('EmptyOutput: claude returned nothing');
      }

      return this.parseOutput(output);
    } catch (error) {
      // Clear timeout on error
      if (timeoutId) {
        clearTimeout(timeoutId);
      }

      // Ensure process is killed
      try {
        proc.kill();
      } catch {
        // already exited
      }
      throw error;
    }
  }

  private parseOutput(output: string): ResearchResult {
    // Handle empty or whitespace-only output
    const trimmedOutput = output?.trim();
    if (!trimmedOutput) {
      return {
        comprehensive: 'no findings',
        answer: 'research returned no results',
        sources: [],
        completedAt: new Date().toISOString(),
      };
    }

    // Use case-insensitive matching for section markers
    const compMatch = trimmedOutput.match(
      /---COMPREHENSIVE---\s*([\s\S]*?)(?=---ANSWER---|---SOURCES---|---END---|$)/i
    );
    const ansMatch = trimmedOutput.match(/---ANSWER---\s*([\s\S]*?)(?=---SOURCES---|---END---|$)/i);
    const srcMatch = trimmedOutput.match(/---SOURCES---\s*([\s\S]*?)(?=---END---|$)/i);

    // Fall back to full output if no structured sections found
    const comprehensive = compMatch?.[1]?.trim() || trimmedOutput;
    const answer = ansMatch?.[1]?.trim() || 'research complete, see findings';

    // Parse sources more robustly - handle various path formats
    const sourcesText = srcMatch?.[1]?.trim() || '';
    const sources = sourcesText
      .split('\n')
      .map((s) => s.trim())
      .map((s) => {
        // Remove leading list markers (-, *, numbers)
        const cleaned = s.replace(LIST_MARKER_PATTERN, '').trim();
        // Extract path if wrapped in backticks or quotes
        const pathMatch = cleaned.match(/[`"']?([/.][\w/.@-]+)[`"']?/);
        return pathMatch?.[1] || cleaned;
      })
      .filter((s) => s.length > 0 && (s.startsWith('/') || s.startsWith('.')));

    return {
      comprehensive,
      answer,
      sources,
      completedAt: new Date().toISOString(),
    };
  }

  private async storeFact(req: ResearchRequest, comprehensive: string): Promise<void> {
    const factsService = this.runtime.getService<FactsService>('facts');
    if (!factsService) {
      logger.warn('[research] facts service not available, cannot save findings');
      return;
    }

    if (!comprehensive || comprehensive.trim().length === 0) {
      logger.warn('[research] empty comprehensive text, nothing to save');
      return;
    }

    // Parse comprehensive findings into individual facts
    const findings = this.parseFindings(comprehensive);

    if (findings.length === 0) {
      logger.warn('[research] no valid findings extracted from research');
      return;
    }

    const savedPath = await factsService.saveFact(req.topic, findings);
    if (savedPath) {
      logger.debug(`[research] saved ${findings.length} findings for "${req.topic}"`);
    }
  }

  /**
   * Parse comprehensive research text into individual fact strings.
   * Handles various formats: bullet lists, numbered lists, paragraphs.
   */
  private parseFindings(text: string): string[] {
    const findings: string[] = [];
    const lines = text.split('\n');

    let currentParagraph = '';

    for (const line of lines) {
      const trimmed = line.trim();

      // Skip empty lines, headers, and section markers
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('---')) {
        // Save accumulated paragraph if substantial
        if (currentParagraph.length >= MIN_FINDING_LENGTH) {
          findings.push(currentParagraph.trim());
        }
        currentParagraph = '';
        continue;
      }

      // Skip code fence markers but not code content
      if (trimmed.startsWith('```')) {
        continue;
      }

      // Check if line is a list item
      const isListItem = LIST_MARKER_PATTERN.test(trimmed);

      if (isListItem) {
        // Save previous paragraph
        if (currentParagraph.length >= MIN_FINDING_LENGTH) {
          findings.push(currentParagraph.trim());
        }
        currentParagraph = '';

        // Clean list marker and add as finding
        const content = trimmed.replace(LIST_MARKER_PATTERN, '').trim();
        if (content.length >= MIN_FINDING_LENGTH) {
          findings.push(content);
        }
      } else {
        // Accumulate into paragraph
        currentParagraph += (currentParagraph ? ' ' : '') + trimmed;
      }
    }

    // Don't forget last paragraph
    if (currentParagraph.length >= MIN_FINDING_LENGTH) {
      findings.push(currentParagraph.trim());
    }

    return findings;
  }

  private async saveQueue(queue: ResearchRequest[]): Promise<void> {
    await this.runtime.setCache('research_queue', queue);
  }

  async getPendingCount(): Promise<number> {
    const queue = await this.getQueue();
    return queue.filter((r) => r.status === 'pending').length;
  }

  async getCompleted(question: string): Promise<ResearchResult | null> {
    if (!question || typeof question !== 'string') return null;

    const queue = await this.getQueue();
    const normalized = question.trim().toLowerCase();
    const found = queue.find(
      (r) => r.status === 'completed' && r.question.trim().toLowerCase() === normalized && r.result
    );
    return found?.result ?? null;
  }

  async queueRequest(
    question: string,
    trigger: ResearchRequest['trigger'],
    similarity?: number,
    context?: { roomId?: string; entityId?: string; worldId?: string }
  ): Promise<ResearchRequest | null> {
    if (!question || typeof question !== 'string') {
      logger.warn('[research] invalid question: empty or not a string');
      return null;
    }

    const trimmed = question.trim();
    if (trimmed.length < MIN_QUESTION) {
      logger.warn(`[research] question too short: ${trimmed.length} chars`);
      return null;
    }
    if (trimmed.length > MAX_QUESTION) {
      logger.warn(`[research] question too long: ${trimmed.length} chars`);
      return null;
    }

    const queue = await this.getQueue();

    const active = queue.filter((r) => r.status === 'pending' || r.status === 'in_progress').length;
    if (active >= MAX_QUEUE) {
      logger.warn(`[research] queue full: ${active}/${MAX_QUEUE}`);
      return null;
    }

    const normalized = trimmed.toLowerCase();
    const dup = queue.find(
      (r) =>
        (r.status === 'pending' || r.status === 'in_progress') &&
        r.question.trim().toLowerCase() === normalized
    );
    if (dup) {
      logger.debug(`duplicate request: ${trimmed.slice(0, 50)}...`);
      return dup;
    }

    const request: ResearchRequest = {
      id: crypto.randomUUID(),
      topic: this.extractTopic(trimmed),
      question: trimmed,
      requestedAt: new Date().toISOString(),
      status: 'pending',
      trigger,
      similarity,
      roomId: context?.roomId,
      entityId: context?.entityId,
      worldId: context?.worldId,
    };

    queue.push(request);
    await this.saveQueue(queue);

    logger.info(`[research] queued: ${request.topic} (${request.id})`);
    return request;
  }

  private extractTopic(question: string): string {
    const text = question.toLowerCase();

    if (text.includes('plugin')) return 'plugins';
    if (text.includes('action')) return 'actions';
    if (text.includes('provider')) return 'providers';
    if (text.includes('service')) return 'services';
    if (text.includes('evaluator')) return 'evaluators';
    if (text.includes('runtime')) return 'runtime';
    if (text.includes('database') || text.includes('memory')) return 'database';
    if (text.includes('config') || text.includes('setting')) return 'config';
    if (text.includes('test')) return 'testing';
    if (text.includes('build') || text.includes('deploy')) return 'deploy';

    return 'general';
  }

  /**
   * Send notification to user when research completes
   */
  private async sendCompletionNotification(req: ResearchRequest): Promise<void> {
    if (!req.roomId || !req.result) {
      logger.debug('[research] skipping notification - no room or result');
      return;
    }

    try {
      const { answer, sources } = req.result;

      // Format sources list
      const sourcesList =
        sources.length > 0 ? `\n\nSources:\n${sources.map((s) => `- ${s}`).join('\n')}` : '';

      const notificationText = `Research completed for "${req.topic}":\n\n${answer}${sourcesList}`;

      // Store notification in cache for the room
      const cacheKey = `research_notification:${req.roomId}`;
      await this.runtime.setCache(cacheKey, {
        requestId: req.id,
        topic: req.topic,
        question: req.question,
        answer,
        sources,
        completedAt: req.result.completedAt,
        text: notificationText,
        status: 'completed',
      });

      logger.info(`[research] notification stored for room ${req.roomId}`);
    } catch (error) {
      logger.error('[research] failed to send notification:', (error as Error)?.message || String(error));
    }
  }

  /**
   * Send notification to user when research fails
   */
  private async sendFailureNotification(req: ResearchRequest, errorMsg: string): Promise<void> {
    if (!req.roomId) {
      logger.debug('[research] skipping failure notification - no room');
      return;
    }

    try {
      const isTimeout = errorMsg.includes('Timeout') || errorMsg.includes('timeout');
      const errorType = isTimeout ? 'timed out' : 'failed';

      const notificationText = `Research ${errorType} for "${req.topic}": ${errorMsg}`;

      // Store failure notification in cache for the room
      const cacheKey = `research_notification:${req.roomId}`;
      await this.runtime.setCache(cacheKey, {
        requestId: req.id,
        topic: req.topic,
        question: req.question,
        error: errorMsg,
        errorType,
        text: notificationText,
        status: 'failed',
      });

      logger.info(`[research] failure notification stored for room ${req.roomId}`);
    } catch (error) {
      logger.error('[research] failed to send failure notification:', (error as Error)?.message || String(error));
    }
  }
}
