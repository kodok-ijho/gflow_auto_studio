/**
 * Target internal boundary; not upstream gflow API. Use runtime schema validation.
 * Type definitions supplement docs/ENGINE-INTEGRATION.md.
 */
export type EngineId = 'mock' | 'gflow' | 'legacy';
export type Operation = 't2i' | 'i2i' | 't2v' | 'i2v' | 'r2v' |
  'native_extend' | 'frame_chain' | 'v2v_edit' | 'upscale';
export type Availability = 'available' | 'unavailable' | 'conditional' | 'unknown';
export type CreditUnit = 'credit' | 'quota' | 'unknown';
export type ChargeStatus = 'none_proven' | 'pending' | 'confirmed' | 'unknown';
export interface Binding {
  id: string; projectId: string; accountId: string;
  engine: EngineId; profileKey: string; externalProjectId: string;
}
export interface ModeCapability {
  operation: Operation; status: Availability; reason?: string;
  quoteGuard: boolean; accountVerified: boolean;
  models?: string[]; durationsMs?: number[];
  aspects?: string[]; maxRefs?: number; maxCount?: number;
  resolutions?: string[];
  endFrame?: boolean; refsWithFrames?: boolean;
}
export interface Capabilities {
  schema: 1; engine: EngineId; version: string; bindingId: string;
  host?: 'flow.google.com' | 'labs.google' | 'unknown';
  observedAt: string; source: 'offline_discovery' | 'account_readonly' | 'mock';
  modes: ModeCapability[];
  serverCancel: false | 'unknown';
  providerIdempotency: false | 'unknown'; capabilityHash: string;
}
export interface AssetInput {
  assetId: string; sha256: string; relativePath: string;
  role: 'character'|'background'|'prop'|'style'|'first_frame'|'last_frame'|'source_video'|'audio';
}
export interface SourceHandle {
  assetId: string; bindingId: string; externalMediaId?: string;
  actualDurationMs: number; outputKind: 'standalone'|'continuation_only'|'combined'|'unknown';
}
export interface RenderSnapshot {
  planId: string; requestHash: string; capabilityHash: string;
  projectId: string; shotRevisionId?: string; binding: Binding;
  operation: Operation; prompt: string; model: string;
  targetDurationMs?: number; aspect?: '16:9'|'9:16';
  resolution?: string; count: number; inputs: ReadonlyArray<AssetInput>;
  source?: SourceHandle;
}
export interface Quote {
  quoteId: string; planId: string; requestHash: string;
  status: 'verified'|'estimate'|'unknown'|'expired';
  unit: CreditUnit; amount?: number; observedAt: string; expiresAt: string;
  balanceCredits?: number; reason?: string;
}
export interface ExecutionAuthorization {
  jobId: string; attemptId: string; approvalId: string;
  requestHash: string; capabilityHash: string; maxCredits: number;
  expiresAt: string; leaseEpoch: number;
  stagingDir: string;  // validated local path from controller only
}
export interface ProviderEvidence {
  externalHandle?: string; rawCode?: string; observedAt: string;
  chargeStatus: ChargeStatus; chargeAmount?: number;
  proof: 'no_send'|'accepted'|'final_result'|'provider_refusal'|'ambiguous';
  summary: string;  // redacted
}
export type ProviderEvent =
  | {type:'accepted'; evidence:ProviderEvidence}
  | {type:'stage'; stage:string}
  | {type:'artifact_ready'; externalMediaId?:string; controlledRelativePath:string};
export interface ArtifactResult {
  controlledRelativePath: string; externalMediaId?: string;
  outputKind: SourceHandle['outputKind']; expectedMime: string;
}
export type EngineResult =
  | {kind:'complete'; artifacts:ArtifactResult[]; evidence:ProviderEvidence}
  | {kind:'failed_safe'|'failed_final'|'unknown'|'download_failed'|'abandoned';
      code:string; evidence:ProviderEvidence; message:string};
export interface EngineAdapter {
  readonly id: EngineId;
  discover(): Promise<{version:string; ready:boolean; reason?:string}>;
  sessionStatus(binding:Binding): Promise<{ready:boolean; accountAlias?:string; accountMatches:boolean; reason?:string}>;
  capabilities(binding:Binding): Promise<Capabilities>;
  quote(snapshot:RenderSnapshot): Promise<Quote>;
  execute(snapshot:RenderSnapshot, authorization:ExecutionAuthorization,
    onEvent:(event:ProviderEvent)=>Promise<void>,
    signal:AbortSignal): Promise<EngineResult>;
  reconcile(binding:Binding, evidence:ProviderEvidence): Promise<EngineResult>;
  recoverDownload(binding:Binding, evidence:ProviderEvidence, stagingDir:string): Promise<EngineResult>;
  stopLocal(attemptId:string): Promise<{stopped:boolean; serverCancel:false}>;
}
// Controller owns DB, state, quote authorization, approval, leases, ledger, asset validation.
// Adapter must not retry or fallback after possible acceptance. Mock may emit accepted events
// and synthetic artifacts, but never egress. An adapter lacking reliable quote guard is disabled.
