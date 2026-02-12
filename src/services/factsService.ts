import { Service, ModelType, logger } from '@elizaos/core';
import type { IAgentRuntime } from '@elizaos/core';
import { readdir, readFile, writeFile, mkdir } from 'fs/promises';
import { join, extname } from 'path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { FactVerification } from '../types/research';

/** Minimum text length to be considered a valid fact */
const MIN_FACT_LENGTH = 10;
/** Maximum text length for a single fact */
const MAX_FACT_LENGTH = 2000;
/** Batch size for embedding generation to avoid overwhelming the model */
const EMBEDDING_BATCH_SIZE = 10;
/** Minimum word length for keyword search */
const MIN_KEYWORD_LENGTH = 2;

export interface Fact {
  path: string;
  text: string;
  date?: string;
  topic?: string;
  source?: string;
  embedding?: number[];
  similarity?: number;
  verification?: FactVerification;
}

interface FactMeta {
  date?: string;
  topic?: string;
  source?: string;
  verification?: FactVerification;
}

export class FactsService extends Service {
  static serviceType = 'facts';
  capabilityDescription = 'File-based facts storage with semantic search';

  private facts: Fact[] = [];
  private factsDir: string;
  private embeddingInProgress = false;
  private lastEmbeddingError: string | null = null;
  private lastEmbeddingErrorAt = 0;

  constructor(runtime: IAgentRuntime) {
    super(runtime);
    this.factsDir = join(process.cwd(), 'facts');
  }

  static async start(runtime: IAgentRuntime): Promise<FactsService> {
    const service = new FactsService(runtime);
    await service.loadAllFacts();
    return service;
  }

  async stop(): Promise<void> {
    logger.info(`[facts] stopped with ${this.facts.length} facts cached`);
  }

  // === Loading ===

  async loadAllFacts(): Promise<void> {
    this.facts = [];
    await this.loadDirectory(this.factsDir);
    logger.info(`[facts] loaded ${this.facts.length} facts from files`);
  }

  private async loadDirectory(dir: string): Promise<void> {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          await this.loadDirectory(fullPath);
        } else if (['.yml', '.yaml'].includes(extname(entry.name).toLowerCase())) {
          await this.loadFile(fullPath);
        }
      }
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        logger.warn(`[facts] failed to read directory ${dir}: ${err.message}`);
      }
    }
  }

  async loadFile(filePath: string): Promise<number> {
    try {
      const content = await readFile(filePath, 'utf-8');
      if (!content.trim()) {
        logger.debug(`[facts] skipping empty file: ${filePath}`);
        return 0;
      }

      let data: unknown;
      try {
        data = parseYaml(content);
      } catch (parseError) {
        const msg = parseError instanceof Error ? parseError.message : String(parseError);
        logger.warn(`[facts] malformed YAML in ${filePath}: ${msg}`);
        return 0;
      }

      if (data === null || data === undefined) {
        logger.debug(`[facts] no data in file: ${filePath}`);
        return 0;
      }

      const relativePath = filePath.replace(this.factsDir + '/', '').replace(/\.(yml|yaml)$/, '');

      const newFacts = this.extractFacts(data, relativePath);
      this.facts.push(...newFacts);
      return newFacts.length;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logger.warn(`[facts] failed to load ${filePath}: ${msg}`);
      return 0;
    }
  }

  /**
   * Recursively extract facts from YAML data structure.
   * Handles arrays, objects with findings, and nested structures.
   * Captures metadata (date, topic, source) and attaches to facts.
   */
  private extractFacts(data: unknown, path: string, inheritedMeta?: FactMeta): Fact[] {
    const facts: Fact[] = [];

    if (Array.isArray(data)) {
      for (const item of data) {
        if (typeof item === 'string') {
          const fact = this.createFact(path, item, inheritedMeta);
          if (fact) facts.push(fact);
        } else if (typeof item === 'object' && item !== null) {
          const obj = item as Record<string, unknown>;
          if (obj.findings && Array.isArray(obj.findings)) {
            for (const finding of obj.findings) {
              if (typeof finding === 'string') {
                const fact = this.createFact(path, finding, inheritedMeta);
                if (fact) facts.push(fact);
              }
            }
          }
        }
      }
    } else if (typeof data === 'object' && data !== null) {
      const obj = data as Record<string, unknown>;

      // Capture metadata from this level, inheriting from parent if not present
      const meta: FactMeta = {
        date: typeof obj.date === 'string' ? obj.date : inheritedMeta?.date,
        topic: typeof obj.topic === 'string' ? obj.topic : inheritedMeta?.topic,
        source: typeof obj.source === 'string' ? obj.source : inheritedMeta?.source,
        verification: obj.verification && typeof obj.verification === 'object'
          ? obj.verification as FactVerification
          : inheritedMeta?.verification,
      };

      for (const [key, value] of Object.entries(obj)) {
        if (key === 'findings' && Array.isArray(value)) {
          for (const finding of value) {
            if (typeof finding === 'string') {
              const fact = this.createFact(path, finding, meta);
              if (fact) facts.push(fact);
            }
          }
        } else if (key === 'content' && typeof value === 'string') {
          // Handle content field explicitly
          const fact = this.createFact(path, value, meta);
          if (fact) facts.push(fact);
        } else if (
          key === 'topic' ||
          key === 'question' ||
          key === 'researched_at' ||
          key === 'date' ||
          key === 'source' ||
          key === 'verification'
        ) {
          // Skip metadata fields (already captured above)
          continue;
        } else {
          const subPath = path ? `${path}/${key}` : key;
          facts.push(...this.extractFacts(value, subPath, meta));
        }
      }
    } else if (typeof data === 'string') {
      const fact = this.createFact(path, data, inheritedMeta);
      if (fact) facts.push(fact);
    }

    return facts;
  }

  /**
   * Create a fact with validation and text normalization.
   * Returns null if text is too short or invalid.
   */
  private createFact(path: string, text: string, meta?: FactMeta): Fact | null {
    const trimmed = text.trim();
    if (trimmed.length < MIN_FACT_LENGTH) {
      return null;
    }
    // Truncate overly long facts
    const normalized =
      trimmed.length > MAX_FACT_LENGTH ? trimmed.slice(0, MAX_FACT_LENGTH) : trimmed;
    return {
      path,
      text: normalized,
      date: meta?.date,
      topic: meta?.topic,
      source: meta?.source,
      verification: meta?.verification,
    };
  }

  /**
   * Format a fact as XML-wrapped YAML for LLM consumption.
   * XML tags provide clear boundaries, YAML content stays readable.
   */
  toYaml(fact: Fact): string {
    const matchAttr =
      fact.similarity != null ? ` match="${(fact.similarity * 100).toFixed(0)}%"` : '';

    const lines: string[] = [];
    if (fact.topic) lines.push(`topic: ${fact.topic}`);
    if (fact.date) lines.push(`date: ${fact.date}`);
    if (fact.source) lines.push(`source: ${fact.source}`);
    lines.push('content: |');
    lines.push(...fact.text.split('\n').map((l) => '  ' + l));

    return `<fact path="${fact.path}"${matchAttr}>\n${lines.join('\n')}\n</fact>`;
  }

  getEmbeddingHealth(maxAgeMs = 300000): { ok: boolean; error?: string } {
    if (this.lastEmbeddingError && Date.now() - this.lastEmbeddingErrorAt < maxAgeMs) {
      return { ok: false, error: this.lastEmbeddingError };
    }
    return { ok: true };
  }

  // === Search ===

  async search(query: string, limit = 5): Promise<Fact[]> {
    if (this.facts.length === 0) return [];

    const queryEmbedding = await this.getEmbedding(query);
    if (!queryEmbedding) {
      return this.keywordSearch(query, limit);
    }

    await this.ensureEmbeddings();

    const scored = this.facts
      .filter((f) => f.embedding)
      .map((f) => ({
        ...f,
        similarity: this.cosineSimilarity(queryEmbedding, f.embedding!),
      }))
      .sort((a, b) => (b.similarity || 0) - (a.similarity || 0))
      .slice(0, limit);

    return scored;
  }

  private keywordSearch(query: string, limit: number): Fact[] {
    const lower = query.toLowerCase();
    const words = lower.split(/\s+/).filter((w) => w.length > MIN_KEYWORD_LENGTH);

    // No valid keywords to search
    if (words.length === 0) {
      logger.debug('[facts] keyword search: no valid keywords in query');
      return [];
    }

    return this.facts
      .map((f) => {
        const factLower = f.text.toLowerCase();
        const matchCount = words.filter((w) => factLower.includes(w)).length;
        return {
          ...f,
          similarity: matchCount / words.length,
        };
      })
      .filter((f) => f.similarity > 0)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, limit);
  }

  private async getEmbedding(text: string): Promise<number[] | null> {
    try {
      const result = await this.runtime.useModel(ModelType.TEXT_EMBEDDING, { text });
      return Array.isArray(result) ? result : null;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.lastEmbeddingError = msg;
      const now = Date.now();
      if (now - this.lastEmbeddingErrorAt > 60000) {
        logger.warn(`[facts] embedding failed: ${msg}`);
      }
      this.lastEmbeddingErrorAt = now;
      return null;
    }
  }

  private async ensureEmbeddings(): Promise<void> {
    // Skip if already generating (concurrent call protection)
    if (this.embeddingInProgress) {
      logger.debug('[facts] embedding generation already in progress');
      return;
    }

    const needsEmbedding = this.facts.filter((f) => !f.embedding);
    if (needsEmbedding.length === 0) return;

    this.embeddingInProgress = true;

    let generated = 0;
    let failed = 0;

    try {
      // Process in batches to avoid overwhelming the model
      for (let i = 0; i < needsEmbedding.length; i += EMBEDDING_BATCH_SIZE) {
        const batch = needsEmbedding.slice(i, i + EMBEDDING_BATCH_SIZE);
        const batchNum = Math.floor(i / EMBEDDING_BATCH_SIZE) + 1;
        const totalBatches = Math.ceil(needsEmbedding.length / EMBEDDING_BATCH_SIZE);

        logger.info(
          `[facts] generating embeddings (batch ${batchNum}/${totalBatches}: ${batch.length} facts)`
        );

        await Promise.all(
          batch.map(async (fact) => {
            const embedding = await this.getEmbedding(fact.text);
            if (embedding) {
              fact.embedding = embedding;
              generated++;
            } else {
              failed++;
            }
          })
        );

        logger.debug(
          `[facts] batch ${batchNum}/${totalBatches} complete (${generated}/${needsEmbedding.length} total)`
        );
      }

      if (failed > 0) {
        logger.warn(`[facts] embeddings: ${generated} generated, ${failed} failed`);
      } else {
        logger.info(`[facts] embeddings: ${generated} generated`);
      }
    } finally {
      this.embeddingInProgress = false;
    }
  }

  private cosineSimilarity(a: number[], b: number[]): number {
    // Handle mismatched or empty arrays
    if (a.length === 0 || b.length === 0 || a.length !== b.length) {
      return 0;
    }

    let dot = 0;
    let normA = 0;
    let normB = 0;

    for (let i = 0; i < a.length; i++) {
      dot += a[i] * b[i];
      normA += a[i] * a[i];
      normB += b[i] * b[i];
    }

    // Avoid division by zero (zero-magnitude vectors)
    const denominator = Math.sqrt(normA) * Math.sqrt(normB);
    if (denominator === 0) {
      return 0;
    }

    return dot / denominator;
  }

  // === Saving ===

  async saveFact(topic: string, findings: string[], verification?: FactVerification): Promise<string> {
    // Validate and filter findings using createFact
    const validFindings = findings
      .map((text) => (typeof text === 'string' ? text.trim() : ''))
      .filter((text) => text.length >= MIN_FACT_LENGTH);

    if (validFindings.length === 0) {
      logger.warn('[facts] no valid findings to save');
      return '';
    }

    const safeTopic = topic
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 50);

    // Handle empty topic
    if (safeTopic.length === 0) {
      logger.warn('[facts] invalid topic, using "unknown"');
    }
    const finalTopic = safeTopic.length > 0 ? safeTopic : 'unknown';

    const researchDir = join(this.factsDir, 'research');
    await mkdir(researchDir, { recursive: true });

    const filePath = join(researchDir, `${finalTopic}.yml`);

    const data: Record<string, unknown> = {
      topic,
      researched_at: new Date().toISOString(),
    };

    // Add verification metadata if provided
    if (verification) {
      data.verification = {
        verified_at: verification.verified_at,
        model: verification.model,
        status: verification.status,
        confidence: verification.confidence,
        verified_count: verification.verified_count,
        rejected_count: verification.rejected_count,
        notes: verification.notes?.split('\n').slice(0, 3).join('\n'), // Max 3 lines
      };
    }

    data.findings = validFindings;

    await writeFile(filePath, stringifyYaml(data), 'utf-8');

    // Hot-reload into memory with proper validation
    const factPath = `research/${finalTopic}`;
    const newFacts: Fact[] = [];
    for (const text of validFindings) {
      const fact = this.createFact(factPath, text);
      if (fact) {
        // Attach verification metadata to fact
        if (verification) {
          fact.verification = verification;
        }
        newFacts.push(fact);
      }
    }
    this.facts.push(...newFacts);

    logger.info(`[facts] saved ${newFacts.length} facts to ${filePath}`);
    return filePath;
  }


  // === Getters ===

  getFactCount(): number {
    return this.facts.length;
  }

  getFactsByPath(pathPrefix: string): Fact[] {
    return this.facts.filter((f) => f.path.startsWith(pathPrefix));
  }

  getAllFacts(): Fact[] {
    return this.facts;
  }
}
