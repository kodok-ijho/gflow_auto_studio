/** Target boundary, not upstream SDK interface. Validate at runtime. */
export type CreativeProviderId = 'mock'|'flow_agent'|'openai'|'gemini'|'local'|'mcp_handoff';
export type CreativeSection = 'story'|'characters'|'environments'|'storyboard'|'production';
export interface CreativeBrief {
  schema_version: 1; prompt: string; aspect: '16:9'|'9:16'; target_duration_ms: number;
  language: string; title?: string; audience?: string; purpose?: string;
  style?: string; tone?: string; constraints?: string[];
}
/** Opaque mapped IDs; never credentials. Required iff provider=flow_agent. */
export interface FlowAgentContext {
  accountId:string; flowProjectId:string; sessionId:string;
  capabilityFingerprint:string; confirmationPolicy:'always'; observedAt:string;
  purpose:'planning_only'; maxQueries:1;
  maxInputChars:number; maxResponseChars:number;
}
export interface FlowAgentQuotaEvidence {
  queryStatus:'not_sent'|'observed'|'unknown'|'limit_reached';
  remainingQueries?:number; observedAt:string;
  mediaCreditObservation:'no_media_verified'|'unknown'|'incident';
}
export interface CreativeDraftRequest {
  runId: string; projectId: string; briefRevisionId: string; requestHash: string;
  brief: CreativeBrief; provider: CreativeProviderId; model: string;
  // Flow Agent token limits are LOCAL bounds only, not remote model parameters.
  maxInputTokens: number; maxOutputTokens: number;
  flowAgentContext?:FlowAgentContext;
  priorProposalId?: string; priorProposalHash?: string;
  section?: CreativeSection; selectedIds?: string[]; instructions?: string; lockedFields?: string[];
}
export interface CreativeAuthorization {
  consentId?: string; requestHash: string; provider: CreativeProviderId; model: string;
  maxInputTokens: number; maxOutputTokens: number; expiresAt: string;
  // Controller supplies one-time user consent when remote; flow_agent binds
  // context, maxQueries=1, local size caps via requestHash; never a Flow media approval.
}
export interface CreativeUsage {
  flowAgent?:FlowAgentQuotaEvidence;
  inputTokens?: number; outputTokens?: number; currency?: string;
  cost?: number; status: 'no_external_cost'|'reported'|'estimated'|'unknown';
}
export interface CreativeEvidence {
  providerRequestId?: string; observedAt: string;
  state: 'not_sent'|'accepted'|'complete'|'unknown'; redactedSummary: string;
  flowAgentSideEffect?:'not_sent'|'pending'|'clear'|'unknown'|'incident'|'reconciled';
}
export type CreativeResult =
 | {kind:'proposal'; rawStructuredJson: unknown; usage: CreativeUsage; evidence: CreativeEvidence}
 | {kind:'invalid'|'failed_safe'|'failed_final'|'unknown'|'abandoned'; code:string;
    usage: CreativeUsage; evidence: CreativeEvidence};
export interface CreativeAdapter {
  readonly id: CreativeProviderId;
  discover(): Promise<{ready:boolean; models:string[]; reason?:string; flowAgentContext?:FlowAgentContext; flowAgentQuota?:FlowAgentQuotaEvidence}>;
  generate(request:CreativeDraftRequest, authorization:CreativeAuthorization, signal:AbortSignal): Promise<CreativeResult>;
  // No raw provider tools, rendering, credential handling, silent provider switch, or retry.
  // flow_agent uses verified normal-UI bridge and shared account lease; no media approval.
}
// StoryPlan validation: story-plan.schema.json plus semantic domain constraints.
// MCP handoff imports a proposal from external agent; no generate() invocation/network.
// Controller owns local revision, consent, token/local bounds, data validation, apply transaction and audit.
// flow_agent model = 'flow-agent-managed'; binding is frozen; enforce durable account block for pending/unknown/incident.
