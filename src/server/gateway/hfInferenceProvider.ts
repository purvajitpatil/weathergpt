/**
 * WeatherGPT — Hugging Face Inference Provider (Phase 2).
 *
 * Hosted open-source LLM via Hugging Face Inference Providers
 * (https://router.huggingface.co/v1). OpenAI-compatible chat/completions
 * endpoint. Requires HF_API_KEY (paid credits or PRO for higher limits).
 *
 * Docs: https://huggingface.co/docs/inference-providers/index
 * OpenAI-compatible: POST https://router.huggingface.co/v1/chat/completions
 *
 * Recommended free-tier models:
 *   - Qwen/Qwen3-4B-Instruct (good multilingual, small)
 *   - meta-llama/Meta-Llama-3.1-8B-Instruct
 *   - mistralai/Mistral-7B-Instruct-v0.3
 *
 * Indian-language option:
 *   - sarvamai/sarvam-2b (or Sarvam model available on HF router)
 */

import type { LLMProvider, LLMGenerateOpts, LLMGenerateResult, LLMMessage, LLMToolCall } from "./llmGateway";
import { LLMGatewayError } from "./llmGateway";

const DEFAULT_BASE_URL = "https://router.huggingface.co/v1";

interface HFChatCompletionRequest {
  model: string;
  messages: Array<{ role: string; content: string; tool_calls?: unknown }>;
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  tools?: unknown[];
  tool_choice?: string;
}

interface HFChatCompletionResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string; tool_calls?: unknown[] };
    finish_reason: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface HFStreamChunk {
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: { role?: string; content?: string; tool_calls?: unknown[] };
    finish_reason: string | null;
  }>;
}

export interface HFInferenceOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export class HFInferenceProvider implements LLMProvider {
  readonly id = "huggingface";
  private apiKey: string | undefined;
  private baseUrl: string;
  private defaultModel: string;
  private available: boolean = false;

  constructor(opts: HFInferenceOptions = {}) {
    this.apiKey = opts.apiKey ?? process.env.HF_API_KEY;
    this.baseUrl = opts.baseUrl ?? process.env.HF_BASE_URL ?? DEFAULT_BASE_URL;
    this.defaultModel = opts.model ?? process.env.HF_MODEL ?? "Qwen/Qwen3-4B-Instruct";
    // Availability is determined lazily on first call (HF router is stateless).
    this.available = !!this.apiKey;
  }

  isAvailable(): boolean {
    return !!this.apiKey;
  }

  async generate(opts: LLMGenerateOpts): Promise<LLMGenerateResult> {
    if (!this.apiKey) {
      throw new LLMGatewayError("HFInferenceProvider not configured (missing HF_API_KEY)", "provider", false);
    }

    const model = opts.model ?? this.defaultModel;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 30_000);

    try {
      const body: HFChatCompletionRequest = {
        model,
        messages: opts.messages.map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
        })),
        temperature: opts.temperature ?? 0.3,
        max_tokens: opts.maxTokens,
        stream: opts.stream ?? false,
        ...(opts.tools ? { tools: opts.tools } : {}),
        ...(opts.toolChoice ? { tool_choice: opts.toolChoice } : {}),
      };

      const res = await fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
          "User-Agent": "WeatherGPT/1.0 (SIH; HF inference attribution)",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new LLMGatewayError(`HF router returned HTTP ${res.status}: ${text}`, "transport", res.status >= 500 || res.status === 429);
      }

      if (opts.stream) {
        return this.handleStream(res, model, opts.onToken);
      }

      const data = (await res.json()) as HFChatCompletionResponse;
      const choice = data.choices?.[0];
      const content = choice?.message?.content ?? "";
      const toolCalls: LLMToolCall[] = (choice?.message?.tool_calls ?? []).map((tc) => {
        const t = tc as { id?: string; function?: { name?: string; arguments?: unknown } };
        return {
          id: String(t.id ?? crypto.randomUUID()),
          type: "function",
          function: {
            name: t.function?.name ?? "",
            arguments: JSON.stringify(t.function?.arguments ?? {}),
          },
        };
      });

      return {
        text: content,
        model: data.model ?? model,
        usage: data.usage
          ? { inputTokens: data.usage.prompt_tokens, outputTokens: data.usage.completion_tokens }
          : undefined,
        toolCalls: toolCalls.length ? toolCalls : undefined,
        finishReason: choice?.finish_reason as any,
      };
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw new LLMGatewayError(`HF router timed out after ${opts.timeoutMs ?? 30_000}ms`, "timeout", true);
      }
      if (err instanceof LLMGatewayError) throw err;
      throw new LLMGatewayError(`HF router call failed: ${(err as Error).message}`, "transport", true);
    } finally {
      clearTimeout(timer);
    }
  }

  private async handleStream(
    res: Response,
    model: string,
    onToken?: (token: string) => void
  ): Promise<LLMGenerateResult> {
    const reader = res.body?.getReader();
    if (!reader) {
      throw new LLMGatewayError("HF router returned no response body", "transport", false);
    }

    let fullText = "";
    let finishReason: string | null = null;
    const decoder = new TextDecoder();
    const toolCalls: LLMToolCall[] = [];
    const toolCallMap = new Map<string, { index: number; name?: string; args: string }>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split("\n");
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || !trimmed.startsWith("data: ")) continue;
          const payload = trimmed.slice(6);
          if (payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload) as HFStreamChunk;
            const choice = parsed.choices?.[0];
            const delta = choice?.delta;
            if (delta?.content) {
              fullText += delta.content;
              onToken?.(delta.content);
            }
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const t = tc as { index?: number; function?: { name?: string; arguments?: string } };
                const idx = t.index ?? 0;
                let entry = toolCallMap.get(String(idx));
                if (!entry) {
                  entry = { index: idx, args: "" };
                  toolCallMap.set(String(idx), entry);
                }
                const fn = (tc as unknown as { function?: { name?: string } }).function;
                if (fn?.name) entry.name = fn.name;
                const args = (tc as unknown as { function?: { arguments?: string } }).function?.arguments;
                if (typeof args === "string") entry.args += args;
              }
            }
            if (choice?.finish_reason) finishReason = choice.finish_reason;
          } catch {
            // ignore malformed SSE lines
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    for (const [, entry] of toolCallMap) {
      toolCalls.push({
        id: crypto.randomUUID(),
        type: "function",
        function: { name: entry.name ?? "", arguments: entry.args },
      });
    }

    return {
      text: fullText,
      model,
      usage: undefined,
      toolCalls: toolCalls.length ? toolCalls : undefined,
      finishReason: (finishReason as any) ?? "stop",
    };
  }
}
