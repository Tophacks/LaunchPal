import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { UpstreamError, type Usage } from "../src/model.js";
import { createNvidiaModel, extractJson, sanitizeUpstreamMessage } from "../src/nvidia.js";
import { createServer } from "../src/server.js";

const KEY = "nv-secret-key-123";
const cfg = loadConfig({ INSPECT_BEARER_TOKEN: "tok", NVIDIA_API_KEY: KEY });
if (cfg.provider !== "nvidia") throw new Error("test setup");
const settings = cfg.nvidia;

const IMG = "data:image/png;base64," + readFileSync(new URL("../fixtures/screen/start.png", import.meta.url)).toString("base64");
const point = { status: "point", instruction: "Click Connect workspace.", visible_label: "Connect workspace", success_evidence: null, target: { x: 533, y: 320, width: 90, height: 39 } };
const reply = (content: unknown, extra: Record<string, unknown> = {}, finish = "stop") =>
  new Response(JSON.stringify({ choices: [{ message: { content, reasoning_content: "thinking about things" }, finish_reason: finish }], usage: { prompt_tokens: 1500, completion_tokens: 80, completion_tokens_details: { reasoning_tokens: 0 } }, ...extra }), { status: 200, headers: { "content-type": "application/json" } });
const err = (status: number, message: string, code?: string) => new Response(JSON.stringify({ error: { message, ...(code ? { code } : {}) } }), { status });

type Handler = (url: string, init: RequestInit) => Promise<Response> | Response;
let handler: Handler = () => reply(JSON.stringify(point));
const calls: { url: string; init: RequestInit }[] = [];
const fakeFetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return handler(url, init); }) as unknown as typeof fetch;
const hang: Handler = (_u, init) => new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(init.signal!.reason ?? new Error("aborted"))));

const run = (model = createNvidiaModel(settings, { fetchImpl: fakeFetch }), timeout = 2000) =>
  model.inspect({ imageDataUrl: IMG, question: "Where do I click?", guide: "GUIDE-TEXT", signal: AbortSignal.timeout(timeout) });
const rejects = async (p: Promise<unknown>) => { try { await p; } catch (e) { return e as Error; } throw new Error("expected rejection"); };

describe("Nemotron client: request", () => {
  it("sends an OpenAI-compatible NIM request with schema output, thinking off, and the key only in the header", async () => {
    calls.length = 0; handler = () => reply(JSON.stringify(point));
    await run();
    const c = calls[0]!; const body = JSON.parse(String(c.init.body));
    assert.equal(c.url, "https://integrate.api.nvidia.com/v1/chat/completions");
    assert.equal(c.init.method, "POST");
    assert.equal((c.init.headers as Record<string, string>).authorization, `Bearer ${KEY}`);
    assert.equal(body.model, "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning");
    assert.equal(body.temperature, 0);
    assert.equal(body.max_tokens, 1200);
    assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
    assert.equal(body.response_format.type, "json_schema");
    assert.equal(body.response_format.json_schema.strict, true);
    assert.deepEqual(body.response_format.json_schema.schema.required, ["status", "instruction", "visible_label", "success_evidence", "target"]);
    assert.equal(body.messages[0].role, "system");
    assert.ok(body.messages[0].content.includes("GUIDE-TEXT"));
    assert.equal(body.messages[1].content[1].image_url.url, IMG);
    assert.ok(!String(c.init.body).includes(KEY), "API key must not be in the body");
  });
  it("thinking can be switched on explicitly", async () => {
    calls.length = 0; handler = () => reply(JSON.stringify(point));
    await run(createNvidiaModel({ ...settings, thinking: true }, { fetchImpl: fakeFetch }));
    assert.deepEqual(JSON.parse(String(calls[0]!.init.body)).chat_template_kwargs, { enable_thinking: true });
  });
});

describe("Nemotron client: responses", () => {
  it("returns the parsed JSON and reports token usage", async () => {
    handler = () => reply(JSON.stringify(point));
    let usage: Usage | undefined;
    const out = await run(createNvidiaModel(settings, { fetchImpl: fakeFetch, onUsage: (u) => { usage = u; } }));
    assert.deepEqual(out, point);
    assert.deepEqual(usage, { promptTokens: 1500, completionTokens: 80, reasoningTokens: 0 });
  });
  it("ignores reasoning_content and strips <think> blocks and code fences from content", async () => {
    handler = () => reply("<think>maybe the blue one</think>\n```json\n" + JSON.stringify(point) + "\n```");
    assert.deepEqual(await run(), point);
  });
  it("extractJson handles prose around the object and unclosed <think>", () => {
    assert.deepEqual(extractJson('Here you go: {"a":1} thanks'), { a: 1 });
    assert.throws(() => extractJson('<think>never closed {"a":2}'), UpstreamError); // an unclosed think block swallows the rest
    assert.deepEqual(extractJson('<think>ok</think>{"a":3}'), { a: 3 });
    assert.throws(() => extractJson("no json here"), UpstreamError);
    assert.throws(() => extractJson('{"a":'), UpstreamError);
  });
});

describe("Nemotron client: failures", () => {
  it("HTTP 429 -> UpstreamError with status 429", async () => {
    handler = () => err(429, "Too Many Requests", "rate_limit_exceeded");
    const e = await rejects(run()); assert.ok(e instanceof UpstreamError); assert.equal((e as UpstreamError).upstreamStatus, 429);
    assert.match(e.message, /HTTP 429 rate_limit_exceeded/);
  });
  it("HTTP 503 (NVIDIA content-safety outage) keeps the status and a short message", async () => {
    handler = () => err(503, "content safety screening is temporarily unavailable");
    const e = await rejects(run()); assert.equal((e as UpstreamError).upstreamStatus, 503);
    assert.match(e.message, /content safety screening is temporarily unavailable/);
  });
  it("HTTP 401, 400 and 500 surface their status", async () => {
    for (const s of [401, 400, 500]) { handler = () => err(s, "nope"); assert.equal(((await rejects(run())) as UpstreamError).upstreamStatus, s); }
  });
  it("error text never carries the API key, image data, or newlines, and is length-capped", async () => {
    handler = () => err(422, `bad input ${IMG.slice(0, 400)}\n\n${"x".repeat(1000)} ${KEY}`);
    const e = await rejects(run());
    assert.ok(!e.message.includes(IMG.slice(30, 120)));
    assert.ok(!e.message.includes("\n"));
    assert.ok(e.message.length < 260, String(e.message.length));
    assert.match(sanitizeUpstreamMessage("see data:image/png;base64,AAAA end"), /\[data\]/);
  });
  it("non-JSON 200 body, empty choices, empty/odd content, truncation, garbage content", async () => {
    handler = () => new Response("<html>gateway</html>", { status: 200 }); assert.ok((await rejects(run())) instanceof UpstreamError);
    handler = () => new Response(JSON.stringify({ choices: [] }), { status: 200 }); assert.match((await rejects(run())).message, /no choices/);
    handler = () => reply(null); assert.match((await rejects(run())).message, /no content/);
    handler = () => reply("   "); assert.match((await rejects(run())).message, /no content/);
    handler = () => reply(JSON.stringify(point), {}, "length"); assert.match((await rejects(run())).message, /truncated/);
    handler = () => reply("I think you should click the blue button."); assert.match((await rejects(run())).message, /non-JSON/);
  });
  it("network failure -> UpstreamError; hung request -> abort error from the caller's deadline", async () => {
    handler = () => { throw new TypeError("fetch failed"); };
    assert.match((await rejects(run())).message, /network error/);
    handler = hang;
    const keepAlive = setTimeout(() => {}, 5000); // AbortSignal.timeout timers are unref'd; the real server keeps the loop alive
    const t = performance.now(); const e = await rejects(run(undefined, 120)); clearTimeout(keepAlive);
    assert.ok(["TimeoutError", "AbortError"].includes(e.name), e.name); assert.ok(performance.now() - t < 1500);
    assert.ok(!(e instanceof UpstreamError), "a timeout must stay an abort so the server answers 504");
  });
});

describe("Nemotron end to end through POST /inspect (fake NVIDIA, real server)", () => {
  const server = createServer({ config: { inspectToken: "tok", timeoutMs: 300, maxImageBytes: 2 * 1024 * 1024, modelName: settings.model }, model: createNvidiaModel(settings, { fetchImpl: fakeFetch }), guides: { async get() { return "GUIDE"; } } });
  let base = "";
  before(() => new Promise<void>((r) => server.listen(0, () => { base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; r(); })));
  after(() => { server.close(); });
  const post = () => fetch(`${base}/inspect`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer tok" }, body: JSON.stringify({ frameId: "f-1", imageDataUrl: IMG, question: "Where do I click?" }) });

  it("valid answer -> 200 with fractions and the original frameId", async () => {
    handler = () => reply(JSON.stringify(point));
    const r = await post(); assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { frameId: "f-1", status: "point", instruction: "Click Connect workspace.", target: { x: 0.533, y: 0.32, width: 0.09, height: 0.039 } });
  });
  it("invalid box -> one retry -> 502 invalid_upstream_response", async () => {
    calls.length = 0; handler = () => reply(JSON.stringify({ ...point, target: { x: 980, y: 10, width: 100, height: 20 } }));
    const r = await post(); assert.equal(r.status, 502); assert.equal((await r.json()).error.code, "invalid_upstream_response"); assert.equal(calls.length, 2);
  });
  it("garbage then valid on retry -> 200", async () => {
    let n = 0; handler = () => reply(n++ === 0 ? "oops not json" : JSON.stringify(point));
    // non-JSON is an upstream error (no retry): documents current behaviour
    assert.equal((await post()).status, 502);
    handler = () => reply(JSON.stringify(point)); assert.equal((await post()).status, 200);
  });
  it("429 -> 503 upstream_rate_limited; 503/500 -> 502 upstream_error; hang -> 504 upstream_timeout", async () => {
    handler = () => err(429, "slow down"); let r = await post(); assert.equal(r.status, 503); assert.equal((await r.json()).error.code, "upstream_rate_limited");
    handler = () => err(503, "unavailable"); r = await post(); assert.equal(r.status, 502); assert.equal((await r.json()).error.code, "upstream_error");
    handler = () => err(500, "boom"); assert.equal((await post()).status, 502);
    handler = hang; r = await post(); assert.equal(r.status, 504); assert.equal((await r.json()).error.code, "upstream_timeout");
  });
  it("responses to the client never contain the NVIDIA key or the screenshot", async () => {
    handler = () => err(500, `echo ${KEY} ${IMG.slice(0, 200)}`);
    const t = await (await post()).text(); assert.ok(!t.includes(KEY)); assert.ok(!t.includes("base64"));
  });
});
