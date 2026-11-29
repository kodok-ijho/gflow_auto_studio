import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { shapes } from "../../src/core.js";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import {
  UPSTREAM_ROUTE_INVENTORY,
  evaluateUpstreamRouteAccess
} from "../../src/infrastructure/route-guard.js";
import { createStudioHttpServer } from "../../src/server.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

test("UC-P0-04: every upstream core.js operation is inventoried and all paid/mutation routes fail closed in mock", () => {
  const shapeKeys = Object.keys(shapes);
  for (const op of shapeKeys) {
    assert.ok(
      Object.hasOwn(UPSTREAM_ROUTE_INVENTORY, op),
      `Uninventoried upstream operation in src/core.js: ${op}`
    );
  }

  const config = loadStudioConfig({});
  const mustBlockInMock = [
    "generate",
    "retry",
    "restyle",
    "edit",
    "continue_shot",
    "agent_images",
    "character",
    "character_edit",
    "resume",
    "motion_transfer",
    "set_kie_key",
    "kie_balance",
    "set_key",
    "new_project",
    "trash",
    "account",
    "download",
    "assets",
    "characters"
  ];

  for (const op of mustBlockInMock) {
    const decision = evaluateUpstreamRouteAccess({
      method: "POST",
      pathname: `/api/${op}`,
      headers: { host: "127.0.0.1:8765" },
      config
    });
    assert.equal(decision.allowed, false, `Expected /api/${op} to be blocked in mock mode`);
    assert.equal(decision.status, 403);
    assert.equal(decision.code, "PAID_ROUTE_DISABLED_IN_MOCK");
  }
});

test("UC-P0-04: HTTP server rejects non-loopback Host/Origin and blocks paid routes with zero outbound calls", async () => {
  const egress = installNoEgressGuard();
  const calls = [];
  const fakeStudio = new Proxy(
    { working: false, jobs: new Map() },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return async () => {
          calls.push(String(prop));
          return { unexpected: true };
        };
      }
    }
  );

  const config = loadStudioConfig({ STUDIO_MODE: "mock", STUDIO_HOST: "127.0.0.1", STUDIO_PORT: "0" });
  const { server, token } = createStudioHttpServer({ studio: fakeStudio, config });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Non-loopback Origin rejected
    const badOrigin = await fetch(`${baseUrl}/api/v1/health`, {
      headers: { origin: "https://evil.example" }
    });
    assert.equal(badOrigin.status, 403);
    const badOriginBody = await badOrigin.json();
    assert.equal(badOriginBody.error.code, "FORBIDDEN_ORIGIN");

    // 2. Token in URL query string rejected (no secrets in URL)
    const queryToken = await fetch(`${baseUrl}/api/generate?token=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}"
    });
    assert.equal(queryToken.status, 401);

    // 3. Authenticated paid route blocked fail-closed in mock mode
    for (const op of ["generate", "retry", "restyle", "agent_images", "motion_transfer", "set_kie_key", "resume"]) {
      const res = await fetch(`${baseUrl}/api/${op}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-flow-token": token,
          origin: baseUrl
        },
        body: "{}"
      });
      assert.equal(res.status, 403, `Expected 403 for /api/${op}`);
      const body = await res.json();
      assert.equal(body.error.code, "PAID_ROUTE_DISABLED_IN_MOCK");
    }

    assert.equal(calls.length, 0, "Blocked routes must never invoke Studio handlers");
    assert.equal(egress.blockedAttempts.length, 0, "Zero outbound network attempts expected");
  } finally {
    server.close();
    server.closeAllConnections?.();
    egress.restore();
  }
});

test("UC-P0-04: tracked repository files contain no committed credentials or API keys", () => {
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" })
    .split("\n")
    .filter((f) => f && !f.startsWith("tests/") && !f.endsWith(".lock"));

  const secretPatterns = [
    /sk-[A-Za-z0-9]{24,}/,
    /AIza[0-9A-Za-z_-]{35}/,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /ya29\.[0-9A-Za-z_-]{30,}/
  ];

  for (const file of tracked) {
    const content = readFileSync(file, "utf8");
    for (const pattern of secretPatterns) {
      assert.equal(pattern.test(content), false, `Potential secret matched ${pattern} in ${file}`);
    }
  }
});
