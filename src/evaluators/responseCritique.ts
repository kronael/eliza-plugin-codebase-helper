import type { Evaluator, IAgentRuntime, Memory, State } from '@elizaos/core';
import { logger } from '@elizaos/core';
import { ResearchService } from '../services/researchService';

// Patterns indicating claims about code behavior
const CODE_CLAIM_PATTERNS = [
  /the code (does|will|should|can|doesn't|won't)/i,
  /SAM (will|does|should|can|won't|doesn't)/i,
  /when you (lower|change|set|update).*the code/i,
  /this (triggers|causes|results in|leads to)/i,
  /the (function|method|logic|algorithm) (does|will)/i,
  /it (will|does|should) (undelegate|delegate|stake|unstake)/i,
];

// Patterns indicating uncertainty (acceptable)
const UNCERTAINTY_PATTERNS = [
  /I('m| am) not (sure|certain)/i,
  /I (don't|do not) (know|have)/i,
  /I('d| would) need to (research|check|verify)/i,
  /let me (research|look into|dig into)/i,
  /I'll research/i,
];

// Patterns indicating evidence (good)
const EVIDENCE_PATTERNS = [
  /in (the )?file/i,
  /at line \d+/i,
  /according to (the )?(code|docs)/i,
  /\w+\.(ts|rs|py|js):\d+/, // file:line references
  /```[\s\S]{20,}```/, // code blocks with actual content
  /constraints\.ts/i,
  /calculations\.ts/i,
];

export const responseCritiqueEvaluator: Evaluator = {
  name: 'responseCritique',
  description: 'Checks if response makes unverified claims about code',
  alwaysRun: true,
  similes: [],

  validate: async (): Promise<boolean> => true,

  handler: async (runtime: IAgentRuntime, message: Memory, state?: State): Promise<void> => {
    const responseText = (state?.lastResponse as string) || '';
    if (!responseText || responseText.length < 50) return;

    // Check if response makes claims about code
    const makesCodeClaims = CODE_CLAIM_PATTERNS.some((p) => p.test(responseText));
    if (!makesCodeClaims) return;

    // Check if already expressing uncertainty
    const expressesUncertainty = UNCERTAINTY_PATTERNS.some((p) => p.test(responseText));
    if (expressesUncertainty) return;

    // Check if citing evidence
    const citesEvidence = EVIDENCE_PATTERNS.some((p) => p.test(responseText));
    if (citesEvidence) return;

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
