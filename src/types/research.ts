/**
 * Status of a research request
 */
export type ResearchStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

/**
 * What triggered the research request
 * - low_similarity: Automatically triggered due to low knowledge match
 * - explicit: User or agent explicitly requested research
 * - follow_up: Follow-up research on a previous topic
 * - auto_critique: Automatically triggered to verify unsubstantiated code claims
 */
export type ResearchTrigger = 'low_similarity' | 'explicit' | 'follow_up' | 'auto_critique' | 'auto_knowledge_gap';

/**
 * Topic categories for research requests
 */
export type ResearchTopic =
  | 'plugins'
  | 'actions'
  | 'providers'
  | 'services'
  | 'evaluators'
  | 'runtime'
  | 'database'
  | 'configuration'
  | 'testing'
  | 'deployment'
  | 'general';

/**
 * Context for tracking where a research request originated
 */
export interface ResearchContext {
  /** Room/channel ID where the request originated */
  roomId?: string;
  /** Entity/user ID who made the request */
  entityId?: string;
  /** World/server ID for the request */
  worldId?: string;
}

/**
 * A research request queued for background processing
 */
export interface ResearchRequest extends ResearchContext {
  /** Unique identifier for the request */
  id: string;
  /** Categorized topic (extracted from question) */
  topic: ResearchTopic | string;
  /** The full research question */
  question: string;
  /** ISO timestamp when request was created */
  requestedAt: string;
  /** Current processing status */
  status: ResearchStatus;
  /** What triggered this research request */
  trigger: ResearchTrigger;
  /** Similarity score that triggered auto-research (0-1) */
  similarity?: number;
  /** Error message if status is 'failed' */
  error?: string;
  /** Number of times this request has been retried after going stale */
  retryCount?: number;
  /** Research result if status is 'completed' */
  result?: ResearchResult;
  /** Recent conversation history for context (formatted as chat transcript) */
  conversationContext?: string;
  /** Memory ID of the message that triggered this request */
  originalMessageId?: string;
}

/**
 * Result of a completed research request
 */
export interface ResearchResult {
  /** Full comprehensive research findings stored in facts */
  comprehensive: string;
  /** Concise direct answer for the user */
  answer: string;
  /** Absolute file paths that were referenced */
  sources: string[];
  /** ISO timestamp when research completed */
  completedAt: string;
}

/**
 * Configuration options for research requests
 */
export interface ResearchConfig {
  /** Maximum time to wait for research (ms) */
  timeout?: number;
  /** Maximum question length */
  maxQuestionLength?: number;
  /** Minimum question length */
  minQuestionLength?: number;
  /** Maximum queue size */
  maxQueueSize?: number;
}

/**
 * Type guard to check if a value is a valid ResearchRequest
 */
export function isResearchRequest(value: unknown): value is ResearchRequest {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const obj = value as Record<string, unknown>;

  return (
    typeof obj.id === 'string' &&
    obj.id.length > 0 &&
    typeof obj.topic === 'string' &&
    obj.topic.length > 0 &&
    typeof obj.question === 'string' &&
    obj.question.length > 0 &&
    typeof obj.requestedAt === 'string' &&
    typeof obj.status === 'string' &&
    ['pending', 'in_progress', 'completed', 'failed'].includes(obj.status) &&
    typeof obj.trigger === 'string' &&
    ['low_similarity', 'explicit', 'follow_up', 'auto_critique', 'auto_knowledge_gap'].includes(obj.trigger)
  );
}

/**
 * Type guard to check if a value is a valid ResearchResult
 */
export function isResearchResult(value: unknown): value is ResearchResult {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const obj = value as Record<string, unknown>;

  return (
    typeof obj.comprehensive === 'string' &&
    typeof obj.answer === 'string' &&
    Array.isArray(obj.sources) &&
    obj.sources.every((s) => typeof s === 'string') &&
    typeof obj.completedAt === 'string'
  );
}

/**
 * Confidence level for fact verification
 */
export type VerificationConfidence = 'high' | 'medium' | 'low';

/**
 * Status of fact verification
 */
export type VerificationStatus = 'verified' | 'unverified' | 'needs_improvement';

/**
 * Model used for verification
 */
export type VerificationModel = 'opus' | 'sonnet' | 'haiku';

/**
 * Metadata about fact verification
 */
export interface FactVerification {
  /** ISO timestamp when verification completed */
  verified_at: string;
  /** Model used for verification */
  model: VerificationModel;
  /** Verification status */
  status: VerificationStatus;
  /** Confidence level of verification */
  confidence: VerificationConfidence;
  /** Number of findings that passed verification */
  verified_count: number;
  /** Number of findings that were rejected */
  rejected_count: number;
  /** Brief notes about verification (max 3 lines) */
  notes?: string;
}

/**
 * A finding that has been verified against the codebase
 */
export interface VerifiedFinding {
  /** The fact text */
  text: string;
  /** Whether the finding passed verification */
  verified: boolean;
  /** Confidence level of the verification */
  confidence: VerificationConfidence;
  /** Reason for rejection if not verified */
  reason?: string;
  /** Supporting file:line references if verified */
  evidence?: string[];
}

/**
 * Result of the fact verification process
 */
export interface VerificationResult {
  /** Findings that passed verification */
  verified: string[];
  /** Findings that failed verification with reasons */
  rejected: VerifiedFinding[];
  /** Time spent on verification (ms) */
  verificationTime: number;
  /** Verification metadata */
  metadata: FactVerification;
}

/**
 * Disproval facts gathered for a single finding
 */
export interface DisprovalFact {
  /** Finding number (1-indexed) */
  findingNumber: number;
  /** The original finding text */
  findingText: string;
  /** Disproval facts found (empty if none) */
  facts: string[];
}
