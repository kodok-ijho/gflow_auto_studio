import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLiveLogger } from "../../src/infrastructure/live-logger.js";
import { createOpenAiCreativeAdapter } from "../../src/creative/providers/openai.js";
import { createGeminiCreativeAdapter } from "../../src/creative/providers/gemini.js";
import { createLocalOllamaCreativeAdapter } from "../../src/creative/providers/local-ollama.js";
import { validateStoryPlan } from "../../src/creative/validator.js";
import { installNoEgressGuard } from "../helpers/no-egress.js";

const SAMPLE_BRIEF = JSON.parse(readFileSync("examples/story-brief.example.json", "utf8"));
const SAMPLE_PLAN = JSON.parse(readFileSync("examples/story-plan.example.json", "utf8"));

test("OpenAI, Gemini, and Local Ollama adapters enforce missing-key/loopback/token caps, zero network egress in tests, and strict log redaction", async () => {
  const egress = installNoEgressGuard();
  const dir = mkdtempSync(join(tmpdir(), "p6-creative-live-"));
  const logger = createLiveLogger({ workspaceRoot: dir });

  try {
    // 1. Unconfigured OpenAI & Gemini fail closed without calling network
    const unconfOpenAi = createOpenAiCreativeAdapter({ env: {}, logger });
    await assert.rejects(() => unconfOpenAi.generate({ brief: SAMPLE_BRIEF }), /PROVIDER_UNCONFIGURED/);

    const unconfGemini = createGeminiCreativeAdapter({ env: {}, logger });
    await assert.rejects(() => unconfGemini.generate({ brief: SAMPLE_BRIEF }), /PROVIDER_UNCONFIGURED/);

    // 2. Injected OpenAI SDK client succeeds & validates StoryPlan
    const openai = createOpenAiCreativeAdapter({
      env: { OPENAI_API_KEY: "sk-secret-test-key-never-log" },
      logger,
      clientFactory: async () => ({
        chat: {
          completions: {
            async create(params) {
              assert.equal(params.max_completion_tokens, 2000);
              return {
                id: "chatcmpl-test-1",
                choices: [{ message: { content: JSON.stringify(SAMPLE_PLAN) } }],
                usage: { prompt_tokens: 180, completion_tokens: 520 }
              };
            }
          }
        }
      })
    });
    const oaRes = await openai.generate({ brief: SAMPLE_BRIEF, maxInputTokens: 4000, maxOutputTokens: 2000 });
    assert.equal(validateStoryPlan(oaRes.rawStructuredJson, { brief: SAMPLE_BRIEF }).valid, true);
    assert.equal(oaRes.usage.inputTokens, 180);

    // 3. Injected Gemini SDK client succeeds & enforces token cap
    const gemini = createGeminiCreativeAdapter({
      env: { GEMINI_API_KEY: "AIzaSySecretKeyNeverLog12345678901234567890" },
      logger,
      clientFactory: async () => ({
        models: {
          async generateContent(params) {
            assert.equal(params.config.maxOutputTokens, 3000);
            return {
              text: JSON.stringify(SAMPLE_PLAN),
              usageMetadata: { promptTokenCount: 160, candidatesTokenCount: 490 }
            };
          }
        }
      })
    });
    const gemRes = await gemini.generate({ brief: SAMPLE_BRIEF, maxInputTokens: 4000, maxOutputTokens: 3000 });
    assert.equal(validateStoryPlan(gemRes.rawStructuredJson, { brief: SAMPLE_BRIEF }).valid, true);
    await assert.rejects(() => gemini.generate({ brief: SAMPLE_BRIEF, maxInputTokens: 10 }), /LOCAL_INPUT_LIMIT_EXCEEDED/);

    // 4. Local Ollama blocks non-loopback endpoints & works on loopback
    const badOllama = createLocalOllamaCreativeAdapter({ baseUrl: "https://remote-evil.example:11434", logger });
    await assert.rejects(() => badOllama.generate({ brief: SAMPLE_BRIEF }), /NON_LOOPBACK_LOCAL_ENDPOINT/);

    const okOllama = createLocalOllamaCreativeAdapter({
      baseUrl: "http://127.0.0.1:11434",
      logger,
      fetchImpl: async (url) => {
        assert.equal(url, "http://127.0.0.1:11434/api/generate");
        return {
          ok: true,
          async json() {
            return { response: JSON.stringify(SAMPLE_PLAN), prompt_eval_count: 140, eval_count: 450 };
          }
        };
      }
    });
    const locRes = await okOllama.generate({ brief: SAMPLE_BRIEF });
    assert.equal(validateStoryPlan(locRes.rawStructuredJson, { brief: SAMPLE_BRIEF }).valid, true);

    // 5. Verify zero API keys leaked into live log file!
    const rawLog = readFileSync(logger.logPath, "utf8");
    assert.equal(rawLog.includes("sk-secret-test-key"), false);
    assert.equal(rawLog.includes("AIzaSySecretKey"), false);
    assert.equal(egress.blockedAttempts.length, 0);
  } finally {
    egress.restore();
    rmSync(dir, { recursive: true, force: true });
  }
});
