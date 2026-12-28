/**
 * WeatherGPT — LLM gateway: provider order, retries and fallbacks.
 * The app works without any model; everything that calls this handles failure.
 */
export type LLMPhase = "timeout" | "transport" | "parse" | "provider";

export interface LLMToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: LLMToolCall[];
  tool_call_id?: string;
}

export interface LLMToolDef {
  name: string;
  description: string;
  /** JSON Schema object */
  parameters: unknown;
}

export interface LLMGenerateOpts {
  /** empty: the provider's own default */
  model?: string;
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  mimeType?: "text/plain" | "application/json";
  tools?: LLMToolDef[];
  toolChoice?: "none" | "required" | "auto";
}

export interface LLMGenerateResult {
  text: string;
  model: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  toolCalls?: LLMToolCall[];
}

export interface LLMProvider {
  id: string;
  isAvailable(): boolean;
  generate(opts: LLMGenerateOpts): Promise<LLMGenerateResult>;
}

export class LLMGatewayError extends Error {
  constructor(message: string, public readonly phase: LLMPhase, public readonly retryable: boolean) {
    super(message);
    this.name = "LLMGatewayError";
  }
}

export class LLMGateway {
  private providers: LLMProvider[];
  private timeoutMs: number;
  private maxRetries: number;

  constructor(config: { providers: LLMProvider[]; defaultTimeoutMs?: number; maxRetries?: number }) {
    this.providers = config.providers.filter((p) => p.isAvailable());
    this.timeoutMs = config.defaultTimeoutMs ?? 30_000;
    this.maxRetries = config.maxRetries ?? 1;
  }

  /** A provider is configured. Calls can still fail and then the caller answers without a model. */
  isAvailable(): boolean {
    return this.providers.length > 0;
  }

  getProviderId(): string {
    return this.providers[0]?.id ?? "none";
  }

  async generate(opts: LLMGenerateOpts): Promise<LLMGenerateResult> {
    const errors: string[] = [];
    for (const provider of this.providers) {
      for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
        try {
          return await provider.generate({ ...opts, timeoutMs: opts.timeoutMs ?? this.timeoutMs });
        } catch (err) {
          errors.push((err as Error).message);
          if (err instanceof LLMGatewayError && !err.retryable) break;
        }
      }
    }
    throw new LLMGatewayError(errors.at(-1) ?? "No language model is configured", "provider", false);
  }
}
