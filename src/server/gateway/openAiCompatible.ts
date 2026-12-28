/**
 * WeatherGPT — client for any OpenAI-style chat endpoint.
 * Hugging Face, Ollama and Gemini all offer one, so a single client serves all three.
 */
import { LLMGatewayError, type LLMGenerateOpts, type LLMGenerateResult, type LLMProvider, type LLMToolCall } from "./llmGateway";

export interface ChatEndpoint {
  id: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** false when a required key is missing */
  configured: boolean;
  fetchImpl?: typeof fetch;
}

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | null; tool_calls?: (LLMToolCall & Record<string, unknown>)[] }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export class OpenAiCompatibleProvider implements LLMProvider {
  readonly id: string;
  constructor(private e: ChatEndpoint) {
    this.id = e.id;
  }

  isAvailable(): boolean {
    return this.e.configured;
  }

  async generate(opts: LLMGenerateOpts): Promise<LLMGenerateResult> {
    if (!this.e.configured) throw new LLMGatewayError(`${this.id} is not configured`, "provider", false);
    const model = opts.model || this.e.model;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    try {
      const res = await (this.e.fetchImpl ?? fetch)(`${this.e.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { "Content-Type": "application/json", ...(this.e.apiKey ? { Authorization: `Bearer ${this.e.apiKey}` } : {}) },
        body: JSON.stringify({
          model, messages: opts.messages, temperature: opts.temperature ?? 0.2, max_tokens: opts.maxTokens,
          ...(opts.mimeType === "application/json" ? { response_format: { type: "json_object" } } : {}),
          ...(opts.tools?.length ? { tools: opts.tools.map((f) => ({ type: "function", function: f })), tool_choice: opts.toolChoice ?? "auto" } : {}),
        }),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new LLMGatewayError(`${this.id} returned HTTP ${res.status}`, "transport", res.status >= 500 || res.status === 429);
      }
      const data = (await res.json()) as ChatResponse;
      const choice = data.choices?.[0];
      const text = (choice?.message?.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
      // Kept as received: some models attach a signature that must be sent back unchanged.
      const toolCalls = (choice?.message?.tool_calls ?? []).filter((c) => c.function?.name)
        .map((c) => ({ ...c, function: { ...c.function, arguments: typeof c.function.arguments === "string" ? c.function.arguments : JSON.stringify(c.function.arguments ?? {}) } }));
      if (!text && toolCalls.length === 0) throw new LLMGatewayError(`${this.id} returned an empty answer`, "parse", true);
      return {
        text, model: data.model ?? model, toolCalls: toolCalls.length ? toolCalls : undefined,
        usage: data.usage && { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens },
      };
    } catch (err) {
      if (err instanceof LLMGatewayError) throw err;
      const e = err as Error;
      if (e.name === "TimeoutError" || e.name === "AbortError") throw new LLMGatewayError(`${this.id} timed out after ${timeoutMs}ms`, "timeout", false);
      throw new LLMGatewayError(`${this.id} request failed: ${e.message}`, "transport", true);
    }
  }
}
