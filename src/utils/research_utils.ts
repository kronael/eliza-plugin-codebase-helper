import type { IAgentRuntime } from '@elizaos/core';
import type { ResearchRequest } from '../types/research';

// Meta/reflexive questions about the bot's own answers.
// These should trigger clarification, not research.
const META_PATTERNS: RegExp[] = [
  /^(did you|have you|are you|were you)\s+(verify|check|confirm|sure|correct|right)/i,
  /^(is (this|that|it)|are these|was that)\s+(correct|right|accurate|true|verified)/i,
  /^(explain|show|prove)\s+(your|the)\s+(reasoning|logic|sources?|evidence)/i,
  /^(how do you know|where did you|what'?s your source)/i,
  /^(can you|could you)\s+(double[- ]check|verify|confirm|validate)/i,
  /^(are you sure|you sure|really)\b/i,
  /^(what makes you say|how can you be (certain|sure))/i,
];

// Vague queries that should not auto-trigger research.
// Pronoun-only objects like "it", "that", "this" without
// prior context resolution have nothing to research.
const VAGUE_PATTERNS: RegExp[] = [
  /^(tell me|what is|how does|explain|what about|describe)\s+(about\s+)?(it|this|that|everything|the system|the architecture|the codebase)[\s?.!]*$/i,
  /^(what can you tell me about|what do you know about)\s+(it|this|that)[\s?.!]*$/i,
];

/**
 * Check if text is a meta/reflexive question about the
 * bot's own answers rather than a research-worthy query.
 */
export function isMetaQuestion(text: string): boolean {
  const trimmed = text.trim();
  return META_PATTERNS.some((p) => p.test(trimmed));
}

/**
 * Check if text is a vague/pronoun-only query that
 * should not auto-trigger research.
 */
export function isVagueQuery(text: string): boolean {
  const trimmed = text.trim();
  return VAGUE_PATTERNS.some((p) => p.test(trimmed));
}

/**
 * Queue a research request for background processing
 */
export async function queueResearch(
  runtime: IAgentRuntime,
  question: string,
  trigger: ResearchRequest['trigger'],
  similarity?: number,
  context?: {
    roomId?: string;
    entityId?: string;
    worldId?: string;
    originalMessageId?: string;
  }
): Promise<ResearchRequest> {
  const existing = (await runtime.getCache<ResearchRequest[]>('research_queue')) || [];

  const request: ResearchRequest = {
    id: crypto.randomUUID(),
    topic: extractTopic(question),
    question,
    requestedAt: new Date().toISOString(),
    status: 'pending',
    trigger,
    similarity,
    roomId: context?.roomId,
    entityId: context?.entityId,
    worldId: context?.worldId,
    originalMessageId: context?.originalMessageId,
  };

  await runtime.setCache('research_queue', [...existing, request]);
  return request;
}

/**
 * Extract a topic from the question for categorization
 */
export function extractTopic(question: string): string {
  const text = question.toLowerCase();

  // Simple keyword-based topic extraction
  if (text.includes('plugin')) return 'plugins';
  if (text.includes('action')) return 'actions';
  if (text.includes('provider')) return 'providers';
  if (text.includes('service')) return 'services';
  if (text.includes('evaluator')) return 'evaluators';
  if (text.includes('runtime')) return 'runtime';
  if (text.includes('database') || text.includes('memory')) return 'database';
  if (text.includes('config') || text.includes('setting')) return 'configuration';
  if (text.includes('test')) return 'testing';
  if (text.includes('build') || text.includes('deploy')) return 'deployment';

  return 'general';
}
