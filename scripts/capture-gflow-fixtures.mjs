#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const EXPECTED_VERSION = "0.108.0";
const EXPECTED_WHEEL_SHA256 = "ea8345690428564ae350d1450c6c46b4a3b242e2f2486a2691d02c84a2e5d636";
const FIXTURE_DIR = "tests/fixtures/gflow/0.108.0";
const gflowBin = resolve(process.env.GFLOW_BIN || ".venv-gflow/bin/gflow");

const ALLOWED_PROBES = [
  { key: "version", file: "version.txt", argv: ["--version"] },
  { key: "rootHelp", file: "help-root.txt", argv: ["--help"] },
  { key: "capabilities", file: "capabilities.json", argv: ["capabilities", "--json"] },
  { key: "image", file: "help-image.txt", argv: ["image", "--help"] },
  { key: "imageT2i", file: "help-image-t2i.txt", argv: ["image", "t2i", "--help"] },
  { key: "video", file: "help-video.txt", argv: ["video", "--help"] },
  { key: "videoT2v", file: "help-video-t2v.txt", argv: ["video", "t2v", "--help"] },
  { key: "videoExtend", file: "help-video-extend.txt", argv: ["video", "extend", "--help"] },
  { key: "videoEdit", file: "help-video-edit.txt", argv: ["video", "edit", "--help"] },
  { key: "videoUpscale", file: "help-video-upscale.txt", argv: ["video", "upscale", "--help"] },
  { key: "credits", file: "help-credits.txt", argv: ["credits", "--help"] },
  { key: "data", file: "help-data.txt", argv: ["data", "--help"] },
  { key: "mcp", file: "help-mcp.txt", argv: ["mcp", "--help"] },
  { key: "auth", file: "help-auth.txt", argv: ["auth", "--help"] },
  { key: "doctor", file: "help-doctor.txt", argv: ["doctor", "--help"] }
];

function assertReadOnlyArgv(argv) {
  const joined = argv.join(" ");
  if (
    !argv.includes("--help") &&
    !argv.includes("--version") &&
    !(argv[0] === "capabilities" && argv.includes("--json"))
  ) {
    throw new Error(`Refusing non-readonly discovery command: ${joined}`);
  }
}

mkdirSync(FIXTURE_DIR, { recursive: true });
const isolatedHome = mkdtempSync(join(tmpdir(), "gflow-p0-discovery-"));

try {
  const sanitizedEnv = {
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: isolatedHome,
    XDG_CONFIG_HOME: join(isolatedHome, ".config"),
    XDG_CACHE_HOME: join(isolatedHome, ".cache"),
    XDG_DATA_HOME: join(isolatedHome, ".local/share"),
    NO_COLOR: "1",
    COLUMNS: "120",
    TERM: "dumb"
  };

  const files = {};
  const commandsRun = [];
  const subcommandFlags = {};

  for (const probe of ALLOWED_PROBES) {
    assertReadOnlyArgv(probe.argv);
    const outPath = join(FIXTURE_DIR, probe.file);
    let stdout = "";
    let exitCode = 0;
    try {
      stdout = execFileSync(gflowBin, probe.argv, {
        shell: false,
        timeout: 15000,
        encoding: "utf8",
        env: sanitizedEnv,
        stdio: ["ignore", "pipe", "pipe"]
      });
    } catch (err) {
      exitCode = typeof err.status === "number" ? err.status : 1;
      stdout = `${err.stdout || ""}${err.stderr ? `\n--- STDERR ---\n${err.stderr}` : ""}`;
      if (probe.key === "version" || probe.key === "rootHelp" || probe.key === "capabilities") {
        throw new Error(`Mandatory discovery probe '${probe.key}' failed (exit ${exitCode}): ${stdout}`);
      }
    }

    writeFileSync(outPath, stdout, "utf8");
    files[probe.key] = outPath;
    commandsRun.push(`gflow ${probe.argv.join(" ")}`);
    subcommandFlags[probe.key] = {
      exitCode,
      hasMaxCreditsFlag: /--max-credits\b/.test(stdout),
      hasJsonFlag: /--json\b/.test(stdout),
      hasNoSpendFlag: /--no-spend\b/.test(stdout)
    };
  }

  // Validate capabilities.json parses cleanly
  const capsRaw = execFileSync(gflowBin, ["capabilities", "--json"], {
    shell: false,
    timeout: 15000,
    encoding: "utf8",
    env: sanitizedEnv,
    stdio: ["ignore", "pipe", "pipe"]
  });
  JSON.parse(capsRaw);

  const manifest = {
    schema: 1,
    package: "gflow-cli",
    pinnedVersion: EXPECTED_VERSION,
    wheelSha256: EXPECTED_WHEEL_SHA256,
    capturedAt: new Date().toISOString(),
    sourceClassification: "offline_discovery",
    accountProbed: false,
    paidInvocations: 0,
    commandsRun,
    files,
    subcommandFlags,
    notes: [
      "gflow capabilities --json is an offline coarse matrix, NOT a live account probe.",
      "Unknown or unverified flags/modes remain disabled until P6 read-only/live verification."
    ]
  };

  writeFileSync(join(FIXTURE_DIR, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  console.log(`Captured ${commandsRun.length} read-only gflow-cli ${EXPECTED_VERSION} fixtures in ${FIXTURE_DIR}`);
} finally {
  rmSync(isolatedHome, { recursive: true, force: true });
}
