import type { Evaluator, IAgentRuntime, Memory, State } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { ResearchService } from '../services/researchService';

// Patterns indicating claims about code behavior or specific values
const CODE_CLAIM_PATTERNS = [
  /the code (does|will|should|can|doesn't|won't)/i,
  /SAM (will|does|should|can|won't|doesn't)/i,
  /when you (lower|change|set|update).*the code/i,
  /this (triggers|causes|results in|leads to)/i,
  /the (function|method|logic|algorithm) (does|will)/i,
  /it (will|does|should) (undelegate|delegate|stake|unstake)/i,
  // Claims about specific values/thresholds
  /\b(threshold|minimum|maximum|default|config).*(is|are|set to|equals?).*\d+/i,
  /\b\d+\s*(SOL|lamports|%|percent)/i,
  /based on (the )?(code|config|settings)/i,
  /from (the )?code I'?ve? (seen|read|found)/i,
];

// Patterns indicating uncertainty (acceptable)
const UNCERTAINTY_PATTERNS = [
  /I('m| am) not (sure|certain)/i,
  /I (don't|do not) (know|have)/i,
  /I('d| would) need to (research|check|verify)/i,
  /let me (research|look into|dig into)/i,
  /I'll research/i,
];

// Patterns indicating REAL evidence (must be specific, not vague)
const EVIDENCE_PATTERNS = [
  /\w+\.(ts|rs|py|js|toml|json):\d+/, // file:line references (required)
  /```[\s\S]{20,}```/, // code blocks with actual content
  // Specific file mentions with path context
  /in [`'"]?[\w\-\/]+\.(ts|rs|py|js|toml)['`"]?/i,
  // URLs to code
  /github\.com\/[\w\-]+\/[\w\-]+\/(blob|tree)/i,
];

export const responseCritiqueEvaluator: Evaluator = {
  name: 'responseCritique',
  description: 'Checks if response makes unverified claims about code',
  alwaysRun: true,
  similes: [],

  validate: async (): Promise<boolean> => true,

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: any,
    callback?: any,
    responses?: Memory[]
  ): Promise<void> => {
    // Get the bot's response text from the responses array
    const responseText = responses?.[0]?.content?.text || '';
    if (!responseText || responseText.length < 50) return;

    // Check if response makes claims about code
    const makesCodeClaims = CODE_CLAIM_PATTERNS.some((p) => p.test(responseText));
    if (!makesCodeClaims) {
      logger.debug('[critique] no code claims detected, skipping');
      return;
    }

    logger.debug('[critique] checking response with code claims');

    // Check if already expressing uncertainty
    const expressesUncertainty = UNCERTAINTY_PATTERNS.some((p) => p.test(responseText));
    if (expressesUncertainty) {
      logger.debug('[critique] expresses uncertainty, acceptable');
      return;
    }

    // Check if citing evidence
    const citesEvidence = EVIDENCE_PATTERNS.some((p) => p.test(responseText));
    if (citesEvidence) {
      logger.debug('[critique] cites evidence, verified ✓');
      return;
    }

    // RED FLAG: Claims about code without evidence
    logger.warn('[critique] response makes unverified code claims');
    logger.warn(`[critique] preview: ${responseText.slice(0, 200)}`);

    // Queue verification research
    const researchService = runtime.getService<ResearchService>('research_processor');
    if (researchService && message.content?.text) {
      const question = message.content.text;
      logger.info(`[critique] queuing verification for: ${question.slice(0, 80)}`);

      await researchService.queueRequest(
        `VERIFY in actual code: ${question}`,
        'auto_critique',
        undefined,
        {
          roomId: message.roomId,
          entityId: message.entityId,
          worldId: message.worldId,
        }
      );
    }
  },

  examples: [],
};
