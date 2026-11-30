import { DomainError, nowIso } from "../../domain/errors.js";
import { acquireAccountLease, releaseAccountLease } from "../../infrastructure/lease.js";
import {
  FLOW_AGENT_MODEL_MARKER,
  FLOW_AGENT_REASON_CODES,
  composeFlowAgentPlanningPrompt,
  evaluateFlowAgentBridgeEvent,
  evaluateFlowAgentPreflight,
  validateFlowAgentContext
} from "./policy.js";
import { getAccountBlockStatus, transitionFlowAgentSideEffect } from "./store.js";

function extractJsonObject(rawText) {
  const trimmed = String(rawText || "").trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

export function createFlowAgentBridgeAdapter({
  db,
  transport = null,
  enableFlowAgent = false,
  liveGateVerified = false,
  defaultLeaseTtlMs = 30000
}) {
  return {
    id: "flow_agent",
    models: [FLOW_AGENT_MODEL_MARKER],
    requiresRemoteConsent: true,
    isLocal: false,
    isFlowAgent: true,

    async inspectReadiness({ accountId, expectedContext = null }) {
      const blockStatus = accountId ? getAccountBlockStatus(db, accountId) : { blocked: false };
      if (!transport || typeof transport.inspectReadiness !== "function") {
        return evaluateFlowAgentPreflight({
          enableFlowAgent,
          liveGateVerified,
          accountBlocked: blockStatus.blocked,
          authenticated: false,
          accountMatches: false,
          contextChanged: false,
          flowProjectId: null,
          sessionId: null,
          safeUiTransportVerified: false,
          confirmationPolicy: "unknown",
          pendingMediaApproval: false,
          quotaLimited: false
        });
      }
      const raw = await transport.inspectReadiness();
      const accountMatches = expectedContext ? raw.accountId === expectedContext.accountId : Boolean(raw.accountId);
      const contextChanged = expectedContext
        ? raw.flowProjectId !== expectedContext.flowProjectId ||
          raw.sessionId !== expectedContext.sessionId ||
          raw.capabilityFingerprint !== expectedContext.capabilityFingerprint
        : false;
      return {
        raw,
        ...evaluateFlowAgentPreflight({
          enableFlowAgent,
          liveGateVerified,
          accountBlocked: blockStatus.blocked,
          authenticated: Boolean(raw.authenticated),
          accountMatches,
          contextChanged,
          flowProjectId: raw.flowProjectId,
          sessionId: raw.sessionId,
          safeUiTransportVerified: Boolean(raw.safeUiTransportVerified),
          confirmationPolicy: raw.confirmationPolicy,
          pendingMediaApproval: Boolean(raw.pendingMediaApproval),
          quotaLimited: Boolean(raw.quotaLimited)
        })
      };
    },

    async execute({
      run,
      brief,
      priorPlan = null,
      section = null,
      lockedFields = [],
      flowAgentContext,
      now = nowIso()
    }) {
      const ctxCheck = validateFlowAgentContext(flowAgentContext);
      if (!ctxCheck.valid) {
        throw new DomainError("INVALID_FLOW_AGENT_CONTEXT", ctxCheck.errors.join("; "), 422);
      }

      const blockStatus = getAccountBlockStatus(db, flowAgentContext.accountId);
      if (blockStatus.blocked) {
        transitionFlowAgentSideEffect(db, {
          runId: run.id,
          sideEffectState: "not_sent",
          creativeState: "FAILED_SAFE",
          evidence: {
            reasonCode: FLOW_AGENT_REASON_CODES.FLOW_AGENT_SIDE_EFFECT_UNKNOWN,
            blockingRunIds: blockStatus.blockingRunIds,
            blockingJobIds: blockStatus.blockingJobIds
          }
        });
        return {
          outcomeState: "FAILED_SAFE",
          reasonCode: FLOW_AGENT_REASON_CODES.FLOW_AGENT_SIDE_EFFECT_UNKNOWN
        };
      }

      const readiness = await this.inspectReadiness({
        accountId: flowAgentContext.accountId,
        expectedContext: flowAgentContext
      });
      if (!readiness.ready) {
        transitionFlowAgentSideEffect(db, {
          runId: run.id,
          sideEffectState: "not_sent",
          creativeState: "FAILED_SAFE",
          evidence: {
            reasonCode: readiness.reasonCode,
            readinessStatus: readiness.status,
            fallbackAction: readiness.fallbackAction
          }
        });
        return {
          outcomeState: "FAILED_SAFE",
          reasonCode: readiness.reasonCode,
          readiness
        };
      }

      // Shared global account lease across all renderers and Flow Agent
      const ownerId = `flow-agent:${run.id}`;
      const lease = acquireAccountLease(db, {
        accountId: flowAgentContext.accountId,
        ownerId,
        ttlMs: defaultLeaseTtlMs,
        now
      });

      try {
        // Re-check readiness inside the lease right before submit
        const inLeaseReady = await this.inspectReadiness({
          accountId: flowAgentContext.accountId,
          expectedContext: flowAgentContext
        });
        if (!inLeaseReady.ready) {
          transitionFlowAgentSideEffect(db, {
            runId: run.id,
            sideEffectState: "not_sent",
            creativeState: "FAILED_SAFE",
            evidence: {
              reasonCode: inLeaseReady.reasonCode,
              readinessStatus: inLeaseReady.status
            }
          });
          return {
            outcomeState: "FAILED_SAFE",
            reasonCode: inLeaseReady.reasonCode
          };
        }

        const prompt = composeFlowAgentPlanningPrompt({
          brief,
          schemaVersion: 1,
          priorPlan,
          section,
          lockedFields,
          maxInputChars: flowAgentContext.maxInputChars
        });

        // Durable intent persisted BEFORE sending to UI transport
        transitionFlowAgentSideEffect(db, {
          runId: run.id,
          sideEffectState: "pending",
          creativeState: "RUNNING",
          submitMarkerAt: now,
          queryStatus: "unknown",
          evidence: {
            requestDigest: prompt.requestDigest,
            inputChars: prompt.inputChars,
            estimatedTokens: prompt.estimatedTokens
          }
        });

        // Single text-only submission — ZERO auto-retry!
        let event;
        try {
          event = await transport.submitTextOnce({
            runId: run.id,
            flowProjectId: flowAgentContext.flowProjectId,
            sessionId: flowAgentContext.sessionId,
            promptText: prompt.text
          });
        } catch (err) {
          transitionFlowAgentSideEffect(db, {
            runId: run.id,
            sideEffectState: "unknown",
            creativeState: "UNKNOWN",
            queryStatus: "unknown",
            evidence: {
              reasonCode: FLOW_AGENT_REASON_CODES.FLOW_AGENT_SIDE_EFFECT_UNKNOWN,
              error: err.message
            }
          });
          return {
            outcomeState: "UNKNOWN",
            reasonCode: FLOW_AGENT_REASON_CODES.FLOW_AGENT_SIDE_EFFECT_UNKNOWN
          };
        }

        const decision = evaluateFlowAgentBridgeEvent({
          ...event,
          maxResponseChars: flowAgentContext.maxResponseChars
        });

        // Hard invariant: never approve media, not even when cost === 0
        if (decision.action === "decline_and_hold") {
          let declineResult = { declined: false };
          if (typeof transport.declineMediaOnly === "function") {
            try {
              declineResult = await transport.declineMediaOnly({
                runId: run.id,
                sessionId: flowAgentContext.sessionId
              });
            } catch (declineErr) {
              declineResult = { declined: false, error: declineErr.message };
            }
          }
          transitionFlowAgentSideEffect(db, {
            runId: run.id,
            sideEffectState: "pending",
            creativeState: "UNKNOWN",
            queryStatus: "observed",
            evidence: {
              reasonCode: decision.reasonCode,
              eventKind: event?.kind,
              requestedCost: event?.cost ?? null,
              mediaApproved: false,
              declineResult
            }
          });
          return {
            outcomeState: "UNKNOWN",
            reasonCode: decision.reasonCode
          };
        }

        if (decision.blocksAccount) {
          transitionFlowAgentSideEffect(db, {
            runId: run.id,
            sideEffectState: decision.sideEffectState,
            creativeState: "UNKNOWN",
            queryStatus: event?.kind === "timeout" ? "unknown" : "observed",
            evidence: {
              reasonCode: decision.reasonCode,
              eventKind: event?.kind ?? "unknown",
              mediaApproved: false
            }
          });
          return {
            outcomeState: "UNKNOWN",
            reasonCode: decision.reasonCode
          };
        }

        if (decision.action === "fail_safe") {
          transitionFlowAgentSideEffect(db, {
            runId: run.id,
            sideEffectState: "clear",
            creativeState: "FAILED_SAFE",
            queryStatus: event?.kind === "quota_limit" ? "limit_reached" : "observed",
            evidence: {
              reasonCode: decision.reasonCode,
              eventKind: event?.kind ?? "unknown"
            }
          });
          return {
            outcomeState: "FAILED_SAFE",
            reasonCode: decision.reasonCode
          };
        }

        // decision.action === "accept_text"
        transitionFlowAgentSideEffect(db, {
          runId: run.id,
          sideEffectState: "clear",
          creativeState: "VALIDATING",
          queryStatus: "observed",
          remainingQueries: Number.isInteger(event.remainingQueries) ? event.remainingQueries : null,
          evidence: {
            state: "complete",
            observedAt: now,
            outputChars: event.text.length,
            remainingQueries: event.remainingQueries ?? null
          }
        });

        let parsed;
        try {
          parsed = extractJsonObject(event.text);
        } catch (parseErr) {
          transitionFlowAgentSideEffect(db, {
            runId: run.id,
            sideEffectState: "clear",
            creativeState: "INVALID",
            evidence: {
              reasonCode: FLOW_AGENT_REASON_CODES.FLOW_AGENT_RESPONSE_INVALID,
              parseError: parseErr.message
            }
          });
          return {
            outcomeState: "INVALID",
            reasonCode: FLOW_AGENT_REASON_CODES.FLOW_AGENT_RESPONSE_INVALID
          };
        }

        return {
          outcomeState: "VALIDATING",
          rawStructuredJson: parsed,
          usage: {
            status: "not_reported",
            inputChars: prompt.inputChars,
            outputChars: event.text.length,
            remainingQueries: event.remainingQueries ?? null
          },
          evidence: {
            state: "complete",
            observedAt: now,
            redactedSummary: "Flow Agent text-only response received with verified media-clear state."
          }
        };
      } finally {
        releaseAccountLease(db, {
          accountId: flowAgentContext.accountId,
          ownerId,
          epoch: lease.epoch
        });
      }
    }
  };
}
