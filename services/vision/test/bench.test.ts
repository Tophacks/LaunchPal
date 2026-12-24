import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { expectedFor, iou, percentile, renderMarkdown, summarize, type Call } from "../scripts/bench-lib.js";

const call = (o: Partial<Call>): Call => ({ provider: "p", model: "m", fixture: "start", run: 0, expected: "point", status: "point", correct: true, ms: 1000, ...o });

describe("bench-lib", () => {
  it("iou: identical = 1, disjoint = 0, half overlap", () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    assert.equal(iou(a, a), 1);
    assert.equal(iou(a, { x: 20, y: 20, width: 5, height: 5 }), 0);
    assert.ok(Math.abs(iou(a, { x: 5, y: 0, width: 10, height: 10 }) - 1 / 3) < 1e-9);
  });
  it("percentile: nearest rank", () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    assert.equal(percentile(xs, 50), 5);
    assert.equal(percentile(xs, 90), 9);
    assert.equal(percentile(xs, 100), 10);
    assert.ok(Number.isNaN(percentile([], 50)));
  });
  it("expectedFor matches the fixture meaning", () => {
    assert.deepEqual(["start", "blocked", "success", "loading", "behind"].map(expectedFor), ["point", "point", "done", "unclear", "unclear"]);
  });
  it("summarize: accuracy, failures by code, wrong status, IoU, latency excludes failures, tokens, cost", () => {
    const calls = [
      call({ iou: 0.9, ms: 1000, promptTokens: 1000, completionTokens: 100, reasoningTokens: 0 }),
      call({ iou: 0.5, correct: false, ms: 3000, promptTokens: 1000, completionTokens: 300, reasoningTokens: 200 }),
      call({ fixture: "behind", expected: "unclear", status: "point", correct: false, ms: 2000 }),
      call({ status: null, correct: false, ms: 12000, errorCode: "upstream_timeout" }),
    ];
    const s = summarize(calls, { inPerM: 2, outPerM: 8 });
    assert.equal(s.n, 4);
    assert.equal(s.correct, 1);
    assert.equal(s.accuracy, 0.25);
    assert.deepEqual(s.failures, { upstream_timeout: 1 });
    assert.equal(s.wrongStatus, 1);
    assert.ok(Math.abs(s.iouMean! - 0.7) < 1e-9);
    assert.equal(s.iouMin, 0.5);
    assert.equal(s.msMax, 3000, "the 12 s timeout is a failure, not a latency sample");
    assert.equal(s.tokens.prompt, 1000);
    assert.equal(s.tokens.completion, 200);
    assert.equal(s.tokens.reasoning, 100);
    assert.ok(Math.abs(s.costPerCall! - (1000 * 2 + 200 * 8) / 1e6) < 1e-12);
  });
  it("cost is NOT invented when prices or tokens are missing", () => {
    assert.equal(summarize([call({ promptTokens: 10, completionTokens: 5 })]).costPerCall, undefined);
    assert.equal(summarize([call({})], { inPerM: 1, outPerM: 1 }).costPerCall, undefined);
  });
  it("renderMarkdown lists both providers, skipped providers and honest cost text", () => {
    const md = renderMarkdown([summarize([call({ provider: "nvidia", model: "n" })]), summarize([call({ provider: "openai", model: "o" })])], { date: "2026-12-24", set: "screen", runs: 1, skipped: { x: "no key" } });
    assert.match(md, /nvidia vs openai/);
    assert.match(md, /not computed \(prices not provided\)/);
    assert.match(md, /x was not run:\*\* no key/);
  });
});
