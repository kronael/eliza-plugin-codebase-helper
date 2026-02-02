import { describe, test, expect, beforeEach } from 'bun:test';
import { FactsService } from './factsService';
import { mkdir, writeFile, rm } from 'fs/promises';
import { join } from 'path';
import type { FactVerification } from '../types/research';

// Mock runtime
const mockRuntime = {
  useModel: async () => null,
} as any;

describe('FactsService - Verification Metadata', () => {
  const testDir = join(process.cwd(), 'test-facts');
  let service: FactsService;

  beforeEach(async () => {
    // Clean up test directory
    await rm(testDir, { recursive: true, force: true });
    await mkdir(testDir, { recursive: true });

    // Create service with test directory
    service = new FactsService(mockRuntime);
    (service as any).factsDir = testDir;
  });

  test('saveFact with verification metadata', async () => {
    const verification: FactVerification = {
      verified_at: '2026-01-19T14:10:23.112Z',
      model: 'sonnet',
      status: 'verified',
      confidence: 'high',
      verified_count: 8,
      rejected_count: 2,
      notes: 'Verified 8/10 findings against codebase.\nRejected 2 claims (no supporting code found).',
    };

    const findings = [
      'Finding 1 text with enough length',
      'Finding 2 text with enough length',
      'Finding 3 text with enough length',
    ];

    const path = await service.saveFact('testing', findings, verification);
    expect(path).toContain('testing.yml');

    // Verify YAML structure
    const { readFile } = await import('fs/promises');
    const content = await readFile(path, 'utf-8');

    expect(content).toContain('topic: testing');
    expect(content).toContain('verification:');
    expect(content).toContain('verified_at: 2026-01-19T14:10:23.112Z');
    expect(content).toContain('model: sonnet');
    expect(content).toContain('status: verified');
    expect(content).toContain('confidence: high');
    expect(content).toContain('verified_count: 8');
    expect(content).toContain('rejected_count: 2');
    expect(content).toContain('notes:');
    expect(content).toContain('findings:');

    // Verify header is reasonable length
    // Expected: topic (1), researched_at (1), verification block (~9 lines), total ~11 lines
    const headerLines = content.split('findings:')[0].trim().split('\n');
    console.log('Header lines:', headerLines.length);
    console.log('Header content:\n', headerLines.join('\n'));
    expect(headerLines.length).toBeLessThanOrEqual(15); // Allow some flexibility
  });

  test('saveFact without verification metadata (backward compatible)', async () => {
    const findings = [
      'Finding 1 text with enough length',
      'Finding 2 text with enough length',
    ];

    const path = await service.saveFact('old-format', findings);
    expect(path).toContain('old-format.yml');

    // Verify YAML structure
    const { readFile } = await import('fs/promises');
    const content = await readFile(path, 'utf-8');

    expect(content).toContain('topic: old-format');
    expect(content).not.toContain('verification:');
    expect(content).toContain('findings:');
  });

  test('loadFile with verification metadata', async () => {
    // Create a fact file with verification metadata
    const yamlContent = `topic: test-verify
researched_at: 2026-01-19T14:08:47.536Z
verification:
  verified_at: 2026-01-19T14:10:23.112Z
  model: sonnet
  status: verified
  confidence: high
  verified_count: 3
  rejected_count: 1
  notes: |
    All claims verified.
findings:
  - Finding 1 with verification metadata
  - Finding 2 with verification metadata
  - Finding 3 with verification metadata
`;

    const testFile = join(testDir, 'test-verify.yml');
    await writeFile(testFile, yamlContent, 'utf-8');

    const count = await service.loadFile(testFile);
    expect(count).toBe(3);

    // Verify facts were loaded with verification metadata
    const facts = service.getAllFacts();
    expect(facts.length).toBe(3);

    const fact = facts[0];
    expect(fact.verification).toBeDefined();
    expect(fact.verification?.status).toBe('verified');
    expect(fact.verification?.confidence).toBe('high');
    expect(fact.verification?.verified_count).toBe(3);
    expect(fact.verification?.rejected_count).toBe(1);
  });

  test('loadFile without verification metadata (backward compatible)', async () => {
    // Create a fact file without verification metadata
    const yamlContent = `topic: old-fact
researched_at: 2026-01-19T14:08:47.536Z
findings:
  - Old finding without verification
  - Another old finding
`;

    const testFile = join(testDir, 'old-fact.yml');
    await writeFile(testFile, yamlContent, 'utf-8');

    const count = await service.loadFile(testFile);
    expect(count).toBe(2);

    // Verify facts were loaded without verification metadata
    const facts = service.getAllFacts();
    expect(facts.length).toBe(2);

    const fact = facts[0];
    expect(fact.verification).toBeUndefined();
  });

  test('verification notes truncated to max 3 lines', async () => {
    const verification: FactVerification = {
      verified_at: '2026-01-19T14:10:23.112Z',
      model: 'sonnet',
      status: 'verified',
      confidence: 'high',
      verified_count: 5,
      rejected_count: 0,
      notes: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5', // 5 lines
    };

    const findings = ['Finding with long notes'];

    const path = await service.saveFact('long-notes', findings, verification);

    // Verify notes were truncated
    const { readFile } = await import('fs/promises');
    const content = await readFile(path, 'utf-8');

    const noteLines = content.match(/notes: \|\n(.*?)(?=\nfindings:)/s)?.[1]?.trim().split('\n') || [];
    expect(noteLines.length).toBeLessThanOrEqual(3);
  });
});
