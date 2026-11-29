import test from "node:test";
import assert from "node:assert/strict";
import { loadStudioConfig } from "../../src/infrastructure/config.js";
import { discoverCreativeProviders } from "../../src/creative/provider-discovery.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

test("UC-P0-06: discoverCreativeProviders reports all 6 providers offline with zero network calls and zero secret leakage", async () => {
  const egress = installNoEgressGuard();
  try {
    const config = loadStudioConfig({});
    const emptyEnv = {};
    const providers = await discoverCreativeProviders(config, emptyEnv);

    assert.deepEqual(Object.keys(providers).sort(), [
      "flow_agent",
      "gemini",
      "local",
      "mcp_handoff",
      "mock",
      "openai"
    ]);

    assert.equal(providers.mock.ready, true);
    assert.equal(providers.mock.requiresGoogleFlowLogin, false);
    assert.equal(providers.mock.requiresSeparateApiKey, false);

    assert.equal(providers.mcp_handoff.ready, true);
    assert.equal(providers.mcp_handoff.requiresGoogleFlowLogin, false);

    assert.equal(providers.flow_agent.ready, false);
    assert.equal(providers.flow_agent.status, "MOCK");
    assert.equal(providers.flow_agent.modelMarker, "flow-agent-managed");
    assert.equal(providers.flow_agent.tokenEnforcement, "local_bounds_only");
    assert.equal(providers.flow_agent.requiresGoogleFlowLogin, true);
    assert.equal(providers.flow_agent.requiresSeparateApiKey, false);

    assert.equal(providers.openai.ready, false);
    assert.equal(providers.openai.sdkPinnedVersion, "7.65.0");
    assert.equal(providers.openai.tokenEnforcement, "sdk_param");
    assert.equal(providers.openai.requiresGoogleFlowLogin, false);
    assert.equal(providers.openai.requiresSeparateApiKey, true);

    assert.equal(providers.gemini.ready, false);
    assert.equal(providers.gemini.sdkPinnedVersion, "3.6.1");
    assert.equal(providers.gemini.tokenEnforcement, "sdk_param");
    assert.equal(providers.gemini.requiresGoogleFlowLogin, false);
    assert.equal(providers.gemini.requiresSeparateApiKey, true);

    assert.equal(providers.local.ready, false);
    assert.equal(providers.local.loopbackOnly, true);

    // Ensure configured env secrets NEVER appear in discovery output
    const fakeSecretEnv = {
      OPENAI_API_KEY: "sk-proj-DO_NOT_LEAK_OPENAI_987654321",
      GEMINI_API_KEY: "AIzaSyDO_NOT_LEAK_GEMINI_9876543210000"
    };
    const withKeys = await discoverCreativeProviders(config, fakeSecretEnv);
    const dumped = JSON.stringify(withKeys);
    assert.equal(dumped.includes("DO_NOT_LEAK_OPENAI"), false);
    assert.equal(dumped.includes("DO_NOT_LEAK_GEMINI"), false);
    assert.equal(withKeys.openai.configured, true);
    assert.equal(withKeys.gemini.configured, true);
    // Still not ready for live spend while STUDIO_MODE=mock / unverified
    assert.equal(withKeys.openai.ready, false);
    assert.equal(withKeys.gemini.ready, false);
    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    egress.restore();
  }
});
