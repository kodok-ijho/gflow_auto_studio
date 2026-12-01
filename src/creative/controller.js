import { randomUUID } from "node:crypto";
import { DomainError, nowIso, withTransaction } from "../domain/errors.js";
import { getProject } from "../domain/projects.js";
import { redactSensitive } from "../infrastructure/redact.js";
import { canonicalizeJson, sha256Canonical, strictParseJsonObject } from "./canonical-json.js";
import { createStoryProposal } from "./proposals.js";
import { FLOW_AGENT_MODEL_MARKER, validateFlowAgentContext } from "./flow-agent/policy.js";
import { createFlowAgentRunRecord } from "./flow-agent/store.js";

function addSecondsIso(iso, seconds) {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) throw new DomainError("INVALID_INPUT", `Invalid timestamp '${iso}'.`, 400);
  return new Date(ms + seconds * 1000).toISOString();
}

export function createCreativeController({ db, adapters = [] }) {
  const adapterMap = new Map();
  for (const adapter of adapters) {
    adapterMap.set(adapter.id, adapter);
  }

  function getAdapter(provider) {
    const adapter = adapterMap.get(provider);
    if (!adapter) {
      throw new DomainError("PROVIDER_NOT_FOUND", `Creative provider '${provider}' is not registered.`, 404);
    }
    return adapter;
  }

  return {
    listProviders() {
      return [...adapterMap.values()].map((a) => ({
        id: a.id,
        enabled: a.enabled !== false,
        models: [...(a.models || [])],
        requiresRemoteConsent: Boolean(a.requiresRemoteConsent),
        isLocal: Boolean(a.isLocal),
        isFlowAgent: Boolean(a.isFlowAgent),
        importOnly: Boolean(a.importOnly)
      }));
    },

    prepareRun({
      projectId,
      briefId,
      priorProposalId = null,
      section = null,
      targetShotId = null,
      lockedFields = [],
      instructions = "",
      provider,
      model,
      maxInputTokens = 16000,
      maxOutputTokens = 8000,
      flowAgentContext = null,
      now = nowIso()
    }) {
      const adapter = getAdapter(provider);
      if (adapter.enabled === false) throw new DomainError("PROVIDER_DISABLED", "This creative provider is disabled.", 422);
      if (adapter.importOnly) {
        throw new DomainError(
          "IMPORT_ONLY_PROVIDER",
          `Provider '${provider}' is import-only; use importProposal().`,
          422
        );
      }
      if (!Number.isInteger(maxInputTokens) || maxInputTokens <= 0) {
        throw new DomainError("INVALID_INPUT", "maxInputTokens must be a positive integer.", 400);
      }
      if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0) {
        throw new DomainError("INVALID_INPUT", "maxOutputTokens must be a positive integer.", 400);
      }
      const chosenModel = model || adapter.models?.[0];
      if (!chosenModel) {
        throw new DomainError("INVALID_INPUT", `No model specified for provider '${provider}'.`, 400);
      }
      if (adapter.isFlowAgent && chosenModel !== FLOW_AGENT_MODEL_MARKER) {
        throw new DomainError(
          "INVALID_MODEL",
          `Flow Agent model must be '${FLOW_AGENT_MODEL_MARKER}'.`,
          422
        );
      }

      return withTransaction(db, () => {
        getProject(db, projectId);
        const briefRow = db.prepare("SELECT * FROM story_briefs WHERE id = ?").get(briefId);
        if (!briefRow || briefRow.project_id !== projectId) {
          throw new DomainError("NOT_FOUND", `Brief '${briefId}' not found in project '${projectId}'.`, 404);
        }
        if (targetShotId && (!priorProposalId || !["storyboard", "production"].includes(section))) {
          throw new DomainError("INVALID_INPUT", "Shot refinement requires a prior proposal and storyboard scope.", 422);
        }
        if (priorProposalId) {
          const prior = db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(priorProposalId);
          if (!prior || prior.project_id !== projectId) {
            throw new DomainError("FORBIDDEN", "priorProposalId must belong to the same project.", 403);
          }
          if (targetShotId && !JSON.parse(prior.plan_json).scenes?.some((scene) => scene.shots.some((shot) => shot.id === targetShotId))) {
            throw new DomainError("INVALID_INPUT", "The selected shot is missing from the prior proposal.", 422);
          }
        }

        const requestPayload = {
          projectId,
          briefId,
          briefHash: briefRow.brief_hash,
          priorProposalId,
          section,
          ...(targetShotId ? { targetShotId } : {}),
          lockedFields: [...lockedFields],
          instructions: String(instructions || ""),
          provider,
          model: chosenModel,
          maxInputTokens,
          maxOutputTokens,
          ...(adapter.isFlowAgent ? { flowAgentContext } : {})
        };
        const requestJson = canonicalizeJson(requestPayload);
        const requestHash = sha256Canonical(requestPayload);

        if (adapter.isFlowAgent) {
          const ctxCheck = validateFlowAgentContext(flowAgentContext);
          if (!ctxCheck.valid) {
            throw new DomainError("INVALID_FLOW_AGENT_CONTEXT", ctxCheck.errors.join("; "), 422);
          }
          const created = createFlowAgentRunRecord(db, {
            projectId,
            briefId,
            priorProposalId,
            accountId: flowAgentContext.accountId,
            flowProjectId: flowAgentContext.flowProjectId,
            sessionId: flowAgentContext.sessionId,
            confirmationPolicy: flowAgentContext.confirmationPolicy,
            policyObservedAt: flowAgentContext.observedAt || now,
            requestHash,
            requestJson,
            maxInputTokens,
            maxOutputTokens
          });
          return {
            run: created.creativeRun,
            flowAgentRun: created.flowAgentRun,
            requiresConsent: true
          };
        }

        const runId = randomUUID();
        db.prepare(
          "INSERT INTO creative_runs(id, project_id, brief_id, prior_proposal_id, provider, model, request_hash, request_json, max_input_tokens, max_output_tokens, state, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PREPARED', ?)"
        ).run(
          runId,
          projectId,
          briefId,
          priorProposalId,
          provider,
          chosenModel,
          requestHash,
          requestJson,
          maxInputTokens,
          maxOutputTokens,
          now
        );

        const run = db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId);
        return {
          run,
          requiresConsent: Boolean(adapter.requiresRemoteConsent)
        };
      });
    },

    previewRun(runId) {
      const run = db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId);
      if (!run) throw new DomainError("NOT_FOUND", "Creative run not found.", 404);
      const adapter = getAdapter(run.provider);

      const request = JSON.parse(run.request_json);
      const brief = db.prepare("SELECT brief_json FROM story_briefs WHERE id = ?").get(run.brief_id);
      const prior = run.prior_proposal_id
        ? db.prepare("SELECT plan_json FROM story_proposals WHERE id = ?").get(run.prior_proposal_id)
        : null;
      const input = { ...request, brief: JSON.parse(brief.brief_json), priorPlan: prior ? JSON.parse(prior.plan_json) : null };
      return adapter.previewRequest?.(input) ?? (adapter.isLocal ? { text: JSON.stringify(input, null, 2) } : null);
    },

    confirmRun({ runId, requestHash, actor, ttlSec = 300, now = nowIso() }) {
      if (actor !== "operator") {
        throw new DomainError("FORBIDDEN", "Only the local operator may confirm a creative run.", 403);
      }
      if (!Number.isInteger(ttlSec) || ttlSec <= 0 || ttlSec > 3600) {
        throw new DomainError("INVALID_INPUT", "ttlSec must be an integer between 1 and 3600.", 400);
      }

      return withTransaction(db, () => {
        const run = db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId);
        if (!run) throw new DomainError("NOT_FOUND", `Creative run '${runId}' not found.`, 404);
        if (run.state !== "PREPARED") {
          throw new DomainError("CONFLICT", `Creative run '${runId}' is in state '${run.state}', expected 'PREPARED'.`, 409);
        }
        if (run.request_hash !== requestHash) {
          throw new DomainError("CONFLICT", "Consent requestHash does not match prepared creative run.", 409);
        }

        const consentId = randomUUID();
        const expiresAt = addSecondsIso(now, ttlSec);
        db.prepare(
          "INSERT INTO creative_consents(id, run_id, actor, request_hash, provider, model, max_input_tokens, max_output_tokens, consent_at, expires_at) VALUES(?, ?, 'operator', ?, ?, ?, ?, ?, ?, ?)"
        ).run(
          consentId,
          run.id,
          run.request_hash,
          run.provider,
          run.model,
          run.max_input_tokens,
          run.max_output_tokens,
          now,
          expiresAt
        );

        db.prepare("UPDATE creative_runs SET state = 'CONSENTED', version = version + 1 WHERE id = ?").run(run.id);

        db.prepare(
          "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'creative_run.consented', ?, ?, ?)"
        ).run(
          randomUUID(),
          run.id,
          JSON.stringify({ provider: run.provider, model: run.model, expiresAt }),
          now
        );

        return {
          consent: db.prepare("SELECT * FROM creative_consents WHERE id = ?").get(consentId),
          run: db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(run.id)
        };
      });
    },

    async executeRun({ runId, now = nowIso() }) {
      const run = db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(runId);
      if (!run) throw new DomainError("NOT_FOUND", `Creative run '${runId}' not found.`, 404);

      const adapter = getAdapter(run.provider);
      const req = JSON.parse(run.request_json);
      const briefRow = db.prepare("SELECT * FROM story_briefs WHERE id = ?").get(run.brief_id);
      const brief = JSON.parse(briefRow.brief_json);
      const priorProposal = run.prior_proposal_id
        ? db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(run.prior_proposal_id)
        : null;
      const priorPlan = priorProposal ? JSON.parse(priorProposal.plan_json) : null;

      // Enforce consent for remote providers & Flow Agent
      if (adapter.requiresRemoteConsent) {
        const consent = db.prepare("SELECT * FROM creative_consents WHERE run_id = ?").get(run.id);
        if (!consent || run.state !== "CONSENTED") {
          throw new DomainError(
            "CONSENT_REQUIRED",
            `Explicit operator consent is required before executing '${run.provider}'.`,
            403
          );
        }
        if (consent.request_hash !== run.request_hash) {
          throw new DomainError("CONSENT_MISMATCH", "Consent request hash does not match prepared run.", 409);
        }
        if (Date.parse(now) >= Date.parse(consent.expires_at)) {
          db.prepare("UPDATE creative_runs SET state = 'ABANDONED', finished_at = ?, version = version + 1 WHERE id = ?").run(
            now,
            run.id
          );
          throw new DomainError("CONSENT_EXPIRED", `Creative consent expired at ${consent.expires_at}.`, 410);
        }
      } else if (run.state !== "PREPARED" && run.state !== "CONSENTED") {
        throw new DomainError("CONFLICT", `Creative run '${run.id}' cannot execute from state '${run.state}'.`, 409);
      }

      // Flow Agent bridge handles its own shared lease + durable submit intent + fail-closed events
      let providerResult;
      if (adapter.isFlowAgent) {
        providerResult = await adapter.execute({
          run,
          brief,
          priorPlan,
          section: req.section ?? null,
          targetShotId: req.targetShotId ?? null,
          lockedFields: req.lockedFields ?? [],
          instructions: req.instructions ?? "",
          flowAgentContext: req.flowAgentContext,
          now
        });

        if (providerResult.outcomeState !== "VALIDATING") {
          return {
            run: db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(run.id),
            flowAgentRun: db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(run.id),
            proposal: null,
            reasonCode: providerResult.reasonCode ?? null
          };
        }
      } else {
        // Persist submit marker BEFORE invoking external/local provider (zero auto-retry!)
        db.prepare(
          "UPDATE creative_runs SET state = 'RUNNING', submit_marker_at = ?, version = version + 1 WHERE id = ?"
        ).run(now, run.id);

        try {
          providerResult = await adapter.generate({
            runId: run.id,
            brief,
            priorPlan,
            section: req.section ?? null,
            targetShotId: req.targetShotId ?? null,
            lockedFields: req.lockedFields ?? [],
            instructions: req.instructions ?? "",
            model: run.model,
            maxInputTokens: run.max_input_tokens,
            maxOutputTokens: run.max_output_tokens,
            now
          });
        } catch (err) {
          const isUnknown = err?.ambiguous === true;
          const nextState = isUnknown ? "UNKNOWN" : "FAILED_SAFE";
          db.prepare(
            "UPDATE creative_runs SET state = ?, evidence_json = ?, finished_at = ?, version = version + 1 WHERE id = ?"
          ).run(nextState, JSON.stringify(redactSensitive({ error: err.message, code: err.code || "PROVIDER_ERROR" })), now, run.id);
          return {
            run: db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(run.id),
            proposal: null,
            error: err.message
          };
        }
      }

      // Validate proposal strictly and persist immutable story_proposals row (NEVER mutates storyboard!)
      const allowedScope = req.section ? [req.section] : null;
      const proposal = createStoryProposal(db, {
        projectId: run.project_id,
        briefId: run.brief_id,
        runId: run.id,
        parentId: run.prior_proposal_id,
        origin: run.provider,
        plan: providerResult.rawStructuredJson,
        brief,
        priorPlan,
        lockedFields: req.lockedFields ?? [],
        allowedScope,
        targetShotId: req.targetShotId ?? null
      });

      const finalState = proposal.status === "valid" ? "PROPOSAL_READY" : "INVALID";
      db.prepare(
        "UPDATE creative_runs SET state = ?, usage_json = ?, evidence_json = ?, finished_at = ?, version = version + 1 WHERE id = ?"
      ).run(
        finalState,
        JSON.stringify(redactSensitive(providerResult.usage || {})),
        JSON.stringify(redactSensitive(providerResult.evidence || {})),
        now,
        run.id
      );

      return {
        run: db.prepare("SELECT * FROM creative_runs WHERE id = ?").get(run.id),
        ...(adapter.isFlowAgent
          ? { flowAgentRun: db.prepare("SELECT * FROM flow_agent_runs WHERE run_id = ?").get(run.id) }
          : {}),
        proposal
      };
    },

    importProposal({
      projectId,
      briefId,
      parentId = null,
      origin = "manual",
      rawJsonText,
      lockedFields = [],
      allowedScope = null
    }) {
      if (origin !== "manual" && origin !== "mcp_handoff") {
        throw new DomainError("INVALID_INPUT", `importProposal only accepts origin 'manual' or 'mcp_handoff'.`, 400);
      }
      let parsed;
      try {
        parsed = typeof rawJsonText === "string" ? strictParseJsonObject(rawJsonText, 512 * 1024) : rawJsonText;
      } catch (err) {
        throw new DomainError("INVALID_JSON", `Malformed StoryPlan JSON: ${err.message}`, 422);
      }
      const briefRow = db.prepare("SELECT * FROM story_briefs WHERE id = ?").get(briefId);
      if (!briefRow || briefRow.project_id !== projectId) {
        throw new DomainError("NOT_FOUND", `Brief '${briefId}' not found in project '${projectId}'.`, 404);
      }
      const priorProposal = parentId
        ? db.prepare("SELECT * FROM story_proposals WHERE id = ?").get(parentId)
        : null;

      return createStoryProposal(db, {
        projectId,
        briefId,
        runId: null,
        parentId,
        origin,
        plan: parsed,
        brief: JSON.parse(briefRow.brief_json),
        priorPlan: priorProposal ? JSON.parse(priorProposal.plan_json) : null,
        lockedFields,
        allowedScope
      });
    }
  };
}
