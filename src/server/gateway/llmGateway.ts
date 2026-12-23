/**
 * WeatherGPT — LLM gateway (Phase 2: open-source LLM).
 *
 * All LLM calls flow through here. It provides provider abstraction, timeouts,
 * retries, structured output enforcement, tool calling, and (crucially) makes it
 * trivial to NOT call the LLM when a deterministic answer suffices.
 *
 * Provider interface is OpenAI-compatible (chat/completions shape) so any
 * OpenAI-protocol host (Hugging Face Inference Providers, Ollama, vLLM, etc.)
 * can be dropped in. Gemini remains available as an optional hosted provider.
 */

export type LLMPhase = "timeout" | "transport" | "parse" | "schema" | "provider";

export interface LLMMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: LLMToolCall[];
  tool_call_id?: string;
}

export interface LLMToolDef {
  name: string;
  description: string;
  parameters: unknown; // JSON Schema object
}

export interface LLMToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface LLMGenerateOpts {
  model: string;
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  mimeType?: "text/plain" | "application/json";
  responseSchema?: unknown; // JSON Schema for structured output
  tools?: LLMToolDef[];
  toolChoice?: "none" | "required" | "auto";
  stream?: boolean;
  onToken?: (token: string) => void;
}

export interface LLMGenerateResult {
  text: string;
  model: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  toolCalls?: LLMToolCall[];
  finishReason?: "stop" | "length" | "tool_calls" | "content_filter";
}

export interface LLMProvider {
  id: string;
  isAvailable(): boolean;
  generate(opts: LLMGenerateOpts): Promise<LLMGenerateResult>;
}

/** No-op provider used when no LLM is configured (deterministic mode). */
export class NoOpProvider implements LLMProvider {
  readonly id = "none";
  isAvailable(): boolean {
    return false;
  }
  async generate(): Promise<LLMGenerateResult> {
    throw new LLMGatewayError("No LLM provider configured. Deterministic mode only.", "provider", false);
  }
}

export class LLMGatewayError extends Error {
  constructor(
    message: string,
    public readonly phase: LLMPhase,
    public readonly retryable: boolean
  ) {
    super(message);
    this.name = "LLMGatewayError";
  }
}

export interface LLMGatewayConfig {
  provider: LLMProvider;
  model: string;
  defaultTimeoutMs?: number;
  maxRetries?: number;
  /** Ordered fallback providers (tried if primary fails). */
  fallbacks?: LLMProvider[];
  fallbackModel?: string;
}

export class LLMGateway {
  private provider: LLMProvider;
  private model: string;
  private defaultTimeoutMs: number;
  private maxRetries: number;
  private fallbacks: LLMProvider[];
  private fallbackModel: string;

  constructor(config: LLMGatewayConfig) {
    this.provider = config.provider;
    this.model = config.model;
    this.defaultTimeoutMs = config.defaultTimeoutMs ?? 30_000;
    this.maxRetries = config.maxRetries ?? 2;
    this.fallbacks = config.fallbacks ?? [];
    this.fallbackModel = config.fallbackModel ?? config.model;
  }

  isAvailable(): boolean {
    return this.provider.isAvailable();
  }

  /** Get a provider by id (for tool routing / admin inspection). */
  getProviderId(): string {
    return this.provider.id;
  }

  /** Generate with optional fallback chain. Tool calls are executed by the caller. */
  async generate(opts: Omit<LLMGenerateOpts, "model"> & { model?: string }): Promise<LLMGenerateResult> {
    const model = opts.model ?? this.model;
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const generateWith = (p: LLMProvider, m: string): Promise<LLMGenerateResult> =>
      p.generate({ ...opts, model: m, timeoutMs });

    let lastErr: Error | null = null;
    const attempts = this.maxRetries + 1;

    // Try primary provider
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        return await generateWith(this.provider, model);
      } catch (err) {
        if (err instanceof LLMGatewayError && !err.retryable) throw err;
        lastErr = err as Error;
      }
    }

    // Try fallbacks
    for (const fb of this.fallbacks) {
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          return await generateWith(fb, this.fallbackModel);
        } catch (err) {
          if (err instanceof LLMGatewayError && !err.retryable) continue;
          lastErr = err as Error;
        }
      }
    }

    throw new LLMGatewayError(
      `LLM generation failed after retries: ${lastErr?.message ?? "unknown"}`,
      "provider",
      true
    );
  }

  /** Generate structured JSON output (validated). No tool calls. */
  async generateStructured<T>(
    config: {
      system: string;
      user: string;
      responseSchema?: unknown;
      timeoutMs?: number;
      validate?: (raw: unknown) => T;
      model?: string;
      temperature?: number;
    }
  ): Promise<{ data: T; model: string; usage?: { inputTokens?: number; outputTokens?: number } }> {
    const messages: LLMMessage[] = [
      { role: "system", content: config.system },
      { role: "user", content: config.user },
    ];
    const resp = await this.generate({
      model: config.model ?? this.model,
      messages,
      mimeType: "application/json",
      responseSchema: config.responseSchema,
      timeoutMs: config.timeoutMs,
      temperature: config.temperature,
      tools: undefined,
    });
    const parsed = JSON.parse(resp.text) as unknown;
    const data = config.validate ? config.validate(parsed) : (parsed as T);
    return { data, model: resp.model, usage: resp.usage };
  }

  /** Generate with tool calling. Returns text + toolCalls (if any). */
  async generateWithTools(opts: {
    system: string;
    user: string;
    tools: LLMToolDef[];
    toolChoice?: "none" | "required" | "auto";
    model?: string;
    timeoutMs?: number;
    temperature?: number;
    stream?: boolean;
    onToken?: (token: string) => void;
  }): Promise<LLMGenerateResult> {
    const messages: LLMMessage[] = [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ];
    return this.generate({
      model: opts.model ?? this.model,
      messages,
      tools: opts.tools,
      toolChoice: opts.toolChoice,
      timeoutMs: opts.timeoutMs,
      temperature: opts.temperature,
      stream: opts.stream ?? false,
      onToken: opts.onToken,
    });
  }
}
