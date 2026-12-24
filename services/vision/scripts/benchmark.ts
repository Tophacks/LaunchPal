// Benchmarks inference providers on the full-screen fixtures through the real service pipeline
// (image validation -> model call -> schema validation -> retry -> timeout), using LIVE model calls.
//
//   NVIDIA_API_KEY=... OPENAI_API_KEY=... npm run benchmark -- --providers nvidia,openai --runs 3 --out benchmarks/nvidia-vs-gpt54.md
//
// Options: --providers a,b (default nvidia,openai)  --runs N (default 3)  --set screen|window (default screen)
//          --gap-ms N (pause between calls, for rate limits)  --timeout-ms N (override INFERENCE_TIMEOUT_MS)  --out FILE
// Cost: pass USD-per-million-token prices, e.g. NVIDIA_PRICE_IN_PER_M / NVIDIA_PRICE_OUT_PER_M and
//       OPENAI_PRICE_IN_PER_M / OPENAI_PRICE_OUT_PER_M. Prices are never guessed: without them cost is reported as not computed.
// A provider whose API key is missing is skipped and reported as skipped. Screenshots are sent to the provider only.
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROVIDERS, loadConfig, type Provider } from "../src/config.js";
import { HttpError } from "../src/errors.js";
import { fileGuideStore } from "../src/guides.js";
import { inspect } from "../src/inspect.js";
import type { Usage } from "../src/model.js";
import { createModel } from "../src/providers.js";
import { IOU_PASS, expectedFor, iou, renderMarkdown, summarize, type Box, type Call } from "./bench-lib.js";

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : fallback;
};
const providers = (arg("providers", "nvidia,openai") as string).split(",").map((s) => s.trim()) as Provider[];
for (const p of providers) if (!PROVIDERS.includes(p)) throw new Error(`Unknown provider "${p}". Use: ${PROVIDERS.join(", ")}`);
const runs = Math.max(1, Number(arg("runs", "3")));
const setName = arg("set", "screen") as "screen" | "window";
const gapMs = Number(arg("gap-ms", "0"));
const timeoutOverride = arg("timeout-ms") ? Number(arg("timeout-ms")) : undefined;
const outFile = arg("out");

const SETS = {
  screen: { dir: "fixtures/screen", names: ["start", "blocked", "success", "loading", "offscreen", "behind", "unrelated"] },
  window: { dir: "fixtures", names: ["start", "blocked", "success", "loading", "cropped", "unrelated"] },
} as const;
const set = SETS[setName];
if (!set) throw new Error("--set must be screen or window");
const truth = JSON.parse(readFileSync(`${set.dir}/truth.json`, "utf8")) as Record<string, Box>;

// The desktop helper sends JPEG (long edge <= 1920, <= 2 MB), so benchmark with JPEG q85 like the helper does.
async function toJpegDataUrls(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: any }; // Playwright is installed globally in the dev sandbox, not a project dependency
    const browser = await chromium.launch();
    const page = await browser.newPage();
    for (const n of set.names) {
      const png = "data:image/png;base64," + readFileSync(`${set.dir}/${n}.png`).toString("base64");
      out[n] = await page.evaluate(async (src: string) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const c = document.createElement("canvas");
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        c.getContext("2d")!.drawImage(img, 0, 0);
        return c.toDataURL("image/jpeg", 0.85);
      }, png);
    }
    await browser.close();
  } catch (e) {
    console.error("Could not encode JPEG with Chromium; falling back to PNG fixtures:", (e as Error).message.slice(0, 120));
    for (const n of set.names) out[n] = "data:image/png;base64," + readFileSync(`${set.dir}/${n}.png`).toString("base64");
  }
  return out;
}

const guides = fileGuideStore("guide");
const images = await toJpegDataUrls();
const envPrices = (p: Provider) => ({
  inPerM: process.env[`${p.toUpperCase()}_PRICE_IN_PER_M`] ? Number(process.env[`${p.toUpperCase()}_PRICE_IN_PER_M`]) : undefined,
  outPerM: process.env[`${p.toUpperCase()}_PRICE_OUT_PER_M`] ? Number(process.env[`${p.toUpperCase()}_PRICE_OUT_PER_M`]) : undefined,
});

const allCalls: Call[] = [];
const summaries = [];
const skipped: Record<string, string> = {};

for (const provider of providers) {
  let cfg;
  try {
    cfg = loadConfig({ ...process.env, INSPECT_BEARER_TOKEN: "benchmark" }, provider);
  } catch (e) {
    skipped[provider] = (e as Error).message;
    console.error(`skipping ${provider}: ${(e as Error).message}`);
    continue;
  }
  const timeoutMs = timeoutOverride ?? cfg.timeoutMs;
  let acc: Usage = {};
  const add = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));
  const model = createModel(cfg, {
    onUsage: (u) => {
      acc = { promptTokens: add(acc.promptTokens, u.promptTokens), completionTokens: add(acc.completionTokens, u.completionTokens), reasoningTokens: add(acc.reasoningTokens, u.reasoningTokens) };
    },
  });
  const calls: Call[] = [];
  console.error(`== ${provider} ${cfg.modelName} (timeout ${timeoutMs} ms, ${runs} runs x ${set.names.length} fixtures)`);
  for (let run = 0; run < runs; run++) {
    for (const fixture of set.names) {
      if (gapMs && calls.length) await new Promise((r) => setTimeout(r, gapMs));
      acc = {};
      const expected = expectedFor(fixture);
      const question = (run + calls.length) % 2 ? "What is the next step?" : "Where do I click?";
      const t0 = performance.now();
      const rec: Call = { provider, model: cfg.modelName, fixture, run, expected, status: null, correct: false, ms: 0 };
      try {
        const out = await inspect({ frameId: `${provider}-${fixture}-${run}`, imageDataUrl: images[fixture]!, question }, { model, guides, timeoutMs, maxImageBytes: cfg.maxImageBytes });
        rec.ms = performance.now() - t0;
        rec.status = out.status;
        if (out.status === "point" && truth[fixture]) rec.iou = iou(out.target, truth[fixture]!);
        rec.correct = out.status === expected && (expected !== "point" || (rec.iou ?? 0) >= IOU_PASS);
      } catch (e) {
        rec.ms = performance.now() - t0;
        rec.errorCode = e instanceof HttpError ? e.code : "error";
      }
      rec.promptTokens = acc.promptTokens;
      rec.completionTokens = acc.completionTokens;
      rec.reasoningTokens = acc.reasoningTokens;
      calls.push(rec);
      console.error(`  ${fixture.padEnd(9)} run ${run}: ${rec.status ?? "FAIL " + rec.errorCode} ${rec.iou !== undefined ? "IoU " + rec.iou.toFixed(2) : ""} ${Math.round(rec.ms)} ms ${rec.correct ? "ok" : "WRONG"}`);
    }
  }
  allCalls.push(...calls);
  summaries.push(summarize(calls, envPrices(provider)));
}

const md = renderMarkdown(summaries, { date: new Date().toISOString().slice(0, 10), set: setName, runs, skipped });
console.log(md);
if (outFile) {
  mkdirSync(path.dirname(outFile), { recursive: true });
  writeFileSync(outFile, md);
  writeFileSync(outFile.replace(/\.md$/, "") + ".calls.json", JSON.stringify(allCalls, null, 2) + "\n"); // no image data, no keys
  console.error(`wrote ${outFile}`);
}
