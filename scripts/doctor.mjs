#!/usr/bin/env node
// Read-only local environment & safety diagnostics (0 paid calls, 0 network calls, redacted).
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { loadStudioConfig } from "../src/infrastructure/config.js";
import { redactSensitive } from "../src/infrastructure/redact.js";

function probeBin(bin, args) {
  try {
    const out = execFileSync(bin, args, { shell: false, timeout: 10000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return { available: true, output: out.trim().split("\n")[0] };
  } catch (err) {
    return { available: false, error: err.message };
  }
}

const config = loadStudioConfig();
const report = {
  timestamp_utc: new Date().toISOString(),
  mode: config.mode,
  paid_invocations: 0,
  platform: { os: process.platform, arch: process.arch, node: process.version },
  config: redactSensitive(config),
  tools: {
    ffmpeg: probeBin(config.ffmpegBin || "ffmpeg", ["-version"]),
    ffprobe: probeBin(config.ffprobeBin || "ffprobe", ["-version"]),
    gflow_venv: existsSync(config.gflowBin)
      ? probeBin(config.gflowBin, ["--version"])
      : { available: false, reason: "gflow binary not installed; mock mode remains fully usable" }
  },
  live_status: {
    gflow: "NOT_LIVETESTED",
    legacy: "NOT_LIVETESTED",
    flow_agent: "NOT_LIVETESTED"
  }
};

console.log(JSON.stringify(report, null, 2));
