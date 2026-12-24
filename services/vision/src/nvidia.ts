import type { NvidiaSettings } from "./config.js";
import { UpstreamError, type ModelClient, type UsageHook } from "./model.js";
import { systemPrompt, userText } from "./prompt.js";
import { MODEL_JSON_SCHEMA } from "./schema.js";

/**
 * NVIDIA NIM (OpenAI-compatible chat completions) client for Nemotron.
 *
 * Behaviour verified against the live API (text requests):
 *  - `response_format: json_schema` (strict) returns schema-exact JSON; `nvext.guided_json` is rejected (HTTP 400).
 *  - `chat_template_kwargs.enable_thinking=false` removes reasoning (0 reasoning tokens, ~1.5 s). With thinking on, a
 *    trivial call spends ~1000 reasoning tokens (10-20 s).
 *  - Reasoning, when on, arrives in `message.reasoning_content`; `message.content` holds the answer.
 * Not verified live at the time of writing: image inputs (see docs/handoff notes and README "Validation status").
 */

const MAX_ERROR_CHARS = 140;

/** Makes an upstream error message safe to surface: no data URLs, no newlines, bounded length. */
export function sanitizeUpstreamMessage(msg: unknown, secret?: string): string {
  let t = String(msg ?? "");
  if (secret) t = t.split(secret).join("[redacted]"); // never pass our own key back out, even if upstream echoes it
  return t
    .replace(/data:[^\s"')]+/gi, "[data]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_ERROR_CHARS);
}

/** Pulls the JSON object out of a model reply: tolerates <think> blocks and markdown fences. */
export function extractJson(content: string): unknown {
  let t = content.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/<think>[\s\S]*$/i, "");
  t = t.replace(/^\s*```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a !== -1 && b > a) {
      try {
        return JSON.parse(t.slice(a, b + 1));
      } catch {
        /* fall through */
      }
    }
    throw new UpstreamError("Model returned non-JSON output.");
  }
}

interface ChatCompletion {
  choices?: { message?: { content?: unknown }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
}

/** The chat-completions request body. `imageDataUrl` is omitted only by the live smoke test's text-only check. */
export function buildNvidiaRequest(s: NvidiaSettings, args: { guide: string; question: string; imageDataUrl?: string }) {
  const userContent: Record<string, unknown>[] = [{ type: "text", text: userText(args.question) }];
  if (args.imageDataUrl) userContent.push({ type: "image_url", image_url: { url: args.imageDataUrl } });
  return {
    model: s.model,
    temperature: 0,
    max_tokens: s.maxTokens,
    messages: [
      { role: "system", content: systemPrompt(args.guide) },
      { role: "user", content: userContent },
    ],
    response_format: { type: "json_schema", json_schema: { name: "inspection", strict: true, schema: MODEL_JSON_SCHEMA } },
    chat_template_kwargs: { enable_thinking: s.thinking },
  };
}

export function createNvidiaModel(
  s: NvidiaSettings,
  opts: { fetchImpl?: typeof fetch; onUsage?: UsageHook } = {},
): ModelClient {
  const doFetch = opts.fetchImpl ?? fetch;
  return {
    async inspect({ imageDataUrl, question, guide, signal }) {
      const body = buildNvidiaRequest(s, { guide, question, imageDataUrl });

      let res: Response;
      try {
        res = await doFetch(`${s.baseUrl}/chat/completions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${s.apiKey}` },
          body: JSON.stringify(body),
          signal,
        });
      } catch (e) {
        if (signal.aborted) throw e; // inspect() turns this into a 504 timeout
        throw new UpstreamError("NVIDIA request failed (network error).");
      }

      let raw: string;
      try {
        raw = await res.text();
      } catch (e) {
        if (signal.aborted) throw e;
        throw new UpstreamError("NVIDIA response could not be read.", res.status);
      }

      let json: (ChatCompletion & { error?: { message?: unknown; code?: unknown; type?: unknown } }) | undefined;
      try {
        json = JSON.parse(raw);
      } catch {
        json = undefined;
      }

      if (!res.ok) {
        const e = json?.error;
        const code = typeof e?.code === "string" || typeof e?.type === "string" ? ` ${String(e?.code ?? e?.type).slice(0, 40)}` : "";
        const detail = e?.message ? `: ${sanitizeUpstreamMessage(e.message, s.apiKey)}` : "";
        throw new UpstreamError(`NVIDIA request failed (HTTP ${res.status}${code})${detail}`, res.status);
      }
      if (!json) throw new UpstreamError("NVIDIA returned a non-JSON response.", res.status);

      const u = json.usage;
      if (opts.onUsage && u) {
        opts.onUsage({
          promptTokens: u.prompt_tokens,
          completionTokens: u.completion_tokens,
          reasoningTokens: u.completion_tokens_details?.reasoning_tokens,
        });
      }

      const choice = json.choices?.[0];
      if (!choice) throw new UpstreamError("NVIDIA returned no choices.");
      if (choice.finish_reason === "length") throw new UpstreamError("Model output was truncated (raise NVIDIA_MAX_TOKENS).");
      const content = choice.message?.content;
      if (typeof content !== "string" || !content.trim()) throw new UpstreamError("Model returned no content.");
      return extractJson(content);
    },
  };
}
