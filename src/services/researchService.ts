import { Service } from '@elizaos/core';
import type { IAgentRuntime } from '@elizaos/core';
import { logger } from '@elizaos/core';
import type { ResearchRequest } from '../types/research';
import type { ResearchResult } from '../types/research';
import { FactsService } from './factsService';

const POLL_INTERVAL = 1000;
const TIMEOUT = 1800000; // 30 min
const MAX_QUESTION = 5000;
const MAX_QUEUE = 100;
const MIN_QUESTION = 3;
const MAX_AGE = 24 * 60 * 60 * 1000;
const MIN_FINDING_LENGTH = 20;
const LIST_MARKER_PATTERN = /^[\s]*[-*\d.)\]]+\s*/;

// Read-only tools + Write(*/CLAUDE.md) for institutional knowledge
// NOTE: npm/bun removed - can execute arbitrary code via package.json scripts
const ALLOWED_TOOLS = [
  'Read',
  'Glob',
  'Grep',
  'WebSearch',
  'WebFetch',
  'Write(*/CLAUDE.md)',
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
].join(',');

const DISALLOWED_TOOLS = ['Edit', 'NotebookEdit'].join(',');

// Output format - concise, CLAUDE.md style
const OUTPUT_FORMAT = `
# Output Format

---COMPREHENSIVE---
[Detailed findings with file:line references and code quotes]

---ANSWER---
[2-3 paragraph summary]

---SOURCES---
[Files read and URLs fetched, one per line]

---END---

Include file paths with line numbers. Quote code. No guessing.`;

function buildResearchPrompt(runtime: IAgentRuntime): string {
  const researchSettings = runtime.character?.settings?.research as any;

  // Context from character settings
  const focus = researchSettings?.focus || 'this codebase';
  const githubOrg = researchSettings?.githubOrg || '';
  const projects = researchSettings?.relatedProjects || [];
  const additionalContext = researchSettings?.additionalContext || [];
  const websites = researchSettings?.websites || [];
  const documentation = researchSettings?.documentation || [];

  // Build projects list
  const projectsList = projects
    .map(
      (p: any) =>
        `- **${p.name}**: ${p.description}${p.repos && p.repos.length > 0 ? ` (repos: ${p.repos.join(', ')})` : ''}`
    )
    .join('\n');

  // Build known repos list
  const knownRepos = projects
    .flatMap((p: any) => p.repos || [])
    .map((repo: string) => `- https://github.com/${githubOrg}/${repo}`)
    .join('\n');

  // Build additional context list
  const contextList = additionalContext.map((c: string) => `- ${c}`).join('\n');

  // Build websites list
  const websitesList = websites.map((w: any) =>
    typeof w === 'string' ? `- ${w}` : `- ${w.url}${w.description ? ` - ${w.description}` : ''}`
  ).join('\n');

  // Build documentation list
  const docsList = documentation.map((d: any) =>
    typeof d === 'string' ? `- ${d}` : `- ${d.url}${d.description ? ` - ${d.description}` : ''}`
  ).join('\n');

  // Build context section
  let contextSection = `# Context: ${focus.toUpperCase()}\n`;
  if (projectsList) contextSection += `\n**Projects:**\n${projectsList}\n`;
  if (knownRepos) contextSection += `\n**Repositories** (GitHub: ${githubOrg}):\n${knownRepos}\n`;
  if (websitesList) contextSection += `\n**Websites:**\n${websitesList}\n`;
  if (docsList) contextSection += `\n**Documentation:**\n${docsList}\n`;
  if (contextList) contextSection += `\n**Additional context:**\n${contextList}\n`;

  return `Research the following question.

QUESTION: {{QUESTION}}

${contextSection}
# Workspace

- **{{CODEBASE_DIR}}**: Persistent storage for git clones (check here first before cloning)
- **Current dir**: {{CODEBASE_ROOT}} (the bot's codebase)

${OUTPUT_FORMAT}`;
}

export class ResearchService extends Service {
  static serviceType = 'research_processor' as const;
  capabilityDescription = 'Process research requests using Claude Code';

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private processing = false;
  private codebaseRoot: string = process.cwd();
  private codebaseDir: string = process.env.CODEBASE_DIR || '/tmp/codebase';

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

    // Set codebase directory for persistent research data (git clones, etc)
    // Priority: CODEBASE_DIR env var > PREFIX/data/codebase > ./data/codebase
    const prefix = process.env.PREFIX || '';
    const defaultPath = prefix ? `${prefix}/data/codebase` : './data/codebase';

    service.codebaseDir = process.env.CODEBASE_DIR || defaultPath;
    logger.info(`[research] codebase directory (persistent): ${service.codebaseDir}`);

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

          const progressTimers = this.startProgressUpdates(req);

          let result: ResearchResult;
          try {
            result = await this.research(req.question, req.conversationContext);
            await this.storeFact(req, result.comprehensive);

            if (progressTimers) {
              progressTimers.forEach((timer) => clearTimeout(timer));
            }
          } catch (error) {
            if (progressTimers) {
              progressTimers.forEach((timer) => clearTimeout(timer));
            }
            throw error;
          }

          req.status = 'completed';
          req.result = result;
          await this.saveQueue(queue);

          logger.info(`[research] completed: ${req.topic}`);

          await this.sendCompletionNotification(req);
          await this.generateAndSendResponse(req);
        } catch (error) {
          const msg = (error as Error)?.message || String(error);
          logger.error(`[research] failed ${req.id}: ${msg}`);

          req.status = 'failed';
          req.error = msg;
          await this.saveQueue(queue);

          await this.sendFailureNotification(req, msg);
        }
      }
    } catch (error) {
      logger.error(
        '[research] queue processing failed:',
        (error as Error)?.message || String(error)
      );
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

  private async research(question: string, conversationContext?: string): Promise<ResearchResult> {
    if (!question || question.trim().length < MIN_QUESTION) {
      throw new Error(`QuestionTooShort: min ${MIN_QUESTION} chars`);
    }
    if (question.length > MAX_QUESTION) {
      throw new Error(`QuestionTooLong: max ${MAX_QUESTION} chars`);
    }

    const sanitized = question.trim().slice(0, MAX_QUESTION);

    const basePrompt = buildResearchPrompt(this.runtime);

    const contextSection = conversationContext
      ? `\n\n# Conversation Context\n\nRecent conversation in this channel:\n\`\`\`\n${conversationContext}\n\`\`\`\n\nUse this context to understand references like "that", "it", "the thing we discussed", etc.\n`
      : '';

    const promptWithDirs = (basePrompt + contextSection)
      .replace('{{QUESTION}}', sanitized)
      .replace('{{CODEBASE_DIR}}', this.codebaseDir)
      .replace('{{CODEBASE_ROOT}}', this.codebaseRoot);

    logger.debug(`[research] codebase dir: ${this.codebaseDir}`);
    logger.info(
      `[research] question: "${sanitized.substring(0, 100)}${sanitized.length > 100 ? '...' : ''}"`
    );
    if (conversationContext) {
      logger.debug(`[research] context: ${conversationContext.length} chars`);
    }

    const proc = Bun.spawn(
      [
        'claude',
        '-p',
        promptWithDirs,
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

      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      if (exitCode !== 0) {
        logger.error(`[research] claude exited with code ${exitCode}`);
        logger.error(`[research] stderr: ${stderr.substring(0, 500)}`);
        throw new Error(`ClaudeExit ${exitCode}: ${stderr.trim() || 'unknown'}`);
      }

      if (!output || output.trim().length === 0) {
        logger.error('[research] claude returned empty output');
        logger.debug(`[research] stderr: ${stderr.substring(0, 500)}`);
        throw new Error('EmptyOutput: claude returned nothing');
      }

      logger.debug(`[research] claude output: ${output.length} chars`);

      const result = this.parseOutput(output);
      logger.debug(`[research] parsed ${result.sources.length} sources`);

      return result;
    } catch (error) {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }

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

  private async getConversationContext(roomId?: string): Promise<string | undefined> {
    if (!roomId) {
      return undefined;
    }

    try {
      // Get configuration from character settings with sensible defaults
      const historyCountSetting = this.runtime.getSetting('research.conversationHistoryCount');
      const maxCharsSetting = this.runtime.getSetting('research.conversationHistoryMaxChars');

      const historyCount = typeof historyCountSetting === 'number' ? historyCountSetting : 15;
      const maxChars = typeof maxCharsSetting === 'number' ? maxCharsSetting : 2000;

      const memories = await this.runtime.getMemories({
        roomId: roomId as `${string}-${string}-${string}-${string}-${string}`,
        tableName: 'memories',
        count: historyCount,
        unique: false,
      });

      if (!memories || memories.length === 0) {
        return undefined;
      }

      const transcript = memories
        .reverse()
        .map((mem) => {
          const isAgent = mem.agentId === this.runtime.agentId;
          const userName = isAgent ? this.runtime.character.name : mem.content?.userName || 'User';
          const text = mem.content?.text || '';
          return `${userName}: ${text}`;
        })
        .join('\n');

      // Apply configurable character limit
      const limited =
        transcript.length > maxChars ? transcript.slice(0, maxChars) + '...' : transcript;

      logger.debug(
        `[research] conversation context: ${memories.length} messages, ${limited.length} chars (limit: ${historyCount} messages, ${maxChars} chars)`
      );

      return limited;
    } catch (error) {
      logger.warn('[research] failed to get context:', (error as Error)?.message || String(error));
      return undefined;
    }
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

    // get conversation context
    const conversationContext = await this.getConversationContext(context?.roomId);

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
      conversationContext,
    };

    queue.push(request);
    await this.saveQueue(queue);

    logger.info(`[research] queued: ${request.topic} (${request.id})`);
    logger.debug(
      `[research] question: "${request.question.substring(0, 200)}${request.question.length > 200 ? '...' : ''}"`
    );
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

  private startProgressUpdates(req: ResearchRequest): ReturnType<typeof setTimeout>[] | null {
    if (!req.roomId) {
      return null;
    }

    const timers: ReturnType<typeof setTimeout>[] = [];

    // fire and forget - don't await
    timers.push(
      setTimeout(() => {
        this.sendProgressUpdate(req.roomId!, req, 2).catch((e) =>
          logger.debug('[research] progress update failed:', e?.message || String(e))
        );
      }, 120000)
    );

    timers.push(
      setTimeout(() => {
        this.sendProgressUpdate(req.roomId!, req, 5).catch((e) =>
          logger.debug('[research] progress update failed:', e?.message || String(e))
        );
      }, 300000)
    );

    timers.push(
      setTimeout(() => {
        this.sendProgressUpdate(req.roomId!, req, 10).catch((e) =>
          logger.debug('[research] progress update failed:', e?.message || String(e))
        );
      }, 600000)
    );

    timers.push(
      setTimeout(() => {
        this.sendProgressUpdate(req.roomId!, req, 15).catch((e) =>
          logger.debug('[research] progress update failed:', e?.message || String(e))
        );
      }, 900000)
    );

    return timers;
  }

  // Direct send via client service (workaround for core bug)
  private async sendDirectMessage(roomId: string, message: string): Promise<void> {
    try {
      const room = await this.runtime.getRoom(
        roomId as `${string}-${string}-${string}-${string}-${string}`
      );
      if (!room) {
        logger.error(`[research] room not found: ${roomId}`);
        return;
      }

      const source = room.source;

      // Get the appropriate service based on source
      const service = this.runtime.getService<any>(source);
      if (!service) {
        logger.error(`[research] ${source} service not found`);
        return;
      }

      // Call the service's send method directly
      if (service.handleSendMessage) {
        await service.handleSendMessage(
          this.runtime,
          {
            source,
            roomId: roomId as `${string}-${string}-${string}-${string}-${string}`,
          },
          {
            text: message,
          }
        );
        logger.debug(`[research] sent via ${source} to ${roomId}`);
      } else {
        logger.error(`[research] ${source} service doesn't have handleSendMessage method`);
      }
    } catch (error) {
      logger.error(
        '[research] failed to send message:',
        (error as Error)?.message || String(error)
      );
    }
  }

  private async sendProgressUpdate(
    roomId: string,
    req: ResearchRequest,
    min: number
  ): Promise<void> {
    const messages: Record<number, string> = {
      2: '🔍 still researching, exploring repos...',
      5: '📖 deep dive in progress, reading documentation...',
      10: '🔎 comprehensive analysis, cross-referencing files...',
      15: '📝 finalizing findings and compiling report...',
    };

    const msg = messages[min] || `🔍 research in progress (${min} min)...`;
    await this.sendDirectMessage(roomId, msg);
  }

  private async sendCompletionNotification(req: ResearchRequest): Promise<void> {
    if (!req.roomId || !req.result) {
      logger.debug('[research] skipping notification - no room or result');
      return;
    }

    const { answer, comprehensive, sources } = req.result;

    // Format sources list
    const sourcesList =
      sources.length > 0 ? `\n\nSources:\n${sources.map((s) => `- ${s}`).join('\n')}` : '';

    // If we have a parsed answer, send it. Otherwise send comprehensive findings (truncated if needed)
    let mainContent: string;
    let factsNote = '';

    if (answer && answer !== 'research complete, see findings') {
      mainContent = answer;
      // Add note about comprehensive findings being available in facts
      factsNote = '\n\n💾 Comprehensive findings saved to facts/ and loaded into my memory.';
    } else {
      // No parsed answer - send comprehensive findings (first 1500 chars)
      const maxLength = 1500;
      if (comprehensive.length > maxLength) {
        mainContent = comprehensive.slice(0, maxLength) + '\n\n...(truncated)';
        factsNote = '\n\n💾 Full findings saved to facts/research/ and loaded into my memory.';
      } else {
        mainContent = comprehensive;
        factsNote = '\n\n💾 Findings saved to facts/ and loaded into my memory.';
      }
    }

    const notificationText = `✅ research complete!\n\n${mainContent}${sourcesList}${factsNote}`;

    await this.sendDirectMessage(req.roomId, notificationText);
  }

  private async sendFailureNotification(req: ResearchRequest, errorMsg: string): Promise<void> {
    if (!req.roomId) {
      return;
    }

    const preview = req.question.length > 80 ? req.question.substring(0, 80) + '...' : req.question;

    // Detect failure type and craft appropriate apologetic message
    let message: string;

    if (errorMsg.includes('Timeout') || errorMsg.includes('timeout')) {
      message = `WHOA that was a MARATHON! 🏃‍♂️ Hit the 30-minute timeout - your question sent me down a DEEP rabbit hole!

Let's narrow this down:
• Got a specific file or component in mind?
• Which part? (setup/architecture/usage/integration?)
• Or want me to do a quick grep of the local code instead?

Give me something more focused and I'll CRUSH it! 💪`;
    } else if (errorMsg.includes('EmptyOutput') || errorMsg.includes('empty')) {
      message = `UH OH! 😅 Came back empty-handed on "${preview}".

Possibilities:
• Can't find it in the repos I searched
• Question might be phrased in a way I didn't understand
• Could be outside my research scope

Try this:
• Be more specific - what EXACTLY are you looking for?
• Different keywords maybe?
• Or I can grep the local code real quick?`;
    } else if (errorMsg.includes('ClaudeExit') || errorMsg.includes('exit code')) {
      message = `OOPS! 💥 Research process hit an error and crashed.

Usually just a hiccup. Want to:
• Try again? (might just work the second time)
• Rephrase it more specifically?
• Or quick local grep instead?`;
    } else if (errorMsg.includes('QuestionTooShort')) {
      message = `YO! That question was TOO SHORT for me to figure out what you need! 🤔

Help me out:
• Add more details - what do you REALLY want to know?
• Which specific aspect?
• Throw in some keywords or topics!`;
    } else if (errorMsg.includes('QuestionTooLong')) {
      message = `WHOA! 😵 That's a NOVEL not a question! (over 5000 chars!)

Break it down:
• Split into smaller focused questions?
• One aspect at a time?
• TL;DR the main thing you want to know?`;
    } else {
      // Generic fallback for unknown errors
      message = `AH DANG! 😤 Couldn't finish the research on "${preview}".

What now?
• Rephrase it more specifically?
• Focus on one particular thing?
• Or want me to just grep the local code real quick?`;
    }

    await this.sendDirectMessage(req.roomId, message);
  }

  private async generateAndSendResponse(req: ResearchRequest): Promise<void> {
    if (!req.roomId || !req.result) {
      logger.debug('[research] skipping response generation - no room or result');
      return;
    }

    const { comprehensive, answer, sources } = req.result;

    // Use the parsed answer if available, otherwise use comprehensive findings
    const findings = answer !== 'research complete, see findings' ? answer : comprehensive;

    // Build prompt to generate a natural response in bot's personality
    const prompt = `You are ${this.runtime.character.name}, an enthusiastic codebase helper bot.

A user asked: "${req.question}"

Research findings:
${findings}

${sources.length > 0 ? `\nSources found:\n${sources.join('\n')}` : ''}

Based on these research findings, provide a helpful and enthusiastic response to the user's question. Reference specific files and code when relevant. Keep your personality: energetic, thorough, and honest. If the findings don't fully answer the question, acknowledge that.`;

    try {
      const result = await this.runtime.generateText(prompt, {
        includeCharacter: true,
        modelType: 'TEXT_LARGE',
      });

      const text = result?.text?.trim();

      if (text) {
        await this.sendDirectMessage(req.roomId, text);
      } else {
        logger.debug('[research] empty response from model');
      }
    } catch (error) {
      logger.error(
        '[research] failed to generate response:',
        (error as Error)?.message || String(error)
      );
      // Don't fail the whole process if response generation fails
    }
  }
}
