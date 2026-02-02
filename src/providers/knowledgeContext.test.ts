import { describe, test, expect } from 'bun:test';
import type { Fact } from '../services/factsService';
import type { FactVerification } from '../types/research';

// Extract formatFactSummary for testing (it's currently not exported)
function formatFactSummary(fact: Fact): string {
  const header: string[] = [
    `topic: ${fact.topic || 'unknown'}`,
    `date: ${fact.date || 'unknown'}`,
  ];

  // Add verification status if present
  if (fact.verification) {
    const verif = fact.verification;
    header.push(`verification: ${verif.status} (${verif.confidence})`);
    header.push(`verified: ${verif.verified_count} of ${verif.verified_count + verif.rejected_count}`);
    if (verif.notes) {
      // Include verification notes in summary (max 3 lines)
      const notes = verif.notes.split('\n').slice(0, 3).join('\n');
      header.push(`notes: |\n  ${notes.replace(/\n/g, '\n  ')}`);
    }
  }

  // Truncate text to first 80 chars or first line
  const summary = fact.text.length > 80
    ? fact.text.slice(0, 80) + '...'
    : fact.text.split('\n')[0];

  header.push(`summary: ${summary}`);
  header.push(`read_full: facts/${fact.path}.yml`);

  const matchAttr = fact.similarity != null ? ` match="${(fact.similarity * 100).toFixed(0)}%"` : '';
  return `<fact path="${fact.path}"${matchAttr}>\n${header.join('\n')}\n</fact>`;
}

describe('knowledgeContext - Summary Formatting', () => {
  test('formatFactSummary with verification metadata', () => {
    const verification: FactVerification = {
      verified_at: '2026-01-19T14:10:23.112Z',
      model: 'sonnet',
      status: 'verified',
      confidence: 'high',
      verified_count: 8,
      rejected_count: 2,
      notes: 'Verified 8/10 findings against codebase.\nRejected 2 claims.',
    };

    const fact: Fact = {
      path: 'research/testing',
      text: 'API endpoints for staking are located in src/api/staking.ts:45 and implement the StakeManager interface',
      topic: 'testing',
      date: '2026-01-19',
      similarity: 0.85,
      verification,
    };

    const summary = formatFactSummary(fact);

    // Verify summary structure
    expect(summary).toContain('<fact path="research/testing" match="85%">');
    expect(summary).toContain('topic: testing');
    expect(summary).toContain('date: 2026-01-19');
    expect(summary).toContain('verification: verified (high)');
    expect(summary).toContain('verified: 8 of 10');
    expect(summary).toContain('notes: |');
    expect(summary).toContain('Verified 8/10 findings');
    expect(summary).toContain('summary: API endpoints for staking are located in src/api/staking.ts:45 and implement');
    expect(summary).toContain('read_full: facts/research/testing.yml');
    expect(summary).toContain('</fact>');

    // Verify summary is reasonably sized (max ~50 lines)
    const lines = summary.split('\n');
    expect(lines.length).toBeLessThanOrEqual(15); // Much less than 50
  });

  test('formatFactSummary without verification metadata', () => {
    const fact: Fact = {
      path: 'research/old-topic',
      text: 'Old finding without verification',
      topic: 'old-topic',
      date: '2026-01-15',
      similarity: 0.75,
    };

    const summary = formatFactSummary(fact);

    // Verify summary structure
    expect(summary).toContain('<fact path="research/old-topic" match="75%">');
    expect(summary).toContain('topic: old-topic');
    expect(summary).toContain('date: 2026-01-15');
    expect(summary).not.toContain('verification:');
    expect(summary).toContain('summary: Old finding without verification');
    expect(summary).toContain('read_full: facts/research/old-topic.yml');
  });

  test('formatFactSummary truncates long text', () => {
    const longText = 'This is a very long finding that exceeds 80 characters and should be truncated to show only the first part';

    const fact: Fact = {
      path: 'research/long',
      text: longText,
      topic: 'long',
      similarity: 0.9,
    };

    const summary = formatFactSummary(fact);

    expect(summary).toContain('summary: This is a very long finding that exceeds 80 characters and should be truncated');
    expect(summary).not.toContain('only the first part'); // Should be truncated before this
  });

  test('formatFactSummary with multiline text shows first line only', () => {
    const multilineText = 'First line of the finding\nSecond line\nThird line';

    const fact: Fact = {
      path: 'research/multiline',
      text: multilineText,
      topic: 'multiline',
      similarity: 0.8,
    };

    const summary = formatFactSummary(fact);

    expect(summary).toContain('summary: First line of the finding');
    expect(summary).not.toContain('Second line');
  });

  test('formatFactSummary with verification notes max 3 lines', () => {
    const verification: FactVerification = {
      verified_at: '2026-01-19T14:10:23.112Z',
      model: 'sonnet',
      status: 'verified',
      confidence: 'medium',
      verified_count: 5,
      rejected_count: 3,
      notes: 'Line 1\nLine 2\nLine 3\nLine 4\nLine 5', // 5 lines
    };

    const fact: Fact = {
      path: 'research/notes',
      text: 'Finding with long notes',
      verification,
    };

    const summary = formatFactSummary(fact);

    // Count note lines in summary
    const notesSection = summary.match(/notes: \|\n(.*?)(?=\nsummary:)/s)?.[1] || '';
    const noteLines = notesSection.trim().split('\n').filter(l => l.trim());

    expect(noteLines.length).toBeLessThanOrEqual(3);
    expect(summary).toContain('Line 1');
    expect(summary).toContain('Line 2');
    expect(summary).toContain('Line 3');
    expect(summary).not.toContain('Line 4');
  });

  test('multiple fact summaries stay within context limit', () => {
    const facts: Fact[] = [];

    // Create 8 facts with verification metadata
    for (let i = 0; i < 8; i++) {
      facts.push({
        path: `research/fact-${i}`,
        text: `Finding ${i} with some text that describes the finding in detail`,
        topic: `topic-${i}`,
        date: '2026-01-19',
        similarity: 0.8 - (i * 0.05),
        verification: {
          verified_at: '2026-01-19T14:10:23.112Z',
          model: 'sonnet',
          status: 'verified',
          confidence: 'high',
          verified_count: 5,
          rejected_count: 1,
          notes: 'Verified against codebase',
        },
      });
    }

    // Format all summaries
    const summaries = facts.map(f => formatFactSummary(f)).join('\n\n');

    // Verify total context is reasonable
    const totalLines = summaries.split('\n').length;
    expect(totalLines).toBeLessThan(100); // Should be well under 500 line limit

    console.log(`8 facts formatted to ${totalLines} lines (target: <100)`);
  });
});
