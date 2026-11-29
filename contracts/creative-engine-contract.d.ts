/** Target boundary, not upstream SDK interface. Validate at runtime. */
export type CreativeProviderId = 'mock'|'openai'|'gemini'|'local'|'mcp_handoff';
export type CreativeSection = 'story'|'characters'|'environments'|'storyboard'|'production';
export interface CreativeBrief {
  schema_version: 1; prompt: string; aspect: '16:9'|'9:16'; target_duration_ms: number;
  language: string; title?: string; audience?: string; purpose?: string;
  style?: string; tone?: string; constraints?: string[];
}
export interface CreativeDraftRequest {
  runId: string; projectId: string; briefRevisionId: string; requestHash: string;
  brief: CreativeBrief; provider: CreativeProviderId; model: string;
  maxInputTokens: number; maxOutputTokens: number;
  priorProposalId?: string; priorProposalHash?: string;
  section?: CreativeSection; selectedIds?: string[]; instructions?: string; lockedFields?: string[];
}
export interface CreativeAuthorization {
  consentId?: string; requestHash: string; provider: CreativeProviderId; model: string;
  maxInputTokens: number; maxOutputTokens: number; expiresAt: string;
  // Controller supplies user consent only when remote; never a Flow approval.
}
export interface CreativeUsage {
  inputTokens?: number; outputTokens?: number; currency?: string;
  cost?: number; status: 'no_external_cost'|'reported'|'estimated'|'unknown';
}
export interface CreativeEvidence {
  providerRequestId?: string; observedAt: string;
  state: 'not_sent'|'accepted'|'complete'|'unknown'; redactedSummary: string;
}
export type CreativeResult =
 | {kind:'proposal'; rawStructuredJson: unknown; usage: CreativeUsage; evidence: CreativeEvidence}
 | {kind:'invalid'|'failed_safe'|'failed_final'|'unknown'|'abandoned'; code:string;
    usage: CreativeUsage; evidence: CreativeEvidence};
export interface CreativeAdapter {
  readonly id: CreativeProviderId;
  discover(): Promise<{ready:boolean; models:string[]; reason?:string}>;
  generate(request:CreativeDraftRequest, authorization:CreativeAuthorization, signal:AbortSignal): Promise<CreativeResult>;
  // No provider tool calls, rendering, browser auth, silent provider switch, or auto paid retry.
}
// StoryPlan validation: story-plan.schema.json plus semantic domain constraints.
// MCP handoff imports a proposal from external agent; no generate() invocation/network.
// Controller owns local revision, consent, token limits, data validation, apply transaction and audit.
