export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

export type Provider = "nvidia" | "openai";
export const PROVIDERS: readonly Provider[] = ["nvidia", "openai"];
export const DEFAULT_PROVIDER: Provider = "nvidia";

export const DEFAULT_NVIDIA_MODEL = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning";
export const DEFAULT_NVIDIA_BASE_URL = "https://integrate.api.nvidia.com/v1";
export const DEFAULT_OPENAI_MODEL = "gpt-5.4";

export interface NvidiaSettings {
  apiKey: string;
  model: string;
  /** OpenAI-compatible NIM API root, without a trailing slash. */
  baseUrl: string;
  /** Includes reasoning tokens when thinking is on. */
  maxTokens: number;
  /**
   * Nemotron "thinking". Off by default: with it on, even a trivial call spends ~1000 reasoning tokens and takes
   * 10-20 s, far over the Wasp proxy's 15 s limit. Sent as chat_template_kwargs.enable_thinking.
   */
  thinking: boolean;
}

export interface OpenAISettings {
  apiKey: string;
  model: string;
  /** Optional reasoning effort for reasoning models (e.g. "low"); unset = not sent. */
  reasoningEffort?: string;
}

export interface BaseConfig {
  port: number;
  inspectToken: string;
  provider: Provider;
  /** Model id of the active provider (for logs and benchmarks; never a secret). */
  modelName: string;
  /** One deadline for the whole inspection, including the validation retry. */
  timeoutMs: number;
  maxImageBytes: number;
}

export type Config = BaseConfig &
  ({ provider: "nvidia"; nvidia: NvidiaSettings } | { provider: "openai"; openai: OpenAISettings });

const KEY_VAR: Record<Provider, string> = { nvidia: "NVIDIA_API_KEY", openai: "OPENAI_API_KEY" };

function parseProvider(raw: string | undefined): Provider {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return DEFAULT_PROVIDER;
  if ((PROVIDERS as readonly string[]).includes(v)) return v as Provider;
  throw new Error(`Invalid INFERENCE_PROVIDER "${raw}". Use one of: ${PROVIDERS.join(", ")}.`);
}

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/**
 * Reads configuration from the environment.
 * NVIDIA (Nemotron) is the default provider; OpenAI is used only when INFERENCE_PROVIDER=openai.
 * Throws with the names (never the values) of missing variables. `providerOverride` lets benchmarks build either one.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, providerOverride?: Provider): Config {
  const provider = providerOverride ?? parseProvider(env.INFERENCE_PROVIDER);
  const missing = ["INSPECT_BEARER_TOKEN", KEY_VAR[provider]].filter((k) => !env[k]);
  if (missing.length) {
    const hint =
      provider === "nvidia"
        ? " INFERENCE_PROVIDER defaults to nvidia; set INFERENCE_PROVIDER=openai to use OpenAI instead."
        : "";
    throw new Error(`Missing required environment variables: ${missing.join(", ")}.${hint}`);
  }
  const base = {
    port: Number(env.PORT ?? 8080),
    inspectToken: env.INSPECT_BEARER_TOKEN!,
    // OPENAI_TIMEOUT_MS is still honoured so existing deployments keep their setting.
    timeoutMs: positiveInt(env.INFERENCE_TIMEOUT_MS ?? env.OPENAI_TIMEOUT_MS, 12000),
    maxImageBytes: MAX_IMAGE_BYTES,
  };

  if (provider === "nvidia") {
    const model = env.NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL;
    return {
      ...base,
      provider,
      modelName: model,
      nvidia: {
        apiKey: env.NVIDIA_API_KEY!,
        model,
        baseUrl: (env.NVIDIA_BASE_URL || DEFAULT_NVIDIA_BASE_URL).replace(/\/+$/, ""),
        maxTokens: positiveInt(env.NVIDIA_MAX_TOKENS, 1200),
        thinking: (env.NVIDIA_THINKING ?? "off").trim().toLowerCase() === "on",
      },
    };
  }

  const model = env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL;
  // Reasoning models need an effort setting for latency; non-reasoning models reject the parameter.
  const defaultEffort = /^(gpt-5|o\d)/.test(model) ? "low" : undefined;
  return {
    ...base,
    provider,
    modelName: model,
    openai: {
      apiKey: env.OPENAI_API_KEY!,
      model,
      reasoningEffort: env.OPENAI_REASONING_EFFORT || defaultEffort,
    },
  };
}
