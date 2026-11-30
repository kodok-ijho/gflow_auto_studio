export class DomainError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    const formatted = typeof message === "string" && message.includes(code) ? message : `${code}: ${message}`;
    super(formatted);
    this.name = "DomainError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function nowIso() {
  return new Date().toISOString();
}

const TX_DEPTH = new WeakMap();

export function withTransaction(db, fn) {
  const depth = TX_DEPTH.get(db) ?? 0;
  const sp = `sp_${depth}`;
  if (depth === 0) {
    db.exec("BEGIN IMMEDIATE;");
  } else {
    db.exec(`SAVEPOINT ${sp};`);
  }
  TX_DEPTH.set(db, depth + 1);
  try {
    const result = fn();
    if (depth === 0) {
      db.exec("COMMIT;");
    } else {
      db.exec(`RELEASE SAVEPOINT ${sp};`);
    }
    return result;
  } catch (err) {
    try {
      if (depth === 0) {
        db.exec("ROLLBACK;");
      } else {
        db.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp};`);
      }
    } catch {
      // ignore if transaction already aborted by SQLite
    }
    throw err;
  } finally {
    if (depth === 0) TX_DEPTH.delete(db);
    else TX_DEPTH.set(db, depth);
  }
}
