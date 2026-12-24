import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_NVIDIA_MODEL, loadConfig } from "../src/config.js";
import { createModel } from "../src/providers.js";

const base = { INSPECT_BEARER_TOKEN: "tok" };

describe("loadConfig provider selection", () => {
  it("defaults to NVIDIA Nemotron", () => {
    const c = loadConfig({ ...base, NVIDIA_API_KEY: "nv-secret" });
    assert.equal(c.provider, "nvidia");
    assert.equal(c.modelName, DEFAULT_NVIDIA_MODEL);
    assert.equal(c.modelName, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
    assert.ok(c.provider === "nvidia" && c.nvidia.baseUrl === "https://integrate.api.nvidia.com/v1");
  });
  it("thinking is off by default and only enabled by NVIDIA_THINKING=on", () => {
    const off = loadConfig({ ...base, NVIDIA_API_KEY: "k" });
    const on = loadConfig({ ...base, NVIDIA_API_KEY: "k", NVIDIA_THINKING: "on" });
    assert.ok(off.provider === "nvidia" && off.nvidia.thinking === false);
    assert.ok(on.provider === "nvidia" && on.nvidia.thinking === true);
  });
  it("OpenAI is used only when explicitly selected", () => {
    const c = loadConfig({ ...base, INFERENCE_PROVIDER: "openai", OPENAI_API_KEY: "sk-x" });
    assert.equal(c.provider, "openai");
    assert.equal(c.modelName, "gpt-5.4");
    assert.ok(c.provider === "openai" && c.openai.reasoningEffort === "low");
  });
  it("an OpenAI key alone does NOT switch the provider (no silent fallback)", () => {
    assert.throws(() => loadConfig({ ...base, OPENAI_API_KEY: "sk-x" }), /NVIDIA_API_KEY/);
  });
  it("provider names are case/space tolerant; unknown values are rejected", () => {
    assert.equal(loadConfig({ ...base, INFERENCE_PROVIDER: " OpenAI ", OPENAI_API_KEY: "k" }).provider, "openai");
    assert.throws(() => loadConfig({ ...base, INFERENCE_PROVIDER: "gemini", NVIDIA_API_KEY: "k" }), /Invalid INFERENCE_PROVIDER.*nvidia, openai/);
  });
  it("missing-variable errors name the variables, never values, and hint at the OpenAI switch", () => {
    try {
      loadConfig({ NVIDIA_API_KEY: "" });
      assert.fail("should throw");
    } catch (e) {
      const m = (e as Error).message;
      assert.match(m, /INSPECT_BEARER_TOKEN, NVIDIA_API_KEY/);
      assert.match(m, /INFERENCE_PROVIDER=openai/);
    }
    try {
      loadConfig({ ...base, NVIDIA_API_KEY: "" });
    } catch (e) {
      assert.ok(!(e as Error).message.includes("tok"));
    }
  });
  it("timeout: INFERENCE_TIMEOUT_MS, then legacy OPENAI_TIMEOUT_MS, then 12 s; junk falls back", () => {
    const k = { ...base, NVIDIA_API_KEY: "k" };
    assert.equal(loadConfig(k).timeoutMs, 12000);
    assert.equal(loadConfig({ ...k, OPENAI_TIMEOUT_MS: "9000" }).timeoutMs, 9000);
    assert.equal(loadConfig({ ...k, OPENAI_TIMEOUT_MS: "9000", INFERENCE_TIMEOUT_MS: "7000" }).timeoutMs, 7000);
    assert.equal(loadConfig({ ...k, INFERENCE_TIMEOUT_MS: "abc" }).timeoutMs, 12000);
    assert.equal(loadConfig({ ...k, INFERENCE_TIMEOUT_MS: "-5" }).timeoutMs, 12000);
  });
  it("NVIDIA_BASE_URL trailing slashes are trimmed; a provider override builds the other provider", () => {
    const c = loadConfig({ ...base, NVIDIA_API_KEY: "k", NVIDIA_BASE_URL: "http://localhost:8000/v1//" });
    assert.ok(c.provider === "nvidia" && c.nvidia.baseUrl === "http://localhost:8000/v1");
    const o = loadConfig({ ...base, OPENAI_API_KEY: "k" }, "openai");
    assert.equal(o.provider, "openai");
  });
});

describe("createModel", () => {
  it("returns a client for each provider without making network calls", () => {
    assert.equal(typeof createModel(loadConfig({ ...base, NVIDIA_API_KEY: "k" })).inspect, "function");
    assert.equal(typeof createModel(loadConfig({ ...base, INFERENCE_PROVIDER: "openai", OPENAI_API_KEY: "k" })).inspect, "function");
  });
});
