import OpenAI from "openai";
import type { OpenAISettings } from "./config.js";
import { MODEL_JSON_SCHEMA } from "./schema.js";
import { systemPrompt, userText } from "./prompt.js";

export interface ModelClient {
  /** Returns the raw parsed JSON produced by the model. Must throw on timeout (AbortError) or transport errors. */
  inspect(args: { imageDataUrl: string; question: string; guide: string; signal: AbortSignal }): Promise<unknown>;
}

export class UpstreamError extends Error {
  constructor(message: string, public upstreamStatus?: number) {
    super(message);
  }
}

/** Token counts of one model call, for cost measurement. Never contains image data. */
export interface Usage {
  promptTokens?: number;
  completionTokens?: number;
  reasoningTokens?: number;
}
export type UsageHook = (usage: Usage) => void;

export function createOpenAIModel(s: OpenAISettings, opts: { onUsage?: UsageHook } = {}): ModelClient {
  const client = new OpenAI({ apiKey: s.apiKey, maxRetries: 0 });
  return {
    async inspect({ imageDataUrl, question, guide, signal }) {
      let text: string;
      try {
        const res = await client.responses.create(
          {
            model: s.model,
            store: false, // do not retain screenshots at OpenAI
            instructions: systemPrompt(guide),
            input: [
              {
                role: "user",
                content: [
                  { type: "input_text", text: userText(question) },
                  { type: "input_image", image_url: imageDataUrl, detail: "high" },
                ],
              },
            ],
            text: { format: { type: "json_schema", name: "inspection", strict: true, schema: MODEL_JSON_SCHEMA as unknown as Record<string, unknown> } },
            max_output_tokens: 2000, // reasoning models count reasoning tokens here
            ...(s.reasoningEffort ? { reasoning: { effort: s.reasoningEffort as "low" } } : {}),
          },
          { signal },
        );
        text = res.output_text;
        if (opts.onUsage && res.usage) {
          opts.onUsage({
            promptTokens: res.usage.input_tokens,
            completionTokens: res.usage.output_tokens,
            reasoningTokens: res.usage.output_tokens_details?.reasoning_tokens,
          });
        }
      } catch (e) {
        if (signal.aborted) throw e;
        const { status, code } = e as { status?: number; code?: string };
        throw new UpstreamError(`OpenAI request failed${status ? ` (HTTP ${status}${code ? ` ${code}` : ""})` : ""}.`, status);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new UpstreamError("Model returned non-JSON output.");
      }
    },
  };
}
