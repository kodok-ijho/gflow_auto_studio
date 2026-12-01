#!/usr/bin/env node
// Interactive Operator Live Test Runner for Phase P6 (G6A read-only + G6B single explicit-consent tests).
// Every step writes strictly redacted diagnostics to <STUDIO_HOME>/logs/studio-live.jsonl.
// Paid rendering and remote planning can only use the application controllers.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { loadStudioConfig } from "../src/infrastructure/config.js";
import { createLiveLogger } from "../src/infrastructure/live-logger.js";

const REPO_ROOT = resolve(fileURLToPath(new URL("../", import.meta.url)));
const DEFAULT_VENV_GFLOW = resolve(REPO_ROOT, ".venv-gflow/bin/gflow");
const ALLOWED_G6B_GFLOW_OPS = new Set(["t2v", "i2v", "r2v", "native_extend", "v2v_edit"]);

export function buildG6bArgv({ operation, prompt, projectId, profile, maxCredits, sourceMediaId, aspect = "16:9" }) {
  if (!ALLOWED_G6B_GFLOW_OPS.has(operation)) {
    throw new Error(`UNSUPPORTED_G6B_OP: '${operation}' lacks verified --max-credits cap guard in gflow 0.108.0.`);
  }
  if (!Number.isInteger(maxCredits) || maxCredits < 0) {
    throw new Error("INVALID_MAX_CREDITS: maxCredits must be a non-negative integer.");
  }
  const argv = [];
  if (operation === "native_extend") {
    if (!sourceMediaId) throw new Error("INVALID_INPUT: native_extend requires sourceMediaId.");
    argv.push("video", "extend", sourceMediaId, prompt);
  } else if (operation === "v2v_edit") {
    if (!sourceMediaId) throw new Error("INVALID_INPUT: v2v_edit requires sourceMediaId.");
    argv.push("video", "edit", sourceMediaId, prompt);
  } else {
    argv.push("video", operation, prompt);
  }
  if (projectId) argv.push("--project", projectId);
  if (profile) argv.push("--profile", profile);
  argv.push("--max-credits", String(maxCredits), "--aspect", aspect, "--json");
  return argv;
}

async function main() {
  const args = process.argv.slice(2);
  const config = loadStudioConfig();
  const logger = createLiveLogger({ workspaceRoot: config.home });
  const gflowBin = config.gflowBin || (existsSync(DEFAULT_VENV_GFLOW) ? DEFAULT_VENV_GFLOW : "");

  if (args.includes("--check")) {
    logger.info("p6.runner.selfcheck", {
      phase: "P6",
      summary: "p6-live-smoke runner initialized cleanly (0 paid invocations, 0 queries sent)."
    });
    console.log(JSON.stringify({ ok: true, log_path: logger.logPath, gflow_bin: gflowBin || null, paid_invocations: 0 }));
    return;
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log("\n=== AI Video Studio — Phase P6 Interactive Live Runner ===");
    console.log(`Log file (redacted): ${logger.logPath}`);
    console.log("1) G6A Read-Only Diagnostics (gflow version, auth status, doctor, credits, models — 0 kredit)");
    console.log("2) Petunjuk verifikasi render melalui Studio");
    console.log("3) Petunjuk verifikasi Creative Engine melalui Studio");
    console.log("0) Keluar\n");

    const choice = (await rl.question("Pilih menu [0-3]: ")).trim();

    if (choice === "1") {
      try {
        execFileSync(process.execPath, [resolve(REPO_ROOT, "scripts/p6-readonly-preflight.mjs")], {
          cwd: REPO_ROOT,
          stdio: "inherit",
          shell: false,
          env: { ...process.env, GFLOW_CLI_TELEMETRY: "0" }
        });
      } catch (error) {
        process.exitCode = error.status ?? 1;
      }
    } else if (choice === "2" || choice === "3") {
      console.log("Jalankan pemeriksaan G6A yang relevan terlebih dahulu. Verifikasi G6B memakai Studio untuk menyiapkan permintaan, memeriksa bukti dan memberi persetujuan per aksi.");
      console.log("Jalur render Google Flow tetap dinonaktifkan sampai sesi, quote, dan capability yang relevan terverifikasi.");
    }
  } finally {
    rl.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
