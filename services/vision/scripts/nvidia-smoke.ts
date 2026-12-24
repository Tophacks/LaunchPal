// Live smoke test of the NVIDIA Nemotron integration. Every check is a real call to the NVIDIA NIM API.
//
//   NVIDIA_API_KEY=nvapi-... npm run smoke:nvidia
//   npm run smoke:nvidia -- --skip-image     text-side checks only
//   npm run smoke:nvidia -- --image-only     only the screenshot check; exit 0 when it passes (used by the watcher)
//
// Exit code 0 only if every executed check passed. A failing image check is reported honestly; nothing is mocked.
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config.js";
import { UpstreamError } from "../src/model.js";
import { buildNvidiaRequest, createNvidiaModel } from "../src/nvidia.js";
import { validateModelOutput } from "../src/schema.js";
import { IOU_PASS, iou, type Box } from "./bench-lib.js";
import { toJpegDataUrls } from "./jpeg.js";

const imageOnly = process.argv.includes("--image-only");
const skipImage = process.argv.includes("--skip-image");
const IMAGE_TIMEOUT_MS = Number(process.env.SMOKE_IMAGE_TIMEOUT_MS ?? 45000);

const cfg = loadConfig({ ...process.env, INSPECT_BEARER_TOKEN: "smoke" }, "nvidia");
if (cfg.provider !== "nvidia") throw new Error("unreachable");
const s = cfg.nvidia;
const guide = readFileSync("guide/acme-sync.md", "utf8");
const truth = JSON.parse(readFileSync("fixtures/screen/truth.json", "utf8")) as Record<string, Box>;

type Result = { name: string; ok: boolean; detail: string; ms?: number };
const results: Result[] = [];
async function check(name: string, fn: () => Promise<string>) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail, ms: Math.round(performance.now() - t0) });
  } catch (e) {
    results.push({ name, ok: false, detail: (e as Error).message.slice(0, 200), ms: Math.round(performance.now() - t0) });
  }
}

const post = (body: unknown, signal: AbortSignal) =>
  fetch(`${s.baseUrl}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${s.apiKey}` }, body: JSON.stringify(body), signal });

if (!imageOnly) {
  await check("model is in the NVIDIA catalog", async () => {
    const r = await fetch(`${s.baseUrl}/models`, { headers: { authorization: `Bearer ${s.apiKey}` }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const ids = ((await r.json()) as { data: { id: string }[] }).data.map((m) => m.id);
    if (!ids.includes(s.model)) throw new Error(`${s.model} not listed`);
    return `${s.model} listed (${ids.length} models)`;
  });

  await check("text request returns schema-valid JSON, thinking off, fast", async () => {
    const t0 = performance.now();
    const r = await post(buildNvidiaRequest(s, { guide, question: "Where do I click?" }), AbortSignal.timeout(30000));
    const ms = performance.now() - t0;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = (await r.json()) as { choices: { message: { content: string } }[]; usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } } };
    const out = validateModelOutput(JSON.parse(j.choices[0]!.message.content), "smoke"); // throws if the contract is violated
    const reasoning = j.usage?.completion_tokens_details?.reasoning_tokens ?? 0;
    if (!s.thinking && reasoning !== 0) throw new Error(`thinking off but ${reasoning} reasoning tokens`);
    if (ms > 6000) throw new Error(`too slow for the 15 s proxy budget: ${Math.round(ms)} ms`);
    return `status=${out.status}, ${Math.round(ms)} ms, ${j.usage?.completion_tokens} completion tokens, ${reasoning} reasoning tokens`;
  });

  await check("caller deadline aborts a live request (maps to 504 in the service)", async () => {
    const model = createNvidiaModel(s);
    try {
      await model.inspect({ imageDataUrl: "data:image/png;base64,AAAA", question: "x", guide, signal: AbortSignal.timeout(1) });
    } catch (e) {
      if (e instanceof UpstreamError) throw new Error(`expected an abort, got UpstreamError: ${e.message}`);
      if (["TimeoutError", "AbortError"].includes((e as Error).name)) return "aborted as expected";
      throw e;
    }
    throw new Error("request unexpectedly completed in 1 ms");
  });
}

let imagePathUp = true;
if (!skipImage) {
  const images = await toJpegDataUrls("fixtures/screen", ["start", "success", "behind"]);
  const model = createNvidiaModel(s);
  const run = async (fixture: string) => {
    const raw = await model.inspect({ imageDataUrl: images[fixture]!, question: "Where do I click?", guide, signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    return validateModelOutput(raw, "smoke");
  };

  await check("screenshot: start screen -> point at Connect workspace, box IoU >= 0.6", async () => {
    const out = await run("start");
    if (out.status !== "point") throw new Error(`expected point, got ${out.status}`);
    const v = iou(out.target, truth.start!);
    if (v < IOU_PASS) throw new Error(`box IoU ${v.toFixed(2)} < ${IOU_PASS}`);
    return `"${out.instruction}" IoU ${v.toFixed(2)}`;
  });
  imagePathUp = results[results.length - 1]!.ok || !/Timeout|Abort|HTTP 50|HTTP 429/i.test(results[results.length - 1]!.detail);

  if (!imageOnly && imagePathUp) {
    await check("screenshot: success screen -> done, no box", async () => {
      const out = await run("success");
      if (out.status !== "done" || out.target !== null) throw new Error(`expected done/null, got ${out.status}`);
      return `"${out.instruction}"`;
    });
    await check("screenshot: window hidden -> unclear, no box", async () => {
      const out = await run("behind");
      if (out.status !== "unclear" || out.target !== null) throw new Error(`expected unclear/null, got ${out.status}`);
      return `"${out.instruction}"`;
    });
  } else if (!imageOnly) {
    results.push({ name: "screenshot: success / hidden-window checks", ok: false, detail: "skipped: the image path is unavailable (see the first screenshot check)" });
  }
}

if (!imageOnly || process.env.SMOKE_VERBOSE) {
  console.log(`\nNVIDIA Nemotron live smoke test: ${s.model}\n`);
  for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ms !== undefined ? ` (${r.ms} ms)` : ""}\n      ${r.detail}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed${failed ? `, ${failed} FAILED` : ""}.`);
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
