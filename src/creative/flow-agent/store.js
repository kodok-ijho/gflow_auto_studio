import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "../../domain/errors.js";
import { redactSensitive } from "../../infrastructure/redact.js";
import { FLOW_AGENT_MODEL_MARKER } from "./policy.js";

const BLOCKING_SIDE_EFFECT_STATES = new Set(["pending", "unknown", "incident"]);

export function createFlowAgentRunRecord(
  db,
  {
    projectId,
    briefId,
    priorProposalId = null,
    accountId,
    flowProjectId,
    sessionId,
    confirmationPolicy = "always",
    policyObservedAt = nowIso(),
    requestHash,
    requestJson,
    maxInputTokens = 16000,
    maxOutputTokens = 8000
  }
) {
  if (confirmationPolicy !== "always") {
    throw new DomainError("FLOW_AGENT_CONFIRMATION_UNSAFE", "Flow Agent confirmation_policy must be 'always'.", 422);
  }
  return withTransaction(db, () => {
    const brief = db.prepare("SELECT project_id FROM story_briefs WHERE id = ?").get(briefId);
    if (!brief || brief.project_id !== projectId) {
      throw new DomainError("NOT_FOUND", `Brief '${briefId}' not found in project '${projectId}'.`, 404);
    }
    const account = db.prepare("SELECT id FROM accounts WHERE id = ?").get(accountId);
    if (!account) {
      throw new DomainError("NOT_FOUND", `Account '${accountId}' not found.`, 404);
    }
    if (priorProposalId) {
      const prior = db.prepare("SELECT project_id FROM story_proposals WHERE id = ?").get(priorProposalId);
      if (!prior || prior.project_id !== projectId) {
        throw new DomainError("FORBIDDEN", "priorProposalId must belong to the same project.", 403);
      }
    }

    const runId = randomUUID();
    const ts = nowIso();
    db.prepare(
      "INSERT INTO creative_runs(id, project_id, brief_id, prior_proposal_id, provider, model, request_hash, request_json, max_input_tokens, max_output_tokens, state, created_at) VALUES(?, ?, ?, ?, 'flow_agent', ?, ?, ?, ?, ?, 'PREPARED', ?)"
    ).run(runId, projectId, briefId, priorProposalId, FLOW_AGENT_MODEL_MARKER, requestHash, requestJson, maxInputTokens, maxOutputTokens, ts);

    db.prepare(
      "INSERT INTO flow_agent_runs(run_id, account_id, flow_project_id, session_id, confirmation_policy, policy_observed_at, query_status, remaining_queries, side_effect_state, charge_credits, evidence_json, reconciled_at) VALUES(?, ?, ?, ?, 'always', ?, 'not_sent', NULL, 'not_sent', NULL, '{}', NULL)"
    ).run(runId, accountId, flowProjectId, sessionId, policyObservedAt);

    return {
      runId,
      creativeRun: db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId),
      flowAgentRun: db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(runId)
    };
  });
}

export function transitionFlowAgentSideEffect(
  db,
  { runId, sideEffectState, creativeState = undefined, submitMarkerAt = undefined, queryStatus = undefined, remainingQueries = undefined, evidence = undefined }
) {
  return withTransaction(db, () => {
    const existing = db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(runId);
    if (!existing) throw new DomainError("NOT_FOUND", `Flow Agent run '${runId}' not found.`, 404);

    const ts = nowIso();
    const redactedEvidence = evidence !== undefined ? JSON.stringify(redactSensitive(evidence)) : existing.evidence_json;

    db.prepare(
      "UPDATE flow_agent_runs SET side_effect_state = ?, query_status = COALESCE(?, query_status), remaining_queries = COALESCE(?, remaining_queries), evidence_json = ? WHERE run_id = ?"
    ).run(sideEffectState, queryStatus ?? null, remainingQueries ?? null, redactedEvidence, runId);

    if (creativeState || submitMarkerAt) {
      const finished = ["PROPOSAL_READY", "INVALID", "FAILED_SAFE", "FAILED_FINAL", "UNKNOWN", "ABANDONED"].includes(creativeState)
        ? ts
        : null;
      db.prepare(
        "UPDATE creative_runs SET state = COALESCE(?, state), submit_marker_at = COALESCE(?, submit_marker_at), finished_at = COALESCE(?, finished_at), version = version + 1 WHERE id = ?"
      ).run(creativeState ?? null, submitMarkerAt ?? null, finished, runId);
    }

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'system', 'flow_agent.side_effect_transition', ?, ?, ?)"
    ).run(randomUUID(), runId, JSON.stringify({ from: existing.side_effect_state, to: sideEffectState, accountId: existing.account_id }), ts);

    return db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(runId);
  });
}

export function reconcileFlowAgentRun(db, { runId, chargeCredits, operatorNote, evidence = {} }) {
  if (!Number.isInteger(chargeCredits) || chargeCredits < 0) {
    throw new DomainError("INVALID_INPUT", "Reconciliation requires explicit non-negative integer chargeCredits.", 400);
  }
  if (typeof operatorNote !== "string" || !operatorNote.trim()) {
    throw new DomainError("INVALID_INPUT", "Reconciliation requires explicit operatorNote.", 400);
  }
  return withTransaction(db, () => {
    const existing = db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(runId);
    if (!existing) throw new DomainError("NOT_FOUND", `Flow Agent run '${runId}' not found.`, 404);
    if (!BLOCKING_SIDE_EFFECT_STATES.has(existing.side_effect_state)) {
      throw new DomainError("CONFLICT", `Run '${runId}' is in state '${existing.side_effect_state}', not pending/unknown/incident.`, 409);
    }

    const run = db.prepare("SELECT state FROM creative_runs WHERE id = ?").get(runId);
    if (run.state === "RUNNING" || run.state === "VALIDATING") {
      throw new DomainError("CONFLICT", "A running Flow Agent request cannot be reconciled.", 409);
    }
    const ts = nowIso();
    const mergedEvidence = redactSensitive({
      prior: JSON.parse(existing.evidence_json || "{}"),
      reconciliation: { operatorNote: operatorNote.trim(), evidence, reconciledAt: ts }
    });

    db.prepare(
      "UPDATE flow_agent_runs SET side_effect_state = 'reconciled', charge_credits = ?, evidence_json = ?, reconciled_at = ? WHERE run_id = ?"
    ).run(chargeCredits, JSON.stringify(mergedEvidence), ts, runId);

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'flow_agent.reconciled', ?, ?, ?)"
    ).run(randomUUID(), runId, JSON.stringify({ accountId: existing.account_id, chargeCredits }), ts);

    return db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(runId);
  });
}

export function getAccountBlockStatus(db, accountId) {
  const blockingAgentRuns = db
    .prepare("SELECT run_id, side_effect_state FROM flow_agent_runs WHERE account_id = ? AND side_effect_state IN ('pending','unknown','incident')")
    .all(accountId);
  const blockingJobs = db
    .prepare("SELECT id, state FROM jobs WHERE account_id = ? AND state IN ('SUBMITTING','SUBMITTED','DOWNLOADING','UNKNOWN','ABANDONED')")
    .all(accountId);

  return {
    accountId,
    blocked: blockingAgentRuns.length > 0 || blockingJobs.length > 0,
    blockingRunIds: blockingAgentRuns.map((r) => r.run_id),
    blockingJobIds: blockingJobs.map((j) => j.id),
    incidentChargeCredits: Number(
      db
        .prepare("SELECT COALESCE(SUM(charge_credits), 0) AS total FROM flow_agent_runs WHERE account_id = ? AND side_effect_state = 'reconciled'")
        .get(accountId).total
    )
  };
}
