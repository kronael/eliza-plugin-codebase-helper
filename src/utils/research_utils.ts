import type { IAgentRuntime } from '@elizaos/core';
import type { ResearchRequest } from '../types/research';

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
