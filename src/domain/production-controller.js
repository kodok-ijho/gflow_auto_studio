import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Canonical } from "../creative/canonical-json.js";
import { DomainError, nowIso, withTransaction } from "./errors.js";
import { ingestAssetBuffer } from "./assets.js";
import { acquireAccountLease, releaseAccountLease } from "../infrastructure/lease.js";
import { getAccountBlockStatus } from "../creative/flow-agent/store.js";

function addSeconds(iso, seconds) {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString();
}

export function getAccountBudgetProjection(db, { projectId, accountId }) {
  const project = db.prepare("SELECT id, budget_credits FROM projects WHERE id = ?").get(projectId);
  const account = db.prepare("SELECT id, balance_credits FROM accounts WHERE id = ?").get(accountId);
  if (!project) throw new DomainError("NOT_FOUND", `Project '${projectId}' not found.`, 404);
  if (!account) throw new DomainError("NOT_FOUND", `Account '${accountId}' not found.`, 404);

  const jobEvents = db
    .prepare("SELECT job_id, event_type, amount, certainty FROM ledger_events WHERE project_id = ? ORDER BY created_at")
    .all(projectId);

  const byJob = new Map();
  for (const ev of jobEvents) {
    if (!byJob.has(ev.job_id)) byJob.set(ev.job_id, { reserved: 0, released: 0, charged: 0, held: 0 });
    const rec = byJob.get(ev.job_id);
    if (ev.event_type === "reserve") rec.reserved += ev.amount;
    else if (ev.event_type === "release") rec.released += ev.amount;
    else if (ev.event_type === "charge") rec.charged += ev.amount;
    else if (ev.event_type === "hold") rec.held = Math.max(rec.held, ev.amount);
  }

  let confirmedCharges = 0;
  let activeReserves = 0;
  let unknownHolds = 0;

  for (const [jobId, rec] of byJob.entries()) {
    const job = db.prepare("SELECT state FROM jobs WHERE id = ?").get(jobId);
    confirmedCharges += rec.charged;
    if (job && (job.state === "UNKNOWN" || job.state === "ABANDONED")) {
      unknownHolds += Math.max(rec.held, Math.max(0, rec.reserved - rec.released - rec.charged));
    } else if (job && ["QUEUED", "RUNNING", "SUBMITTING", "SUBMITTED", "DOWNLOADING", "DOWNLOAD_FAILED"].includes(job.state)) {
      activeReserves += Math.max(0, rec.reserved - rec.released - rec.charged);
    }
  }

  // Include confirmed Flow Agent unexpected-media incident charges attributed to this project/account
  const incidentRow = db
    .prepare(
      "SELECT COALESCE(SUM(fa.charge_credits), 0) AS total FROM flow_agent_runs fa JOIN creative_runs cr ON cr.id = fa.run_id WHERE cr.project_id = ? AND fa.account_id = ? AND fa.side_effect_state = 'reconciled'"
    )
    .get(projectId, accountId);
  const incidentCharges = Number(incidentRow?.total ?? 0);

  const totalCommitted = confirmedCharges + activeReserves + unknownHolds + incidentCharges;
  const remainingProjectBudget = project.budget_credits === null ? null : project.budget_credits - totalCommitted;
  const remainingAccountBalance = account.balance_credits === null ? null : account.balance_credits - activeReserves - unknownHolds;

  return {
    projectBudget: project.budget_credits,
    accountBalance: account.balance_credits,
    confirmedCharges,
    activeReserves,
    unknownHolds,
    incidentCharges,
    remainingProjectBudget,
    remainingAccountBalance
  };
}

function validateModeInputs({ operation, inputs = [], source = null, binding }) {
  const roles = new Set(inputs.map((i) => i.role));
  const hasFrame = roles.has("first_frame") || roles.has("last_frame");
  const hasIngredient = roles.has("character") || roles.has("background") || roles.has("prop") || roles.has("style");
  if (hasFrame && hasIngredient) {
    throw new DomainError("INVALID_INPUT", "Incompatible combination: frame inputs (first/last frame) cannot be mixed with reference ingredients.", 422);
  }
  if (operation === "native_extend") {
    if (!source || !source.assetId) {
      throw new DomainError("INVALID_INPUT", "Native Extend requires a selected prior source take/asset.", 422);
    }
    if (source.bindingId !== binding.id) {
      throw new DomainError("INVALID_INPUT", "Native Extend source must belong to the exact same provider project binding.", 422);
    }
  }
  if (operation === "i2v" || operation === "frame_chain") {
    if (!roles.has("first_frame")) {
      throw new DomainError("INVALID_INPUT", `${operation} requires a first_frame image input.`, 422);
    }
  }
}

export async function prepareRenderPlan(
  db,
  {
    router,
    projectId,
    shotRevisionId = null,
    bindingId,
    operation,
    prompt,
    model,
    aspect = "16:9",
    targetDurationMs = 8000,
    count = 1,
    inputs = [],
    source = null,
    approvalTtlSec = 300,
    now = nowIso()
  }
) {
  const bindingRow = db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(bindingId);
  if (!bindingRow || bindingRow.project_id !== projectId) {
    throw new DomainError("NOT_FOUND", `Provider binding '${bindingId}' not found in project '${projectId}'.`, 404);
  }

  const binding = {
    id: bindingRow.id,
    projectId: bindingRow.project_id,
    accountId: bindingRow.account_id,
    engine: bindingRow.engine,
    profileKey: bindingRow.profile_key,
    externalProjectId: bindingRow.external_project_id
  };

  // Validate all asset inputs belong to same project
  for (const inp of inputs) {
    const asset = db.prepare("SELECT project_id FROM assets WHERE id = ?").get(inp.assetId);
    if (!asset || asset.project_id !== projectId) {
      throw new DomainError("FORBIDDEN", `Input asset '${inp.assetId}' does not belong to project '${projectId}'.`, 403);
    }
  }
  if (source?.assetId) {
    const srcAsset = db.prepare("SELECT project_id FROM assets WHERE id = ?").get(source.assetId);
    if (!srcAsset || srcAsset.project_id !== projectId) {
      throw new DomainError("FORBIDDEN", `Source asset '${source.assetId}' does not belong to project '${projectId}'.`, 403);
    }
  }

  validateModeInputs({ operation, inputs, source, binding });

  const caps = await router.capabilities(binding);
  const modeCap = caps.modes.find((m) => m.operation === operation);
  if (!modeCap || modeCap.status !== "available" || !modeCap.quoteGuard) {
    throw new DomainError(
      "CAPABILITY_UNKNOWN",
      `Operation '${operation}' is not available with a verified quote guard on engine '${binding.engine}' (${modeCap?.reason ?? "unsupported"}).`,
      422
    );
  }

  const planId = randomUUID();
  const requestPayload = {
    projectId,
    shotRevisionId,
    bindingId,
    engine: binding.engine,
    accountId: binding.accountId,
    operation,
    prompt,
    model,
    aspect,
    targetDurationMs,
    count,
    inputs,
    source
  };
  const requestHash = sha256Canonical(requestPayload);

  const quote = await router.quote({
    planId,
    requestHash,
    capabilityHash: caps.capabilityHash,
    projectId,
    shotRevisionId,
    binding,
    operation,
    prompt,
    model,
    aspect,
    targetDurationMs,
    count,
    inputs,
    source
  });

  const expiresAt = addSeconds(now, approvalTtlSec);

  withTransaction(db, () => {
    db.prepare(
      "INSERT INTO render_plans(id, project_id, shot_revision_id, binding_id, request_hash, capability_hash, request_json, quote_json, quote_amount, quote_unit, quote_status, expires_at, state, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'prepared', ?)"
    ).run(
      planId,
      projectId,
      shotRevisionId,
      bindingId,
      requestHash,
      caps.capabilityHash,
      JSON.stringify(requestPayload),
      JSON.stringify(quote),
      quote.amount ?? null,
      quote.unit,
      quote.status,
      expiresAt,
      now
    );
  });

  return db.prepare("SELECT * FROM render_plans WHERE id = ?").get(planId);
}

export function approveAndEnqueue(
  db,
  { planId, requestHash, maxCredits, actor = "operator", idempotencyKey, now = nowIso() }
) {
  if (actor !== "operator") {
    throw new DomainError("FORBIDDEN", "Only local human operator can approve render spend.", 403);
  }
  if (!idempotencyKey) {
    throw new DomainError("INVALID_INPUT", "idempotencyKey is required.", 400);
  }

  return withTransaction(db, () => {
    const scope = "POST:/api/v1/render-plans/approve";
    const payloadHash = sha256Canonical({ planId, requestHash, maxCredits });
    const existingIdem = db
      .prepare("SELECT * FROM idempotency_keys WHERE scope = ? AND key = ?")
      .get(scope, idempotencyKey);
    if (existingIdem) {
      if (existingIdem.payload_hash !== payloadHash) {
        throw new DomainError("CONFLICT", "Idempotency-Key reused with different request payload.", 409);
      }
      const parsed = JSON.parse(existingIdem.response_json);
      return {
        replayed: true,
        approval: db.prepare("SELECT * FROM approvals WHERE id = ?").get(parsed.approvalId),
        job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(parsed.jobId)
      };
    }

    const plan = db.prepare("SELECT * FROM render_plans WHERE id = ?").get(planId);
    if (!plan) throw new DomainError("NOT_FOUND", `Render plan '${planId}' not found.`, 404);
    if (plan.state !== "prepared") {
      throw new DomainError("CONFLICT", `Render plan '${planId}' is in state '${plan.state}' and cannot be approved.`, 409);
    }
    if (plan.expires_at <= now) {
      db.prepare("UPDATE render_plans SET state = 'expired' WHERE id = ?").run(planId);
      throw new DomainError("APPROVAL_EXPIRED", "Render plan quote has expired; re-prepare before approving.", 422);
    }
    if (plan.request_hash !== requestHash) {
      throw new DomainError("HASH_MISMATCH", "Render plan request_hash mismatch; snapshot changed.", 409);
    }
    if (plan.quote_status !== "verified" || plan.quote_amount === null) {
      throw new DomainError("QUOTE_UNKNOWN", "Quote is not verified; uncertain spend is blocked fail-closed.", 422);
    }
    if (!Number.isInteger(maxCredits) || maxCredits < plan.quote_amount) {
      throw new DomainError("CREDIT_LIMIT", `Approved cap (${maxCredits}) is below quoted cost (${plan.quote_amount}).`, 422);
    }

    const binding = db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(plan.binding_id);
    const block = getAccountBlockStatus(db, binding.account_id);
    if (block.blocked) {
      throw new DomainError("ACCOUNT_BLOCKED", "Account has unresolved Flow Agent or render holds; reconcile first.", 423, block);
    }

    const budget = getAccountBudgetProjection(db, { projectId: plan.project_id, accountId: binding.account_id });
    if (budget.remainingProjectBudget !== null && maxCredits > budget.remainingProjectBudget) {
      throw new DomainError(
        "CREDIT_LIMIT",
        `Cap (${maxCredits}) exceeds remaining project budget (${budget.remainingProjectBudget}).`,
        422
      );
    }
    if (budget.remainingAccountBalance !== null && maxCredits > budget.remainingAccountBalance) {
      throw new DomainError(
        "CREDIT_LIMIT",
        `Cap (${maxCredits}) exceeds available account balance (${budget.remainingAccountBalance}).`,
        422
      );
    }

    const approvalId = randomUUID();
    const jobId = randomUUID();
    const ledgerId = randomUUID();

    db.prepare("UPDATE render_plans SET state = 'approved' WHERE id = ? AND state = 'prepared'").run(planId);
    db.prepare(
      "INSERT INTO approvals(id, plan_id, request_hash, capability_hash, amount_cap, approved_by, approved_at, expires_at) VALUES(?, ?, ?, ?, ?, 'operator', ?, ?)"
    ).run(approvalId, planId, plan.request_hash, plan.capability_hash, maxCredits, now, plan.expires_at);

    db.prepare(
      "INSERT INTO jobs(id, project_id, account_id, approval_id, shot_revision_id, kind, state, version, params_json, stage, queued_at) VALUES(?, ?, ?, ?, ?, 'render', 'QUEUED', 1, ?, 'queued', ?)"
    ).run(jobId, plan.project_id, binding.account_id, approvalId, plan.shot_revision_id, plan.request_json, now);

    db.prepare(
      "INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'reserve', ?, 'reserved', ?, ?)"
    ).run(ledgerId, jobId, binding.account_id, plan.project_id, maxCredits, JSON.stringify({ planId, approvalId }), now);

    db.prepare(
      "INSERT INTO idempotency_keys(scope, key, payload_hash, response_json, expires_at) VALUES(?, ?, ?, ?, ?)"
    ).run(scope, idempotencyKey, payloadHash, JSON.stringify({ approvalId, jobId }), addSeconds(now, 86400));

    db.prepare(
      "INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'render.approved', ?, ?, ?)"
    ).run(randomUUID(), jobId, JSON.stringify({ planId, approvalId, maxCredits }), now);

    return {
      replayed: false,
      approval: db.prepare("SELECT * FROM approvals WHERE id = ?").get(approvalId),
      job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId)
    };
  });
}

export async function executeQueuedJob(
  db,
  { router, workspaceRoot, jobId, ownerId = "local-worker", now = nowIso(), simulateCrashAfterMarker = false }
) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw new DomainError("NOT_FOUND", `Job '${jobId}' not found.`, 404);
  if (job.state !== "QUEUED") {
    throw new DomainError("CONFLICT", `Job '${jobId}' is in state '${job.state}', expected 'QUEUED'.`, 409);
  }

  const approval = db.prepare("SELECT * FROM approvals WHERE id = ?").get(job.approval_id);
  const plan = db.prepare("SELECT * FROM render_plans WHERE id = ?").get(approval.plan_id);
  const bindingRow = db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(plan.binding_id);
  const req = JSON.parse(plan.request_json);

  // Acquire exclusive global account lease (shared across gflow, legacy, mock, and Flow Agent)
  const lease = acquireAccountLease(db, { accountId: job.account_id, ownerId, now });

  try {
    // CAS QUEUED -> RUNNING
    withTransaction(db, () => {
      const upd = db
        .prepare("UPDATE jobs SET state = 'RUNNING', stage = 'preflight', started_at = ?, version = version + 1 WHERE id = ? AND state = 'QUEUED' AND version = ?")
        .run(now, jobId, job.version);
      if (upd.changes !== 1) throw new DomainError("CONFLICT", "Job state changed concurrently.", 409);
    });

    // Check expiry before send
    if (approval.expires_at <= now) {
      withTransaction(db, () => {
        db.prepare("UPDATE jobs SET state = 'FAILED_SAFE', reason_code = 'APPROVAL_EXPIRED', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ reason: "expired_before_send" }), now
        );
      });
      return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) };
    }

    const binding = {
      id: bindingRow.id,
      projectId: bindingRow.project_id,
      accountId: bindingRow.account_id,
      engine: bindingRow.engine,
      profileKey: bindingRow.profile_key,
      externalProjectId: bindingRow.external_project_id
    };
    const adapter = router.getAdapter(binding.engine);

    // Recheck session, capability & exact quote BEFORE crossing SUBMITTING boundary
    const sess = await adapter.sessionStatus(binding);
    if (!sess.ready || !sess.accountMatches) {
      withTransaction(db, () => {
        db.prepare("UPDATE jobs SET state = 'FAILED_SAFE', reason_code = 'AUTH_REQUIRED', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ reason: "auth_required_pre_send" }), now
        );
      });
      return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) };
    }

    const snapshot = {
      planId: plan.id,
      requestHash: plan.request_hash,
      capabilityHash: plan.capability_hash,
      projectId: plan.project_id,
      shotRevisionId: plan.shot_revision_id,
      binding,
      operation: req.operation,
      prompt: req.prompt,
      model: req.model,
      aspect: req.aspect,
      targetDurationMs: req.targetDurationMs,
      count: req.count,
      inputs: req.inputs ?? [],
      source: req.source ?? undefined
    };

    const freshQuote = await adapter.quote(snapshot);
    if (freshQuote.status !== "verified" || freshQuote.amount !== plan.quote_amount || freshQuote.amount > approval.amount_cap) {
      withTransaction(db, () => {
        db.prepare("UPDATE jobs SET state = 'FAILED_SAFE', reason_code = 'QUOTE_CHANGED', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ reason: "quote_changed_pre_send", old: plan.quote_amount, fresh: freshQuote.amount }), now
        );
      });
      return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) };
    }

    // Persist durable SUBMITTING + attempt submit_marker BEFORE invoking provider!
    const attemptId = randomUUID();
    const disc = await adapter.discover();
    withTransaction(db, () => {
      db.prepare("UPDATE jobs SET state = 'SUBMITTING', stage = 'submitting', version = version + 1 WHERE id = ?").run(jobId);
      db.prepare(
        "INSERT INTO attempts(id, job_id, ordinal, provider_version, submit_marker_at, charge_status, created_at) VALUES(?, ?, 1, ?, ?, 'pending', ?)"
      ).run(attemptId, jobId, disc.version, now, now);
    });

    if (simulateCrashAfterMarker) {
      throw new Error("SIMULATED_CRASH_AFTER_SUBMIT_MARKER");
    }

    const stagingDir = join(workspaceRoot, "projects", job.project_id, "staging", jobId);
    mkdirSync(stagingDir, { recursive: true });

    const result = await adapter.execute(
      snapshot,
      {
        jobId,
        attemptId,
        approvalId: approval.id,
        requestHash: approval.request_hash,
        capabilityHash: approval.capability_hash,
        maxCredits: approval.amount_cap,
        expiresAt: approval.expires_at,
        leaseEpoch: lease.epoch,
        stagingDir
      },
      async (ev) => {
        if (ev.type === "accepted") {
          withTransaction(db, () => {
            db.prepare("UPDATE jobs SET state = 'SUBMITTED', stage = 'rendering', version = version + 1 WHERE id = ?").run(jobId);
            db.prepare("UPDATE attempts SET accepted_at = ?, external_handle = ?, evidence_json = ? WHERE id = ?").run(
              ev.evidence.observedAt,
              ev.evidence.externalHandle ?? null,
              JSON.stringify(ev.evidence),
              attemptId
            );
          });
        }
      },
      new AbortController().signal
    );

    if (result.kind === "complete") {
      const createdAssets = [];
      const createdTakes = [];
      for (const art of result.artifacts) {
        const absFile = join(stagingDir, art.controlledRelativePath);
        if (!existsSync(absFile)) {
          throw new DomainError("DOWNLOAD_FAILED", `Expected staged artifact missing: ${art.controlledRelativePath}`, 500);
        }
        const ingested = ingestAssetBuffer(db, {
          workspaceRoot,
          projectId: job.project_id,
          buffer: readFileSync(absFile),
          filename: art.controlledRelativePath,
          declaredMime: art.expectedMime,
          origin: binding.engine === "mock" ? "mock" : "generate",
          metadata: { externalMediaId: art.externalMediaId, outputKind: art.outputKind, jobId }
        });
        createdAssets.push(ingested.asset);

        if (art.externalMediaId) {
          db.prepare(
            "INSERT OR IGNORE INTO provider_assets(provider_project_id, asset_id, external_id, metadata_json) VALUES(?, ?, ?, ?)"
          ).run(binding.id, ingested.asset.id, art.externalMediaId, JSON.stringify({ outputKind: art.outputKind }));
        }

        if (job.shot_revision_id) {
          const rev = db.prepare("SELECT shot_id FROM shot_revisions WHERE id = ?").get(job.shot_revision_id);
          if (rev) {
            const nextTakeNo = Number(db.prepare("SELECT COALESCE(MAX(take_no), 0) + 1 AS n FROM takes WHERE shot_id = ?").get(rev.shot_id).n);
            const takeId = randomUUID();
            db.prepare(
              "INSERT INTO takes(id, shot_id, shot_revision_id, asset_id, job_id, take_no, output_kind, review_state, note, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'unreviewed', NULL, ?)"
            ).run(takeId, rev.shot_id, job.shot_revision_id, ingested.asset.id, jobId, nextTakeNo, art.outputKind, now);
            createdTakes.push(db.prepare("SELECT * FROM takes WHERE id = ?").get(takeId));
          }
        }
      }

      withTransaction(db, () => {
        const confirmedAmt = result.evidence.chargeStatus === "confirmed" && Number.isInteger(result.evidence.chargeAmount)
          ? result.evidence.chargeAmount
          : null;

        db.prepare("UPDATE attempts SET charge_status = ?, charge_amount = ?, evidence_json = ? WHERE id = ?").run(
          result.evidence.chargeStatus,
          confirmedAmt,
          JSON.stringify(result.evidence),
          attemptId
        );

        if (confirmedAmt !== null) {
          db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'charge', ?, 'confirmed', ?, ?)").run(
            randomUUID(), jobId, job.account_id, job.project_id, confirmedAmt, JSON.stringify(result.evidence), now
          );
          const residual = Math.max(0, approval.amount_cap - confirmedAmt);
          if (residual > 0) {
            db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
              randomUUID(), jobId, job.account_id, job.project_id, residual, JSON.stringify({ reason: "residual_after_confirmed_charge" }), now
            );
          }
        } else {
          db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'hold', ?, 'unknown', ?, ?)").run(
            randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify(result.evidence), now
          );
        }

        db.prepare("UPDATE jobs SET state = 'COMPLETE', stage = 'complete', result_json = ?, finished_at = ?, version = version + 1 WHERE id = ?").run(
          JSON.stringify({ assetIds: createdAssets.map((a) => a.id), takeIds: createdTakes.map((t) => t.id) }),
          now,
          jobId
        );
      });

      return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId), assets: createdAssets, takes: createdTakes };
    }

    if (result.kind === "download_failed") {
      withTransaction(db, () => {
        db.prepare("UPDATE attempts SET external_handle = COALESCE(?, external_handle), charge_status = ?, charge_amount = ?, evidence_json = ? WHERE id = ?").run(
          result.evidence.externalHandle ?? null,
          result.evidence.chargeStatus,
          result.evidence.chargeAmount ?? null,
          JSON.stringify(result.evidence),
          attemptId
        );
        db.prepare("UPDATE jobs SET state = 'DOWNLOAD_FAILED', stage = 'download_failed', reason_code = ?, version = version + 1 WHERE id = ?").run(
          result.code,
          jobId
        );
      });
      return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) };
    }

    if (result.kind === "failed_safe" && result.evidence.chargeStatus === "none_proven") {
      withTransaction(db, () => {
        db.prepare("UPDATE attempts SET charge_status = 'none_proven', evidence_json = ? WHERE id = ?").run(JSON.stringify(result.evidence), attemptId);
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify(result.evidence), now
        );
        db.prepare("UPDATE jobs SET state = 'FAILED_SAFE', reason_code = ?, finished_at = ?, version = version + 1 WHERE id = ?").run(result.code, now, jobId);
      });
      return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) };
    }

    // Default fail-closed: UNKNOWN + hold cap
    withTransaction(db, () => {
      db.prepare("UPDATE attempts SET charge_status = 'unknown', evidence_json = ? WHERE id = ?").run(JSON.stringify(result.evidence), attemptId);
      db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'hold', ?, 'unknown', ?, ?)").run(
        randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify(result.evidence), now
      );
      db.prepare("UPDATE jobs SET state = 'UNKNOWN', stage = 'reconcile_required', reason_code = ?, version = version + 1 WHERE id = ?").run(result.code, jobId);
    });
    return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId) };
  } finally {
    releaseAccountLease(db, { accountId: job.account_id, ownerId, epoch: lease.epoch });
  }
}

export function recoverAfterRestart(db, { now = nowIso() } = {}) {
  return withTransaction(db, () => {
    const unknownJobs = [];
    const safeResetJobs = [];

    const inflight = db
      .prepare("SELECT * FROM jobs WHERE kind = 'render' AND state IN ('RUNNING','SUBMITTING','SUBMITTED')")
      .all();

    for (const job of inflight) {
      const attempt = db.prepare("SELECT * FROM attempts WHERE job_id = ? AND submit_marker_at IS NOT NULL LIMIT 1").get(job.id);
      if (attempt || job.state === "SUBMITTING" || job.state === "SUBMITTED") {
        const approval = db.prepare("SELECT amount_cap FROM approvals WHERE id = ?").get(job.approval_id);
        db.prepare("UPDATE jobs SET state = 'UNKNOWN', stage = 'reconcile_required', reason_code = 'RESTART_AMBIGUOUS', version = version + 1 WHERE id = ?").run(job.id);
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'hold', ?, 'unknown', ?, ?)").run(
          randomUUID(), job.id, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ reason: "restart_during_submit" }), now
        );
        unknownJobs.push(job.id);
      } else {
        // Proven zero submit markers before crash -> safe to return to QUEUED
        db.prepare("UPDATE jobs SET state = 'QUEUED', stage = 'queued', version = version + 1 WHERE id = ?").run(job.id);
        safeResetJobs.push(job.id);
      }
    }

    // Clear stale leases on restart (durable UNKNOWN rows still block account!)
    db.prepare("DELETE FROM account_leases").run();
    return { unknownJobs, safeResetJobs };
  });
}

export function cancelJob(db, { jobId, now = nowIso() }) {
  return withTransaction(db, () => {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw new DomainError("NOT_FOUND", `Job '${jobId}' not found.`, 404);
    const approval = job.approval_id ? db.prepare("SELECT * FROM approvals WHERE id = ?").get(job.approval_id) : null;
    const hasMarker = Boolean(db.prepare("SELECT 1 FROM attempts WHERE job_id = ? AND submit_marker_at IS NOT NULL").get(jobId));

    if ((job.state === "QUEUED" || job.state === "RUNNING") && !hasMarker) {
      db.prepare("UPDATE jobs SET state = 'CANCELED_SAFE', stage = 'canceled', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
      if (approval) {
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ reason: "canceled_before_submit" }), now
        );
      }
    } else if (job.state === "SUBMITTING" || job.state === "SUBMITTED") {
      db.prepare("UPDATE jobs SET state = 'ABANDONED', stage = 'abandoned', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
      if (approval) {
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'hold', ?, 'unknown', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ reason: "local_stop_after_submit" }), now
        );
      }
    } else {
      throw new DomainError("CONFLICT", `Job '${jobId}' in state '${job.state}' cannot be canceled.`, 409);
    }

    return db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  });
}

export async function recoverDownload(db, { router, workspaceRoot, jobId, now = nowIso() }) {
  const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!job) throw new DomainError("NOT_FOUND", `Job '${jobId}' not found.`, 404);
  if (job.state !== "DOWNLOAD_FAILED") {
    throw new DomainError("CONFLICT", `Job '${jobId}' is in state '${job.state}', not DOWNLOAD_FAILED.`, 409);
  }
  const approval = db.prepare("SELECT * FROM approvals WHERE id = ?").get(job.approval_id);
  const plan = db.prepare("SELECT * FROM render_plans WHERE id = ?").get(approval.plan_id);
  const bindingRow = db.prepare("SELECT * FROM provider_projects WHERE id = ?").get(plan.binding_id);
  const attempt = db.prepare("SELECT * FROM attempts WHERE job_id = ? ORDER BY ordinal DESC LIMIT 1").get(jobId);
  const adapter = router.getAdapter(bindingRow.engine);

  const stagingDir = join(workspaceRoot, "projects", job.project_id, "staging", jobId);
  const res = await adapter.recoverDownload(
    {
      id: bindingRow.id,
      projectId: bindingRow.project_id,
      accountId: bindingRow.account_id,
      engine: bindingRow.engine,
      profileKey: bindingRow.profile_key,
      externalProjectId: bindingRow.external_project_id
    },
    JSON.parse(attempt.evidence_json || "{}"),
    stagingDir
  );

  if (res.kind !== "complete") {
    throw new DomainError("DOWNLOAD_FAILED", res.message || "Download recovery failed.", 502);
  }

  const art = res.artifacts[0];
  const ingested = ingestAssetBuffer(db, {
    workspaceRoot,
    projectId: job.project_id,
    buffer: readFileSync(join(stagingDir, art.controlledRelativePath)),
    filename: art.controlledRelativePath,
    declaredMime: art.expectedMime,
    origin: bindingRow.engine === "mock" ? "mock" : "generate",
    metadata: { recovered: true, jobId }
  });

  withTransaction(db, () => {
    const confirmedAmt = attempt.charge_amount ?? approval.amount_cap;
    db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'charge', ?, 'confirmed', ?, ?)").run(
      randomUUID(), jobId, job.account_id, job.project_id, confirmedAmt, JSON.stringify({ recovered: true }), now
    );
    const residual = Math.max(0, approval.amount_cap - confirmedAmt);
    if (residual > 0) {
      db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
        randomUUID(), jobId, job.account_id, job.project_id, residual, JSON.stringify({ reason: "residual_after_recovery" }), now
      );
    }
    db.prepare("UPDATE jobs SET state = 'COMPLETE', stage = 'complete', result_json = ?, finished_at = ?, version = version + 1 WHERE id = ?").run(
      JSON.stringify({ assetIds: [ingested.asset.id], recovered: true }),
      now,
      jobId
    );
  });

  return { job: db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId), asset: ingested.asset };
}

export async function reconcileJob(db, { jobId, resolution, chargeAmount, operatorNote, now = nowIso() }) {
  if (!operatorNote || !operatorNote.trim()) {
    throw new DomainError("INVALID_INPUT", "Reconciliation requires operatorNote.", 400);
  }
  return withTransaction(db, () => {
    const job = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
    if (!job) throw new DomainError("NOT_FOUND", `Job '${jobId}' not found.`, 404);
    if (job.state !== "UNKNOWN" && job.state !== "ABANDONED") {
      throw new DomainError("CONFLICT", `Job '${jobId}' is in state '${job.state}', does not require reconciliation.`, 409);
    }
    const approval = db.prepare("SELECT * FROM approvals WHERE id = ?").get(job.approval_id);

    if (resolution === "failed_safe") {
      db.prepare("UPDATE jobs SET state = 'FAILED_SAFE', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
      db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
        randomUUID(), jobId, job.account_id, job.project_id, approval.amount_cap, JSON.stringify({ operatorNote }), now
      );
    } else if (resolution === "failed_final") {
      const amt = Number.isInteger(chargeAmount) ? chargeAmount : approval.amount_cap;
      db.prepare("UPDATE jobs SET state = 'FAILED_FINAL', finished_at = ?, version = version + 1 WHERE id = ?").run(now, jobId);
      db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'charge', ?, 'confirmed', ?, ?)").run(
        randomUUID(), jobId, job.account_id, job.project_id, amt, JSON.stringify({ operatorNote }), now
      );
      const residual = Math.max(0, approval.amount_cap - amt);
      if (residual > 0) {
        db.prepare("INSERT INTO ledger_events(id, job_id, account_id, project_id, event_type, amount, certainty, evidence_json, created_at) VALUES(?, ?, ?, ?, 'release', ?, 'confirmed', ?, ?)").run(
          randomUUID(), jobId, job.account_id, job.project_id, residual, JSON.stringify({ operatorNote }), now
        );
      }
    } else {
      throw new DomainError("INVALID_INPUT", `Unsupported resolution '${resolution}'.`, 400);
    }

    db.prepare("INSERT INTO audit_events(id, actor, event_type, entity_id, summary_json, created_at) VALUES(?, 'operator', 'job.reconciled', ?, ?, ?)").run(
      randomUUID(), jobId, JSON.stringify({ resolution, chargeAmount, operatorNote }), now
    );
    return db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  });
}
