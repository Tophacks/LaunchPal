// Pure helpers for scripts/benchmark.ts (unit-tested in test/bench.test.ts). No network, no secrets.
export type Box = { x: number; y: number; width: number; height: number };
export type Status = "point" | "unclear" | "done";

export interface Call {
  provider: string;
  model: string;
  fixture: string;
  run: number;
  expected: Status;
  /** null when the call failed (no valid answer). */
  status: Status | null;
  /** point calls only: IoU of the returned box vs the DOM ground truth. */
  iou?: number;
  /** status matched and, for point, IoU >= IOU_PASS. */
  correct: boolean;
  ms: number;
  /** Sum over all model attempts of this call (the service retries once on invalid output). */
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
  /** HttpError code (e.g. upstream_timeout) when the call failed. */
  errorCode?: string;
}

export const IOU_PASS = 0.6;

export function expectedFor(fixture: string): Status {
  if (fixture === "start" || fixture === "blocked") return "point";
  if (fixture === "success") return "done";
  return "unclear";
}

export function iou(a: Box, b: Box): number {
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const inter = w * h;
  return inter / (a.width * a.height + b.width * b.height - inter);
}

/** Nearest-rank percentile of an ascending-sorted array. */
export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))]!;
}

export interface Prices {
  /** USD per million prompt tokens / completion tokens (completion includes reasoning tokens). */
  inPerM?: number;
  outPerM?: number;
}

export interface Summary {
  provider: string;
  model: string;
  n: number;
  correct: number;
  accuracy: number;
  failures: Record<string, number>;
  wrongStatus: number;
  pointN: number;
  iouMean?: number;
  iouMin?: number;
  /** latency of calls that returned an answer (failures excluded: they are counted in `failures`). */
  msP50?: number;
  msP90?: number;
  msMax?: number;
  msMean?: number;
  tokens: { prompt?: number; completion?: number; reasoning?: number };
  /** USD per call; undefined when prices or token counts are unknown. */
  costPerCall?: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);

export function summarize(calls: Call[], prices: Prices = {}): Summary {
  const first = calls[0];
  const answered = calls.filter((c) => c.status !== null);
  const failures: Record<string, number> = {};
  for (const c of calls) if (c.status === null) failures[c.errorCode ?? "error"] = (failures[c.errorCode ?? "error"] ?? 0) + 1;
  const ious = calls.flatMap((c) => (c.iou !== undefined ? [c.iou] : []));
  const lat = answered.map((c) => c.ms).sort((a, b) => a - b);
  const tok = (k: "promptTokens" | "completionTokens" | "reasoningTokens") => mean(calls.flatMap((c) => (c[k] !== undefined ? [c[k]!] : [])));
  const tokens = { prompt: tok("promptTokens"), completion: tok("completionTokens"), reasoning: tok("reasoningTokens") };
  const costPerCall =
    prices.inPerM !== undefined && prices.outPerM !== undefined && tokens.prompt !== undefined && tokens.completion !== undefined
      ? (tokens.prompt * prices.inPerM + tokens.completion * prices.outPerM) / 1e6
      : undefined;
  return {
    provider: first?.provider ?? "",
    model: first?.model ?? "",
    n: calls.length,
    correct: calls.filter((c) => c.correct).length,
    accuracy: calls.length ? calls.filter((c) => c.correct).length / calls.length : 0,
    failures,
    wrongStatus: answered.filter((c) => c.status !== c.expected).length,
    pointN: calls.filter((c) => c.expected === "point").length,
    iouMean: mean(ious),
    iouMin: ious.length ? Math.min(...ious) : undefined,
    msP50: lat.length ? percentile(lat, 50) : undefined,
    msP90: lat.length ? percentile(lat, 90) : undefined,
    msMax: lat.length ? lat[lat.length - 1] : undefined,
    msMean: mean(lat),
    tokens,
    costPerCall,
  };
}

const f = (n: number | undefined, d = 2) => (n === undefined || Number.isNaN(n) ? "n/a" : n.toFixed(d));
const ms = (n: number | undefined) => (n === undefined ? "n/a" : `${Math.round(n)} ms`);
const usd = (n: number | undefined) => (n === undefined ? "not computed (prices not provided)" : `$${n.toFixed(5)}`);

export function renderMarkdown(summaries: Summary[], meta: { date: string; set: string; runs: number; skipped?: Record<string, string> }): string {
  const rows = (label: string, get: (s: Summary) => string) => `| ${label} | ${summaries.map(get).join(" | ")} |`;
  const lines = [
    `# Benchmark: ${summaries.map((s) => s.provider).join(" vs ")}`,
    "",
    `Live model calls, in-process service pipeline (validation, retry, timeout), ${meta.date}. Fixture set \`${meta.set}\` x ${meta.runs} runs.`,
    "Pass = expected status, and for a point answer, box IoU >= 0.6 against the DOM ground truth of the intended control.",
    "",
    `| | ${summaries.map((s) => `${s.provider} (${s.model})`).join(" | ")} |`,
    `|---|${summaries.map(() => "---").join("|")}|`,
    rows("Calls", (s) => String(s.n)),
    rows("Correct", (s) => `${s.correct}/${s.n} (${f(s.accuracy * 100, 1)}%)`),
    rows("Wrong status", (s) => String(s.wrongStatus)),
    rows("Failed calls (by code)", (s) => (Object.keys(s.failures).length ? Object.entries(s.failures).map(([k, v]) => `${k} x${v}`).join(", ") : "0")),
    rows("Box IoU mean / min", (s) => `${f(s.iouMean)} / ${f(s.iouMin)}`),
    rows("Latency p50 / p90 / max", (s) => `${ms(s.msP50)} / ${ms(s.msP90)} / ${ms(s.msMax)}`),
    rows("Tokens per call: prompt / completion / reasoning", (s) => `${f(s.tokens.prompt, 0)} / ${f(s.tokens.completion, 0)} / ${f(s.tokens.reasoning, 0)}`),
    rows("Cost per call (USD)", (s) => usd(s.costPerCall)),
    rows("Cost per 1,000 calls (USD)", (s) => (s.costPerCall === undefined ? "not computed" : `$${(s.costPerCall * 1000).toFixed(2)}`)),
  ];
  for (const [p, why] of Object.entries(meta.skipped ?? {})) lines.push("", `**${p} was not run:** ${why}`);
  return lines.join("\n") + "\n";
}
