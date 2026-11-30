#!/usr/bin/env node
// Interactive Operator Live Test Runner for Phase P6 (G6A read-only + G6B single explicit-consent tests).
// Every step writes strictly redacted diagnostics to <STUDIO_HOME>/logs/studio-live.jsonl.
// NEVER sends paid or remote requests unless the operator explicitly types 'SETUJU'.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { loadStudioConfig } from "../src/infrastructure/config.js";
import { createLiveLogger } from "../src/infrastructure/live-logger.js";
import { redactSensitive } from "../src/infrastructure/redact.js";
import { probeMediaFile } from "../src/domain/assets.js";
import { createOpenAiCreativeAdapter } from "../src/creative/providers/openai.js";
import { createGeminiCreativeAdapter } from "../src/creative/providers/gemini.js";
import { createLocalOllamaCreativeAdapter } from "../src/creative/providers/local-ollama.js";
import { validateStoryPlan } from "../src/creative/validator.js";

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

function runGflowLogged({ gflowBin, argv, logger, phase, operation }) {
  const started = Date.now();
  logger.info("p6.gflow.start", {
    phase,
    provider: "gflow",
    operation,
    summary: `Running gflow ${argv.join(" ")}`
  });
  try {
    const stdout = execFileSync(gflowBin, argv, {
      cwd: REPO_ROOT,
      shell: false,
      timeout: 180000,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
        HOME: process.env.HOME || "/tmp",
        NO_COLOR: "1",
        GFLOW_CLI_TELEMETRY: "0"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const cleanOut = String(redactSensitive(stdout)).trim();
    logger.info("p6.gflow.ok", {
      phase,
      provider: "gflow",
      operation,
      exitCode: 0,
      durationMs: Date.now() - started,
      summary: cleanOut.slice(0, 800)
    });
    return { ok: true, code: 0, stdout: cleanOut, stderr: "" };
  } catch (err) {
    const cleanOut = String(redactSensitive(err.stdout || "")).trim();
    const cleanErr = String(redactSensitive(err.stderr || err.message || "")).trim();
    logger.error("p6.gflow.error", {
      phase,
      provider: "gflow",
      operation,
      exitCode: err.status ?? 1,
      errorCode: `EXIT_${err.status ?? 1}`,
      durationMs: Date.now() - started,
      summary: (cleanErr || cleanOut).slice(0, 800),
      details: { stdoutTail: cleanOut.slice(-400), stderrTail: cleanErr.slice(-400) }
    });
    return { ok: false, code: err.status ?? 1, stdout: cleanOut, stderr: cleanErr };
  }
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
    console.log("2) G6B Single Cap-Guarded gflow Operation (wajib ketik SETUJU — 1 kali kirim, 0 auto-retry)");
    console.log("3) G6B Non-Flow Creative Live Test (OpenAI / Gemini / Ollama lokal — wajib ketik SETUJU)");
    console.log("0) Keluar\n");

    const choice = (await rl.question("Pilih menu [0-3]: ")).trim();

    if (choice === "1") {
      if (!gflowBin || !existsSync(gflowBin)) {
        logger.error("p6.g6a.missing_gflow", { phase: "G6A", summary: "gflow binary not found." });
        console.error("gflow binary tidak ditemukan. Jalankan scripts/setup-gflow-venv.sh terlebih dahulu.");
        return;
      }
      for (const [op, argv] of [
        ["version", ["--version"]],
        ["auth_list", ["auth", "list"]],
        ["auth_status", ["auth", "status"]],
        ["doctor", ["doctor", "--json"]],
        ["credits", ["credits", "list"]],
        ["models", ["models"]]
      ]) {
        const r = runGflowLogged({ gflowBin, argv, logger, phase: "G6A", operation: op });
        console.log(`\n--- gflow ${argv.join(" ")} (exit ${r.code}) ---\n${r.stdout || r.stderr}`);
      }
      console.log(`\nSelesai (0 kredit). Log teredaksi tersimpan di: ${logger.logPath}`);
    } else if (choice === "2") {
      if (!gflowBin || !existsSync(gflowBin)) {
        console.error("gflow binary tidak ditemukan.");
        return;
      }
      const operation = (await rl.question("Mode (t2v | i2v | r2v | native_extend | v2v_edit): ")).trim();
      const prompt = (await rl.question("Prompt singkat: ")).trim();
      const profile = (await rl.question("Nama profile gflow (kosong = default): ")).trim();
      const projectId = (await rl.question("Flow project ID (kosong = default): ")).trim();
      const sourceMediaId = operation === "native_extend" || operation === "v2v_edit"
        ? (await rl.question("Source external media ID: ")).trim()
        : "";
      const maxCredits = Number.parseInt((await rl.question("Batas maksimum kredit (--max-credits, angka bulat): ")).trim(), 10);
      const argv = buildG6bArgv({ operation, prompt, projectId, profile, maxCredits, sourceMediaId });

      console.log(`\nPreview command (1x kirim, 0 auto-retry):\n  GFLOW_CLI_TELEMETRY=0 ${gflowBin} ${argv.join(" ")}`);
      const confirm = (await rl.question("Ketik persis 'SETUJU' untuk mengeksekusi: ")).trim();
      if (confirm !== "SETUJU") {
        logger.warn("p6.g6b.aborted", { phase: "G6B", provider: "gflow", operation, summary: "Operator did not type SETUJU; aborted before send." });
        console.log("Dibatalkan oleh operator (0 pengiriman, 0 kredit).");
        return;
      }

      const res = runGflowLogged({ gflowBin, argv, logger, phase: "G6B", operation });
      console.log(`\nHasil (exit ${res.code}):\n${res.stdout || res.stderr}`);
      try {
        const parsed = JSON.parse(res.stdout);
        const mediaPath = parsed?.output_path || parsed?.path || parsed?.file;
        if (mediaPath && existsSync(mediaPath)) {
          const probe = probeMediaFile(mediaPath);
          logger.info("p6.g6b.ffprobe", { phase: "G6B", provider: "gflow", operation, details: probe, summary: `Probed ${probe.width}x${probe.height} ${probe.durationMs}ms` });
          console.log("ffprobe:", JSON.stringify(probe));
        }
      } catch {
        // non-JSON or no output path already logged cleanly
      }
      console.log(`\nLog teredaksi tersimpan di: ${logger.logPath}`);
    } else if (choice === "3") {
      const provider = (await rl.question("Provider creative (openai | gemini | local): ")).trim();
      const model = (await rl.question("Model (kosong = default adapter): ")).trim() || undefined;
      const maxOut = Number.parseInt((await rl.question("Batas maxOutputTokens (default 4000): ")).trim() || "4000", 10);
      const brief = JSON.parse(readFileSync(resolve(REPO_ROOT, "examples/story-brief.example.json"), "utf8"));

      console.log(`\nAkan mengirim 1 query teks StoryPlan ke '${provider}' (maxOutputTokens=${maxOut}, 0 Google Flow call).`);
      const confirm = (await rl.question("Ketik persis 'SETUJU' untuk mengeksekusi: ")).trim();
      if (confirm !== "SETUJU") {
        logger.warn("p6.creative.aborted", { phase: "G6B", provider, summary: "Operator canceled creative live query." });
        console.log("Dibatalkan (0 pengiriman).");
        return;
      }

      const adapter =
        provider === "openai"
          ? createOpenAiCreativeAdapter({ logger })
          : provider === "gemini"
            ? createGeminiCreativeAdapter({ logger })
            : createLocalOllamaCreativeAdapter({ logger });

      const out = await adapter.generate({ brief, model, maxInputTokens: 8000, maxOutputTokens: maxOut });
      const check = validateStoryPlan(out.rawStructuredJson, { brief });
      logger.info("p6.creative.validated", {
        phase: "G6B",
        provider,
        summary: `StoryPlan valid=${check.valid}, shots=${check.shotCount}, errors=${check.errors.length}`,
        details: { usage: out.usage, errors: check.errors.slice(0, 5) }
      });
      console.log(JSON.stringify({ valid: check.valid, usage: out.usage, errors: check.errors }, null, 2));
      console.log(`\nLog teredaksi tersimpan di: ${logger.logPath}`);
    }
  } finally {
    rl.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
