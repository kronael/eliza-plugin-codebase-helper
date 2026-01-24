import { Service, type IAgentRuntime, logger } from '@elizaos/core';
import { readFileSync, existsSync, readdirSync, statSync, openSync, readSync, closeSync } from 'fs';
import { join, relative } from 'path';
import type { SearchResult, FileInfo, CodebaseConfig } from '../types';

// Re-export types for backwards compatibility
export type { SearchResult, FileInfo, CodebaseConfig } from '../types';

export class CodebaseService extends Service {
  static serviceType = 'codebase' as const;
  capabilityDescription = 'Search and read files from the codebase';
  private codebaseConfig: CodebaseConfig;

  /**
   * Get the codebase configuration
   */
  getConfig(): Readonly<CodebaseConfig> {
    return this.codebaseConfig;
  }

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
    this.codebaseConfig = {
      rootPath: process.cwd(),
      docsPath: join(process.cwd(), 'docs'),
      includePatterns: ['**/*.ts', '**/*.tsx', '**/*.md', '**/*.json'],
      excludePatterns: ['**/node_modules/**', '**/dist/**', '**/.git/**'],
    };
  }

  static async start(runtime: IAgentRuntime): Promise<Service> {
    const service = new CodebaseService(runtime);
    const settings = runtime.character?.settings as Record<string, unknown>;
    if (settings?.codebase) {
      service.codebaseConfig = {
        ...service.codebaseConfig,
        ...(settings.codebase as CodebaseConfig),
      };
    }
    logger.info(`CodebaseService started with root: ${service.codebaseConfig.rootPath}`);
    return service;
  }

  async stop(): Promise<void> {
    logger.info('CodebaseService stopped');
  }

  private shouldInclude(filePath: string): boolean {
    const relativePath = relative(this.codebaseConfig.rootPath, filePath);
    for (const pattern of this.codebaseConfig.excludePatterns || []) {
      const regex = new RegExp(pattern.replace(/\*\*/g, '.*').replace(/\*/g, '[^/]*'));
      if (regex.test(relativePath)) return false;
    }
    return true;
  }

  private walkDir(dir: string, files: string[] = []): string[] {
    if (!existsSync(dir)) return files;
    const entries = readdirSync(dir);
    for (const entry of entries) {
      const fullPath = join(dir, entry);
      if (!this.shouldInclude(fullPath)) continue;
      const stat = statSync(fullPath);
      if (stat.isDirectory()) {
        this.walkDir(fullPath, files);
      } else {
        files.push(fullPath);
      }
    }
    return files;
  }

  /**
   * Check if a file is likely binary by reading first 8KB
   */
  private isBinaryFile(filePath: string): boolean {
    try {
      const fd = openSync(filePath, 'r');
      const chunk = Buffer.alloc(8000);
      const bytesRead = readSync(fd, chunk, 0, 8000, 0);
      closeSync(fd);
      const data = chunk.slice(0, bytesRead);

      // Check for null bytes (common in binary files)
      for (let i = 0; i < data.length; i++) {
        if (data[i] === 0) return true;
      }

      // Check for high ratio of non-printable characters
      let nonPrintable = 0;
      for (let i = 0; i < data.length; i++) {
        const byte = data[i];
        // Not printable ASCII and not common control chars (tab, newline, carriage return)
        if ((byte < 32 || byte > 126) && byte !== 9 && byte !== 10 && byte !== 13) {
          nonPrintable++;
        }
      }

      // If >30% non-printable, likely binary
      return data.length > 0 && nonPrintable / data.length > 0.3;
    } catch {
      return true; // Assume binary if can't read
    }
  }

  async search(
    query: string,
    options?: { maxResults?: number; contextLines?: number }
  ): Promise<SearchResult[]> {
    const maxResults = options?.maxResults || 20;
    const contextLines = options?.contextLines || 2;
    const results: SearchResult[] = [];
    const files = this.walkDir(this.codebaseConfig.rootPath);
    const queryLower = query.toLowerCase();

    for (const file of files) {
      if (results.length >= maxResults) break;

      // Skip binary files
      if (this.isBinaryFile(file)) {
        continue;
      }

      try {
        const content = readFileSync(file, 'utf-8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (results.length >= maxResults) break;
          if (lines[i].toLowerCase().includes(queryLower)) {
            const start = Math.max(0, i - contextLines);
            const end = Math.min(lines.length - 1, i + contextLines);
            results.push({
              file: relative(this.codebaseConfig.rootPath, file),
              line: i + 1,
              content: lines[i].trim(),
              context: lines.slice(start, end + 1),
            });
          }
        }
      } catch {
        // Skip files that can't be read
      }
    }
    return results;
  }

  async searchFiles(pattern: string): Promise<string[]> {
    const files = this.walkDir(this.codebaseConfig.rootPath);
    const patternLower = pattern.toLowerCase();
    return files
      .filter((f) => relative(this.codebaseConfig.rootPath, f).toLowerCase().includes(patternLower))
      .map((f) => relative(this.codebaseConfig.rootPath, f))
      .slice(0, 50);
  }

  async readFile(
    filePath: string,
    options?: { startLine?: number; endLine?: number }
  ): Promise<FileInfo | null> {
    const fullPath = filePath.startsWith('/')
      ? filePath
      : join(this.codebaseConfig.rootPath, filePath);
    if (!existsSync(fullPath)) return null;
    try {
      const content = readFileSync(fullPath, 'utf-8');
      const lines = content.split('\n');
      if (options?.startLine || options?.endLine) {
        const start = (options.startLine || 1) - 1;
        const end = options.endLine || lines.length;
        return {
          path: relative(this.codebaseConfig.rootPath, fullPath),
          content: lines.slice(start, end).join('\n'),
          lines: end - start,
        };
      }
      return {
        path: relative(this.codebaseConfig.rootPath, fullPath),
        content: content.slice(0, 10000), // Limit to 10k chars
        lines: lines.length,
      };
    } catch {
      return null;
    }
  }

  async getStructure(path?: string): Promise<string> {
    const targetPath = path
      ? join(this.codebaseConfig.rootPath, path)
      : this.codebaseConfig.rootPath;
    const structure: string[] = [];
    const maxDepth = 3;

    const walk = (dir: string, depth: number, prefix: string) => {
      if (depth > maxDepth || !existsSync(dir)) return;
      const entries = readdirSync(dir).filter(
        (e) => !e.startsWith('.') && e !== 'node_modules' && e !== 'dist'
      );
      entries.forEach((entry, i) => {
        const fullPath = join(dir, entry);
        const isLast = i === entries.length - 1;
        const connector = isLast ? '└── ' : '├── ';
        const stat = statSync(fullPath);
        structure.push(`${prefix}${connector}${entry}${stat.isDirectory() ? '/' : ''}`);
        if (stat.isDirectory()) {
          walk(fullPath, depth + 1, prefix + (isLast ? '    ' : '│   '));
        }
      });
    };

    walk(targetPath, 0, '');
    return structure.join('\n');
  }

  async searchDocs(query: string): Promise<SearchResult[]> {
    const docsPath = this.codebaseConfig.docsPath || join(this.codebaseConfig.rootPath, 'docs');
    const results: SearchResult[] = [];
    if (!existsSync(docsPath)) return results;

    const files = this.walkDir(docsPath).filter((f) => f.endsWith('.md'));
    const queryLower = query.toLowerCase();

    for (const file of files) {
      if (results.length >= 10) break;
      try {
        const content = readFileSync(file, 'utf-8');
        const lines = content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (results.length >= 10) break;
          if (lines[i].toLowerCase().includes(queryLower)) {
            results.push({
              file: relative(this.codebaseConfig.rootPath, file),
              line: i + 1,
              content: lines[i].trim(),
            });
          }
        }
      } catch {
        // Skip
      }
    }
    return results;
  }
}
