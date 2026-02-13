import { Service, logger, ModelType } from '@elizaos/core';
import type { IAgentRuntime } from '@elizaos/core';
import type { ResearchRequest, ResearchResult, VerificationResult, VerifiedFinding, DisprovalFact } from '../types/research';
import { extractTopic } from '../utils/research_utils';
import { FactsService } from './factsService';

// Minimal interface for ClaudeCodeService (from eliza-plugin-claude-code)
// Defined inline to avoid hard dependency on unpublished peer package
interface ClaudeCodeService {
  research(prompt: string, options: {
    cwd?: string;
    model?: 'sonnet' | 'opus' | 'haiku';
    allowedTools?: string;
    disallowedTools?: string;
    timeout?: number;
  }): Promise<{
    output: string;
    stderr: string;
    exitCode: number;
  }>;
}

// Auth error detection (mirrors eliza-plugin-claude-code/isAuthError)
function isAuthError(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return lower.includes('oauth') && (lower.includes('expired') || lower.includes('invalid'))
    || lower.includes('authentication required')
    || lower.includes('not authenticated')
    || lower.includes('401')
    || lower.includes('unauthorized');
}

const POLL_INTERVAL = 5000;
const REFRESH_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours
const TIMEOUT = 1080000; // 18 min
const MAX_QUESTION = 5000;
const MAX_QUEUE = 100;
const MIN_QUESTION = 3;
const MAX_AGE = 24 * 60 * 60 * 1000;
const MIN_FINDING_LENGTH = 20;
const LIST_MARKER_PATTERN = /^[\s]*[-*\d.)\]]+\s*/;
const LOW_SIGNAL_QUESTION = /^(hi|hello|hey|helo|ok|okay|yes|yep|sure|redo|again|continue)[\s!?.,-]*$/i;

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

  return `Research the following question. You have 18 MINUTES max - be focused, don't over-explore.

QUESTION: {{QUESTION}}

${contextSection}
# Workspace

- **{{CODEBASE_DIR}}**: Persistent storage for git clones
- **Current dir**: {{CODEBASE_ROOT}} (the bot's codebase)

# Known Repositories

The following repos should be cloned to {{CODEBASE_DIR}}:

${knownRepos}

**IMPORTANT**: If {{CODEBASE_DIR}} is empty or missing repos:
1. Use Bash tool to clone missing repos: \`cd {{CODEBASE_DIR}} && git clone https://github.com/${githubOrg}/<repo>\`
2. After cloning, search the repos to answer the question
3. Don't just report repos are missing - clone them first, then research

# Time constraint

You have 18 minutes. Clone missing repos FIRST, then research.
If you cannot find the answer, keep it short - don't over-explain failure.

# Git history

Repos in {{CODEBASE_DIR}} are kept up-to-date. Use git commands freely:
- \`git log --oneline -20\` for recent commits
- \`git log --since="1 week ago" --oneline\` for time-based history
- \`git diff HEAD~5\` for recent changes
- \`git show <hash>\` for specific commits
- \`git log --all --grep="keyword"\` for searching commit messages

${OUTPUT_FORMAT}`;
}

export class ResearchService extends Service {
  static serviceType = 'research_processor' as const;
  capabilityDescription = 'Process research requests using Claude Code';

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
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

    // Recover stale in_progress requests from previous run (reset to pending for retry)
    await service.recoverStaleRequests();

    service.pollTimer = setInterval(() => {
      service.processQueue().catch((e) => {
        logger.error('[research] queue error:', e?.message || String(e));
      });
    }, POLL_INTERVAL);

    service.processQueue().catch((e) => {
      logger.error('[research] initial queue error:', e?.message || String(e));
    });

    // Periodic repo refresh (git pull all cloned repos)
    service.refreshTimer = setInterval(() => {
      service.refreshRepos().catch((e) => {
        logger.error('[research] refresh error:', e?.message || String(e));
      });
    }, REFRESH_INTERVAL);

    // Initial refresh on startup (delayed 60s to not block boot)
    setTimeout(() => {
      service.refreshRepos().catch((e) => {
        logger.error('[research] initial refresh error:', e?.message || String(e));
      });
    }, 60_000);

    logger.info(`[research] service started, polling every ${POLL_INTERVAL / 1000}s`);
    return service;
  }

  async stop(): Promise<void> {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    logger.info('[research] service stopped');
  }

  private async refreshRepos(): Promise<void> {
    const { readdirSync, statSync, existsSync } = await import('fs');
    if (!existsSync(this.codebaseDir)) return;

    const entries = readdirSync(this.codebaseDir);
    let pulled = 0;

    for (const entry of entries) {
      const dir = `${this.codebaseDir}/${entry}`;
      try {
        if (!statSync(dir).isDirectory()) continue;
        if (!existsSync(`${dir}/.git`)) continue;
      } catch { continue; }

      try {
        // Full reset: clean, fetch, checkout default branch
        const run = async (args: string[]) => {
          const p = Bun.spawn(['git', ...args], {
            cwd: dir, stdout: 'pipe', stderr: 'pipe',
          });
          return p.exited;
        };

        await run(['clean', '-fdx']);
        await run(['checkout', '.']);
        const fetchCode = await run(['fetch', '--prune', '-q']);
        if (fetchCode !== 0) {
          logger.debug(`[research] fetch failed for ${entry}`);
          continue;
        }

        // Detect default branch (origin/HEAD or main/master)
        const branchProc = Bun.spawn(
          ['git', 'symbolic-ref', 'refs/remotes/origin/HEAD'],
          { cwd: dir, stdout: 'pipe', stderr: 'pipe' }
        );
        let branch = (await new Response(branchProc.stdout).text()).trim()
          .replace('refs/remotes/origin/', '');
        if (!branch) branch = 'main';

        await run(['checkout', branch]);
        await run(['reset', '--hard', `origin/${branch}`]);
        pulled++;
      } catch (e) {
        logger.debug(`[research] refresh ${entry}: ${(e as Error)?.message}`);
      }
    }

    if (pulled > 0) {
      logger.info(`[research] refreshed ${pulled} repos`);
    }
  }

  async processQueue(): Promise<void> {
    if (this.processing) return;

    this.processing = true;

    try {
      let queue = await this.getQueue();

      const cleaned = this.cleanup(queue);
      // Always save after cleanup - status changes need persisting even if length unchanged
      await this.saveQueue(cleaned);
      if (cleaned.length !== queue.length) {
        logger.debug(`cleaned ${queue.length - cleaned.length} old requests`);
      }
      queue = cleaned;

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
      const time = new Date(r.requestedAt).getTime();
      if (isNaN(time)) return false;

      // Stale in_progress: stuck longer than timeout + buffer
      if (r.status === 'in_progress' && now - time > TIMEOUT + 60_000) {
        logger.warn(`[research] stale in_progress request ${r.id}, marking failed`);
        r.status = 'failed';
        r.error = 'StaleTimeout: exceeded max processing time';
        return true;
      }

      if (r.status === 'pending' || r.status === 'in_progress') {
        return true;
      }

      return now - time < MAX_AGE;
    });
  }

  /**
   * Recover in_progress requests left over from a previous run (e.g., after crash/restart).
   *
   * Strategy:
   * - retryCount=0: Reset to pending for one retry attempt
   * - retryCount>=1: Mark failed and notify user
   */
  private async recoverStaleRequests(): Promise<void> {
    const queue = await this.getQueue();
    const staleRequests = queue.filter((r) => r.status === 'in_progress');

    if (staleRequests.length === 0) {
      return;
    }

    let recoveredCount = 0;
    let failedCount = 0;

    for (const req of staleRequests) {
      const retryCount = req.retryCount ?? 0;
      const questionPreview = this.truncateQuestion(req.question, 50);

      if (retryCount >= 1) {
        // Already retried - mark as permanently failed
        this.markRequestFailed(req, 'ResearchFailed: exceeded retry limit');
        failedCount++;
        logger.warn(`[research] exceeded retries: ${questionPreview}`);

        if (req.roomId) {
          this.notifyResearchAbandoned(req).catch((e) => {
            logger.error(`[research] notify failed: ${e?.message || String(e)}`);
          });
        }
      } else {
        // First interruption - queue for retry
        this.resetRequestForRetry(req);
        recoveredCount++;
        logger.info(`[research] queued for retry: ${questionPreview}`);
      }
    }

    await this.saveQueue(queue);

    if (recoveredCount > 0) {
      logger.info(`[research] recovered ${recoveredCount} request(s) for retry`);
    }
    if (failedCount > 0) {
      logger.info(`[research] abandoned ${failedCount} request(s) after max retries`);
    }
  }

  /**
   * Mark a request as failed with the given error message.
   */
  private markRequestFailed(req: ResearchRequest, error: string): void {
    req.status = 'failed';
    req.error = error;
  }

  /**
   * Reset a stale request for retry by clearing error and incrementing retry count.
   */
  private resetRequestForRetry(req: ResearchRequest): void {
    req.status = 'pending';
    req.retryCount = (req.retryCount ?? 0) + 1;
    req.error = undefined;
  }

  /**
   * Truncate question text for logging, preserving word boundaries when possible.
   */
  private truncateQuestion(question: string, maxLen: number): string {
    if (question.length <= maxLen) {
      return question;
    }
    const truncated = question.slice(0, maxLen);
    const lastSpace = truncated.lastIndexOf(' ');
    const cutPoint = lastSpace > maxLen * 0.6 ? lastSpace : maxLen;
    return question.slice(0, cutPoint) + '...';
  }

  /**
   * Notify user that research was abandoned after retry failure.
   * Tone: direct, helpful, not overly apologetic.
   */
  private async notifyResearchAbandoned(req: ResearchRequest): Promise<void> {
    if (!req.roomId) {
      return;
    }

    const questionPreview = this.truncateQuestion(req.question, 60);
    const message =
      `Research couldn't complete: "${questionPreview}"\n\n` +
      `This ran into issues twice. A few things that might help:\n` +
      `- Try a more specific question\n` +
      `- Break it into smaller parts\n` +
      `- Check if the repo/file exists`;

    await this.sendDirectMessage(req.roomId, message);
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

    // Try to use ClaudeCodeService for unified auth handling
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const claudeService = this.runtime.getService('claude_code') as any as ClaudeCodeService | undefined;

    if (claudeService?.research) {
      logger.debug('[research] using ClaudeCodeService');
      const result = await claudeService.research(promptWithDirs, {
        cwd: this.codebaseRoot,
        model: 'opus', // Use Opus for initial research
        allowedTools: ALLOWED_TOOLS,
        disallowedTools: DISALLOWED_TOOLS,
        timeout: TIMEOUT,
      });

      if (result.exitCode !== 0) {
        // Check for auth errors
        if (isAuthError(result.stderr) || isAuthError(result.output)) {
          throw new Error('AuthError: OAuth token expired. Run: claude login');
        }
        logger.error(`[research] claude exited with code ${result.exitCode}`);
        logger.error(`[research] stderr: ${result.stderr.substring(0, 500)}`);
        throw new Error(`ClaudeExit ${result.exitCode}: ${result.stderr.trim() || 'unknown'}`);
      }

      if (!result.output || result.output.trim().length === 0) {
        logger.error('[research] claude returned empty output');
        if (result.stderr) {
          logger.error(`[research] stderr: ${result.stderr.substring(0, 500)}`);
        }
        throw new Error('EmptyOutput: claude returned nothing');
      }

      logger.debug(`[research] claude output: ${result.output.length} chars`);
      const parsed = this.parseOutput(result.output);
      logger.debug(`[research] parsed ${parsed.sources.length} sources`);
      return parsed;
    }

    // Fallback to direct invocation (backward compat)
    logger.debug('[research] ClaudeCodeService not available, using direct invocation');
    return this.researchDirect(promptWithDirs);
  }

  /**
   * Direct CLI invocation (fallback when ClaudeCodeService not available)
   */
  private async researchDirect(prompt: string): Promise<ResearchResult> {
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

      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      if (exitCode !== 0) {
        // Check for auth errors
        if (isAuthError(stderr) || isAuthError(output)) {
          throw new Error('AuthError: OAuth token expired. Run: claude login');
        }
        logger.error(`[research] claude exited with code ${exitCode}`);
        logger.error(`[research] stderr: ${stderr.substring(0, 500)}`);
        throw new Error(`ClaudeExit ${exitCode}: ${stderr.trim() || 'unknown'}`);
      }

      if (!output || output.trim().length === 0) {
        logger.error('[research] claude returned empty output');
        if (stderr) {
          logger.error(`[research] stderr: ${stderr.substring(0, 500)}`);
        }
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

  /**
   * Verify findings against the actual codebase using an independent LLM.
   * Processes findings in batches to balance accuracy and performance.
   */
  private async verifyFindings(
    findings: string[],
    sources: string[],
    topic: string
  ): Promise<VerificationResult> {
    const startTime = Date.now();

    // Check if verification is enabled in settings
    const researchSettings = this.runtime.character?.settings?.research as any;
    const enableVerification = researchSettings?.enableFactVerification ?? true;

    if (!enableVerification) {
      logger.debug('[research] fact verification disabled, accepting all findings');
      return {
        verified: findings,
        rejected: [],
        verificationTime: 0,
        metadata: {
          verified_at: new Date().toISOString(),
          model: 'sonnet',
          status: 'verified',
          confidence: 'high',
          verified_count: findings.length,
          rejected_count: 0,
          notes: 'Verification disabled, all findings accepted',
        },
      };
    }

    const batchSize = researchSettings?.verificationBatchSize ?? 10;
    const allVerified: string[] = [];
    const allRejected: VerifiedFinding[] = [];

    // Process findings in batches
    for (let i = 0; i < findings.length; i += batchSize) {
      const batch = findings.slice(i, i + batchSize);
      const batchNum = Math.floor(i / batchSize) + 1;
      const totalBatches = Math.ceil(findings.length / batchSize);

      logger.debug(`[research] verifying batch ${batchNum}/${totalBatches} (${batch.length} findings)`);

      try {
        // Use ClaudeCodeService with Sonnet model for verification
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const claudeService = this.runtime.getService('claude_code') as any;

        if (!claudeService?.research) {
          logger.warn('[research] ClaudeCodeService not available, skipping verification');
          allVerified.push(...batch);
          continue;
        }

        // PHASE 1: Gather disproval facts
        const disprovalPrompt = this.buildDisprovalPrompt(batch, sources, topic);

        const disprovalResult = await claudeService.research(disprovalPrompt, {
          cwd: this.codebaseRoot,
          model: 'sonnet',
          allowedTools: ALLOWED_TOOLS,
          disallowedTools: DISALLOWED_TOOLS,
          timeout: 120000, // 2 minutes per batch
        });

        if (disprovalResult.exitCode !== 0) {
          logger.warn('[research] disproval phase failed, accepting batch by default');
          allVerified.push(...batch);
          continue;
        }

        // Parse disproval facts
        const disprovalFacts = this.parseDisprovalFacts(disprovalResult.output, batch);
        logger.debug(`[research] batch ${batchNum}: gathered disproval facts for ${disprovalFacts.length} findings`);

        // PHASE 2: Assess disproval facts
        const assessmentPrompt = this.buildAssessmentPrompt(disprovalFacts, topic);

        const assessmentResult = await this.runtime.useModel(ModelType.TEXT_SMALL, {
          prompt: assessmentPrompt,
        });

        if (!assessmentResult) {
          logger.warn('[research] assessment phase failed, accepting batch by default');
          allVerified.push(...batch);
          continue;
        }

        // Parse final VERIFIED/REJECTED verdicts
        const parsed = this.parseVerificationOutput(assessmentResult, batch);
        allVerified.push(...parsed.verified);
        allRejected.push(...parsed.rejected);

        logger.debug(`[research] batch ${batchNum}: ${parsed.verified.length} verified, ${parsed.rejected.length} rejected`);
      } catch (error) {
        const msg = (error as Error)?.message || String(error);
        logger.warn(`[research] verification error: ${msg}, accepting batch by default`);
        allVerified.push(...batch);
      }
    }

    const verificationTime = Date.now() - startTime;
    logger.info(`[research] verification complete: ${allVerified.length}/${findings.length} verified (${verificationTime}ms)`);

    // Build verification metadata
    const confidence: 'high' | 'medium' | 'low' =
      allVerified.length / findings.length >= 0.8 ? 'high' :
      allVerified.length / findings.length >= 0.5 ? 'medium' : 'low';

    const status: 'verified' | 'unverified' | 'needs_improvement' =
      allVerified.length === 0 ? 'unverified' :
      allVerified.length / findings.length < 0.5 ? 'needs_improvement' : 'verified';

    const notes = allRejected.length > 0
      ? `Two-phase verification (disproval + assessment): ${allVerified.length}/${findings.length} findings verified.\nRejected ${allRejected.length} claims based on disproval evidence.`
      : `Two-phase verification (disproval + assessment): ${allVerified.length}/${findings.length} findings verified.`;

    return {
      verified: allVerified,
      rejected: allRejected,
      verificationTime,
      metadata: {
        verified_at: new Date().toISOString(),
        model: 'sonnet',
        status,
        confidence,
        verified_count: allVerified.length,
        rejected_count: allRejected.length,
        notes: notes.split('\n').slice(0, 3).join('\n'), // Max 3 lines
      },
    };
  }

  /**
   * Build prompt for Phase 1: Gathering disproval facts
   */
  private buildDisprovalPrompt(findings: string[], sources: string[], topic: string): string {
    const findingsList = findings.map((f, i) => `${i + 1}. ${f}`).join('\n\n');
    const sourcesList = sources.length > 0 ? sources.map(s => `- ${s}`).join('\n') : 'No specific sources provided';

    return `You are critically evaluating research findings to DISPROVE them.

TOPIC: ${topic}

FINDINGS TO DISPROVE:
${findingsList}

SOURCES FROM RESEARCH:
${sourcesList}

YOUR TASK:
For each finding, actively try to DISPROVE it by checking:
1. The actual codebase (read files, check implementations)
2. Internet sources (search for contradicting information)
3. General knowledge and logic

For each finding, gather ALL disproval facts:
- Contradicting code: file:line references that contradict the claim
- Wrong references: file:line references that don't exist or are incorrect
- Factual errors: specific claims that are wrong (with correct values)
- Irrelevance: why this doesn't answer the original question
- Missing evidence: what evidence you'd expect to find but didn't

Be thorough. If you find NO disproval facts, explicitly state "No disproval facts found."

OUTPUT FORMAT (for each finding):
FINDING <number>: [restate the finding]
DISPROVAL FACTS:
- [fact 1 with evidence/file:line]
- [fact 2 with evidence/file:line]
- [or "No disproval facts found" if none]

Output disproval analysis for ALL findings, then stop.`;
  }

  /**
   * Build prompt for Phase 2: Assessing disproval facts
   */
  private buildAssessmentPrompt(disprovalFacts: DisprovalFact[], topic: string): string {
    const factsBlock = disprovalFacts.map(df => {
      const factsText = df.facts.length > 0
        ? df.facts.map(f => `  - ${f}`).join('\n')
        : '  - No disproval facts found';
      return `${df.findingNumber}. ${df.findingText}\n\nDISPROVAL EVIDENCE:\n${factsText}`;
    }).join('\n\n');

    return `You are assessing whether research findings should be VERIFIED or REJECTED based on disproval evidence.

TOPIC: ${topic}

FINDINGS WITH DISPROVAL EVIDENCE:
${factsBlock}

YOUR TASK:
For each finding, review the disproval evidence and decide:
- If disproval evidence is STRONG and VALID → REJECT the finding
- If disproval evidence is WEAK or NO evidence found → VERIFY the finding

Assessment criteria:
- Strong evidence: Contradicting code with file:line, wrong references, clear factual errors
- Weak evidence: Vague claims without specifics, speculation, irrelevance without proof
- No evidence: Verifier found nothing to disprove it

Be skeptical but fair. If the disproval evidence is solid, reject. If not, verify.

OUTPUT FORMAT:
For each finding, output ONE line:
- VERIFIED <number>: <brief reason why disproval evidence was insufficient>
- REJECTED <number>: <concrete reason based on disproval evidence>

Output ONLY the verification list, no other text.`;
  }

  /**
   * Parse disproval facts output from Phase 1
   */
  private parseDisprovalFacts(output: string, originalFindings: string[]): DisprovalFact[] {
    const results: DisprovalFact[] = [];
    const lines = output.split('\n');

    let currentFinding: DisprovalFact | null = null;
    let inFactsSection = false;

    for (const line of lines) {
      const trimmed = line.trim();

      // Match FINDING <number>: <text>
      const findingMatch = trimmed.match(/^FINDING\s+(\d+):\s*(.*)$/i);
      if (findingMatch) {
        if (currentFinding) {
          results.push(currentFinding);
        }
        const num = parseInt(findingMatch[1]);
        const text = findingMatch[2] || originalFindings[num - 1] || '';
        currentFinding = {
          findingNumber: num,
          findingText: text,
          facts: [],
        };
        inFactsSection = false;
        continue;
      }

      // Match DISPROVAL FACTS:
      if (trimmed.match(/^DISPROVAL\s+FACTS:/i)) {
        inFactsSection = true;
        continue;
      }

      // Collect facts (lines starting with - or bullet)
      if (inFactsSection && currentFinding && trimmed) {
        const factMatch = trimmed.match(/^[-•*]\s*(.+)$/);
        if (factMatch) {
          const fact = factMatch[1].trim();
          if (fact && fact !== 'No disproval facts found') {
            currentFinding.facts.push(fact);
          }
        }
      }
    }

    // Push last finding
    if (currentFinding) {
      results.push(currentFinding);
    }

    // Ensure all findings are represented (even if parsing failed)
    const processed = new Set(results.map(r => r.findingNumber));
    for (let i = 0; i < originalFindings.length; i++) {
      const num = i + 1;
      if (!processed.has(num)) {
        results.push({
          findingNumber: num,
          findingText: originalFindings[i],
          facts: [], // No facts found = accept by default
        });
      }
    }

    // Sort by finding number
    results.sort((a, b) => a.findingNumber - b.findingNumber);

    return results;
  }

  /**
   * Parse verification output into verified/rejected lists
   */
  private parseVerificationOutput(output: string, originalFindings: string[]): {
    verified: string[];
    rejected: VerifiedFinding[];
  } {
    const verified: string[] = [];
    const rejected: VerifiedFinding[] = [];

    const lines = output.split('\n').map(l => l.trim()).filter(l => l.length > 0);

    for (const line of lines) {
      const verifiedMatch = line.match(/^VERIFIED\s+(\d+):\s*(.*)$/i);
      const rejectedMatch = line.match(/^REJECTED\s+(\d+):\s*(.*)$/i);

      if (verifiedMatch) {
        const idx = parseInt(verifiedMatch[1]) - 1;
        if (idx >= 0 && idx < originalFindings.length) {
          verified.push(originalFindings[idx]);
        }
      } else if (rejectedMatch) {
        const idx = parseInt(rejectedMatch[1]) - 1;
        const reason = rejectedMatch[2] || 'Could not verify against codebase';
        if (idx >= 0 && idx < originalFindings.length) {
          rejected.push({
            text: originalFindings[idx],
            verified: false,
            confidence: 'low',
            reason,
          });
        }
      }
    }

    // If parsing failed completely, accept all by default (fail-open)
    if (verified.length === 0 && rejected.length === 0) {
      logger.warn('[research] verification parsing failed, accepting all findings');
      return { verified: [...originalFindings], rejected: [] };
    }

    // Any findings not explicitly verified or rejected get accepted by default
    const processed = new Set([...verified, ...rejected.map(r => r.text)]);
    for (const finding of originalFindings) {
      if (!processed.has(finding)) {
        verified.push(finding);
      }
    }

    return { verified, rejected };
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

    // NEW: Verify findings before saving
    const verificationResult = await this.verifyFindings(
      findings,
      req.result?.sources || [],
      req.topic
    );

    logger.info(`[research] verified ${verificationResult.verified.length}/${findings.length} findings`);

    if (verificationResult.rejected.length > 0) {
      logger.warn(`[research] rejected ${verificationResult.rejected.length} unverified claims`);
    }

    // Check re-research threshold
    const rejectionRate = verificationResult.rejected.length / findings.length;
    const reresearchThreshold = (this.runtime.character?.settings?.research as any)?.reresearchOnHighRejection ?? 0.5;

    if (rejectionRate > reresearchThreshold && findings.length > 5) {
      logger.warn(`[research] high rejection rate (${(rejectionRate * 100).toFixed(0)}%), consider re-research`);
      // TODO: Queue automatic re-research with updated prompt
    }

    // Save verified facts with verification metadata
    const savedPath = await factsService.saveFact(req.topic, verificationResult.verified, verificationResult.metadata);
    if (savedPath) {
      logger.debug(`[research] saved ${verificationResult.verified.length} verified findings for "${req.topic}"`);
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
        tableName: 'messages',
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
    context?: {
      roomId?: string;
      entityId?: string;
      worldId?: string;
      originalMessageId?: string;
    }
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
      topic: extractTopic(trimmed),
      question: trimmed,
      requestedAt: new Date().toISOString(),
      status: 'pending',
      trigger,
      similarity,
      roomId: context?.roomId,
      entityId: context?.entityId,
      worldId: context?.worldId,
      originalMessageId: context?.originalMessageId,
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

  private startProgressUpdates(req: ResearchRequest): ReturnType<typeof setTimeout>[] | null {
    if (!req.roomId) {
      return null;
    }

    const timers: ReturnType<typeof setTimeout>[] = [];
    const intervals = [
      { ms: 420000, min: 7, expectedTotal: 10 },  // Delay 10min notice by 5min (show at 7min)
      { ms: 900000, min: 15, expectedTotal: 25 }, // Delay 25min notice by 10min (show at 15min)
    ];

    for (const { ms, min, expectedTotal } of intervals) {
      timers.push(
        setTimeout(() => {
          this.sendProgressUpdate(req.roomId!, min, expectedTotal, req.question).catch((e) =>
            logger.debug('[research] progress update failed:', e?.message || String(e))
          );
        }, ms)
      );
    }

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
    minElapsed: number,
    expectedTotalMin: number,
    question?: string
  ): Promise<void> {
    const topic = question?.slice(0, 120) || 'the question';
    try {
      const result = await this.runtime.generateText(
        `You're MARINADE ATLAS, an enthusiastic code research bot.

CONTEXT:
- Researching: "${topic}"
- Time elapsed: ${minElapsed} minutes
- Expected total: ~${expectedTotalMin} minutes

Write a brief progress update (1-2 lines, max 150 chars). Include:
- What you're digging into (be specific to the topic)
- Set expectations on timing (~${expectedTotalMin} min total)
- Your personality: high energy, dev humor, one emoji

${minElapsed >= 5 ? 'This is taking longer than usual - acknowledge that but stay positive.' : ''}

Output ONLY the message, no quotes or prefixes.`,
        { modelType: 'TEXT_SMALL' }
      );
      let msg = result?.text?.trim()
        ?.replace(/^\s*<response>\s*/i, '')
        ?.replace(/\s*<\/response>\s*$/i, '')
        ?.trim();
      if (!msg || msg.length < 5) {
        msg = `🔍 Still digging into ${topic.slice(0, 50)}... (~${expectedTotalMin} min)`;
      }
      await this.sendDirectMessage(roomId, msg);
    } catch {
      await this.sendDirectMessage(roomId, `🔍 Still researching (~${expectedTotalMin} min total)...`);
    }
  }

  private async sendFailureNotification(req: ResearchRequest, errorMsg: string): Promise<void> {
    if (!req.roomId) {
      return;
    }

    const preview = req.question.length > 80 ? req.question.substring(0, 80) + '...' : req.question;

    // Get admin tags from character settings
    const settings = this.runtime.character?.settings as Record<string, unknown>;
    const masterUsers = (settings?.masterUsers as string[]) || [];
    const adminTags = masterUsers.map(u => `@${u}`).join(' ');

    let reason: string;
    let isAuthIssue = false;

    if (errorMsg.includes('AuthError') || isAuthError(errorMsg)) {
      reason = 'auth expired';
      isAuthIssue = true;
    } else if (errorMsg.includes('Timeout') || errorMsg.includes('timeout')) {
      reason = 'hit 18min timeout';
    } else if (errorMsg.includes('EmptyOutput') || errorMsg.includes('empty')) {
      reason = 'came back empty';
    } else if (errorMsg.includes('ClaudeExit') || errorMsg.includes('exit code')) {
      reason = 'process crashed';
    } else {
      reason = 'failed';
    }

    let message: string;
    if (isAuthIssue) {
      // Auth errors always notify admins
      message = adminTags
        ? `❌ Research ${reason} — need to run \`claude login\`\n\n${adminTags} ^`
        : `❌ Research ${reason} — need to run \`claude login\``;
    } else {
      message = adminTags
        ? `❌ Research ${reason} on "${preview}"\n\n${adminTags} ^`
        : `❌ Research ${reason} on "${preview}" — try rephrasing?`;
    }

    await this.sendDirectMessage(req.roomId, message);
  }

  /**
   * Check if the user's latest question in the room still matches
   * the research question. Returns true if follow-up is still relevant.
   */
  private async isFollowUpRelevant(req: ResearchRequest): Promise<boolean> {
    if (!req.roomId) return true;

    try {
      const memories = await this.runtime.getMemories({
        roomId: req.roomId as `${string}-${string}-${string}-${string}-${string}`,
        tableName: 'messages',
        count: 3,
        unique: false,
      });

      // Find latest user message (not from this agent)
      const latestUser = memories
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0))
        .find((m) => m.agentId !== this.runtime.agentId);

      if (!latestUser?.content?.text) return true;

      // If the latest user message IS the one that triggered
      // research, the user hasn't moved on yet
      if (
        req.originalMessageId &&
        latestUser.id === req.originalMessageId
      ) {
        return true;
      }

      const latestText = latestUser.content.text.trim().toLowerCase();
      const reqText = req.question.trim().toLowerCase();

      // Exact or near match — still relevant
      if (latestText === reqText) return true;
      if (reqText.includes(latestText) || latestText.includes(reqText)) {
        return true;
      }

      // Short confirmations ("yes", "thanks") don't invalidate
      const shortConfirm =
        /^(yes|yeah|ok|thanks|thank you|cool|great|nice|sure|got it)[\s!.]*$/i;
      if (shortConfirm.test(latestText)) return true;

      // Check keyword overlap (at least 30% shared words)
      // Min length 2 keeps "API", "SQL", "CLI" etc.
      const reqWords = new Set(
        reqText.split(/\s+/).filter((w) => w.length > 2)
      );
      const latestWords = new Set(
        latestText.split(/\s+/).filter((w) => w.length > 2)
      );
      if (reqWords.size === 0) return true;

      let overlap = 0;
      for (const w of reqWords) {
        if (latestWords.has(w)) overlap++;
      }
      const overlapRatio = overlap / reqWords.size;
      if (overlapRatio >= 0.3) return true;

      // Mismatch — user moved on
      logger.info(
        `[research] follow-up stale: question="${req.question.slice(0, 50)}" ` +
        `latest="${latestText.slice(0, 50)}" overlap=${(overlapRatio * 100).toFixed(0)}%`
      );
      return false;
    } catch (error) {
      const msg = (error as Error)?.message || String(error);
      logger.warn(`[research] relevance check failed: ${msg}`);
      return true; // fail-open
    }
  }

  private async generateAndSendResponse(req: ResearchRequest): Promise<void> {
    if (!req.roomId || !req.result) {
      logger.debug('[research] skipping response generation - no room or result');
      return;
    }

    // Check if the user still cares about this question
    const relevant = await this.isFollowUpRelevant(req);
    if (!relevant) {
      logger.info(
        `[research] dropping stale follow-up: "${req.question.slice(0, 60)}"`
      );
      return;
    }

    // If the queued "question" was effectively a side-ping, don't emit a detached
    // research answer. Ask whether to resume the prior technical thread instead.
    if (LOW_SIGNAL_QUESTION.test(req.question.trim())) {
      await this.sendDirectMessage(
        req.roomId,
        "I can resume the earlier technical thread now. Want me to continue from where we left off?"
      );
      logger.info(`[research] low-signal question follow-up converted to confirm-resume: "${req.question}"`);
      return;
    }

    // Block generic auto-triggered GENERAL topic follow-ups.
    // Both auto_knowledge_gap and low_similarity are auto
    // triggers that produce vague "general" research.
    const autoTriggers = [
      'auto_knowledge_gap',
      'low_similarity',
    ];
    if (
      req.topic === 'general' &&
      autoTriggers.includes(req.trigger)
    ) {
      logger.info(
        '[research] dropping auto GENERAL follow-up: ' +
        `"${req.question.slice(0, 60)}"`
      );
      return;
    }

    const { comprehensive, answer, sources } = req.result;

    // Use the parsed answer if available, otherwise use comprehensive findings
    const findings = answer !== 'research complete, see findings' ? answer : comprehensive;

    // Determine if this is a follow-up or initial research response
    const isFollowUp = !!req.conversationContext && req.conversationContext.trim().length > 0;

    // Build prompt to generate a natural response in bot's personality
    const prompt = isFollowUp
      ? `You are ${this.runtime.character.name}, an enthusiastic code evangelist.

# Previous Conversation
${req.conversationContext}

You previously told the user you would research their question: "${req.question}"

After conducting deep research, you found these results:

${findings}

${sources.length > 0 ? `\nSources explored:\n${sources.join('\n')}` : ''}

Now provide a follow-up message that:
1. Acknowledges this is the research result you promised (use transitions like "Found it!", "Here's what I discovered:", "After digging through the code...")
2. Delivers the findings clearly with specific file:line references
3. Explains what you found in the actual code
4. Maintains your energetic, thorough personality
5. NEVER restart with a fresh self-introduction ("Hi I'm ..."). This is a continuation.

This is a FOLLOW-UP message continuing the conversation above. Make it feel connected, not like a fresh response.`
      : `You are ${this.runtime.character.name}, an enthusiastic code evangelist.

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

      let text = result?.text?.trim();
      if (text) {
        // Strip <response> XML wrapper if present
        text = text
          .replace(/^\s*<response>\s*/i, '')
          .replace(/\s*<\/response>\s*$/i, '')
          .trim();
      }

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
