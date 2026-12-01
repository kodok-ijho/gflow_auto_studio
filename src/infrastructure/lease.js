import { DomainError, nowIso, withTransaction } from "../domain/errors.js";
import { getAccountBlockStatus } from "../creative/flow-agent/store.js";

function addSeconds(iso, seconds) {
  return new Date(Date.parse(iso) + seconds * 1000).toISOString();
}

export function acquireAccountLease(db, { accountId, ownerId, ttlSec = 60, now = nowIso() }) {
  return withTransaction(db, () => {
    const account = db.prepare("SELECT id, state FROM accounts WHERE id = ?").get(accountId);
    if (!account) throw new DomainError("NOT_FOUND", `Account '${accountId}' not found.`, 404);
    if (account.state === "locked") {
      throw new DomainError("ACCOUNT_BLOCKED", `Account '${accountId}' is locked.`, 423);
    }

    const block = getAccountBlockStatus(db, accountId);
    if (block.blocked) {
      throw new DomainError(
        "ACCOUNT_BLOCKED",
        `Account '${accountId}' is durably blocked by unresolved Flow Agent run(s) or ambiguous render job(s).`,
        423,
        block
      );
    }

    const existing = db.prepare("SELECT * FROM account_leases WHERE account_id = ?").get(accountId);
    if (existing && existing.expires_at > now) {
      throw new DomainError("LEASE_BUSY", `Account '${accountId}' lease is currently held by '${existing.owner_id}'.`, 409);
    }

    const expiresAt = addSeconds(now, ttlSec);
    const nextEpoch = existing ? Number(existing.epoch) + 1 : 1;
    db.prepare(
      "INSERT INTO account_leases(account_id, owner_id, epoch, expires_at, heartbeat_at) VALUES(?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET owner_id = excluded.owner_id, epoch = excluded.epoch, expires_at = excluded.expires_at, heartbeat_at = excluded.heartbeat_at"
    ).run(accountId, ownerId, nextEpoch, expiresAt, now);

    return { accountId, ownerId, epoch: nextEpoch, expiresAt };
  });
}

export function assertAccountLease(db, { accountId, ownerId, epoch }, now = nowIso()) {
  const active = db.prepare("SELECT 1 FROM account_leases WHERE account_id = ? AND owner_id = ? AND epoch = ? AND expires_at > ?").get(accountId, ownerId, epoch, now);
  if (!active) throw new DomainError("LEASE_EXPIRED", "Account lease ended during preflight.", 409);
}

export function releaseAccountLease(db, { accountId, ownerId, epoch }) {
  return withTransaction(db, () => {
    const info = db
      .prepare("DELETE FROM account_leases WHERE account_id = ? AND owner_id = ? AND epoch = ?")
      .run(accountId, ownerId, epoch);
    return { released: info.changes === 1 };
  });
}
