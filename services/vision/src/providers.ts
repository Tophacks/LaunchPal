import type { Config } from "./config.js";
import { createOpenAIModel, type ModelClient, type UsageHook } from "./model.js";
import { createNvidiaModel } from "./nvidia.js";

/** Builds the inference client for the configured provider (NVIDIA by default, OpenAI only when selected). */
export function createModel(cfg: Config, opts: { onUsage?: UsageHook; fetchImpl?: typeof fetch } = {}): ModelClient {
  switch (cfg.provider) {
    case "nvidia":
      return createNvidiaModel(cfg.nvidia, opts);
    case "openai":
      return createOpenAIModel(cfg.openai, { onUsage: opts.onUsage });
  }
}
