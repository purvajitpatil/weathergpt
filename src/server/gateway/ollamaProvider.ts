/**
 * WeatherGPT — Ollama LLM provider (Phase 2).
 *
 * Ollama provides a local API for running open-source LLMs.
 * API: http://localhost:11434/api
 * Docs: https://github.com/ollama/ollama/blob/main/docs/api.md
 *
 * OpenAI-compatible-ish generate endpoint. Supports tool calling via the
 * `tools` option passed as `format` + tool schema in options (Ollama
 * 0.5+ native tool calling).
 *
 * Recommended local models (sized to hardware):
 *   - Qwen3-4B (4GB RAM) — strong multilingual / Indian-language reasoning
 *   - Qwen3-8B (8GB RAM) — better general capability
 *   - Llama-3.1-8B (8GB RAM) — good general purpose
 *   - Phi-3-mini (4GB RAM) — lightweight, fast
 *
 * Set OLLAMA_MODEL to select. Default: Qwen3-4B.
 */

import type { LLMProvider, LLMGenerateOpts, LLMGenerateResult, LLMMessage, LLMToolCall } from "./llmGateway";
import { LLMGatewayError } from "./llmGateway";

interface OllamaGenerateRequest {
  model: string;
  prompt: string;
  system?: string;
  format?: "json";
  stream: false;
  options?: {
    temperature?: number;
    num_predict?: number;
    seed?: number;
    tool_choice?: string;
    tools?: unknown;
  };
}

interface OllamaGenerateResponse {
  model: string;
  response: string;
  done: boolean;
  total_duration?: number;
  eval_count?: number;
}

interface OllamaTagsResponse {
  models: Array<{ name: string; size: number; modified_at: string }>;
}

export interface OllamaOptions {
  baseUrl?: string;
  model?: string;
}

export class OllamaProvider implements LLMProvider {
  readonly id = "ollama";
  private baseUrl: string;
  private model: string;
  private available: boolean = false;

  constructor(opts: OllamaOptions = {}) {
    this.baseUrl = opts.baseUrl ?? process.env.OLLAMA_BASE_URL ?? "http://localhost:11434";
    this.model = opts.model ?? process.env.OLLAMA_MODEL ?? "qwen3:4b";
    this.checkAvailability().catch(() => {
      this.available = false;
    });
  }

  private async checkAvailability(): Promise<void> {
    try {
      const res = await fetch(`${this.baseUrl}/api/tags`, {
        signal: AbortSignal.timeout(3_000),
      });
      if (res.ok) {
        const data = (await res.json()) as OllamaTagsResponse;
        this.available = data.models && data.models.length > 0;
      }
    } catch {
      this.available = false;
    }
  }

  isAvailable(): boolean {
    return this.available;
  }

  async generate(opts: LLMGenerateOpts): Promise<LLMGenerateResult> {
    if (!this.available) {
      throw new LLMGatewayError("Ollama is not available (not running or no models installed)", "provider", false);
    }

    const model = opts.model ?? this.model;
    const timeoutMs = opts.timeoutMs ?? 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    // Build a single prompt from messages (Ollama /api/generate is non-chat).
    const prompt = opts.messages
      .map((m) => {
        const prefix = m.role === "system" ? "System: " : m.role === "user" ? "User: " : "Assistant: ";
        return `${prefix}${m.content}`;
      })
      .join("\n\n");

    // Build tool schema for Ollama native tool calling (0.5+).
    let toolSchema: string | undefined;
    if (opts.tools && opts.tools.length > 0) {
      toolSchema = JSON.stringify(
        opts.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        }))
      );
    }

    const request: OllamaGenerateRequest = {
      model,
      prompt,
      system: opts.messages.find((m) => m.role === "system")?.content,
      format: opts.mimeType === "application/json" || opts.responseSchema ? "json" : undefined,
      stream: false,
      options: {
        temperature: opts.temperature ?? 0.3,
        num_predict: opts.maxTokens,
        ...(toolSchema ? { tools: toolSchema } : {}),
        ...(opts.toolChoice === "required" ? { tool_choice: "required" } : {}),
      },
    };

    try {
      const res = await fetch(`${this.baseUrl}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal: controller.signal,
      });

      if (!res.ok) {
        throw new LLMGatewayError(`Ollama returned HTTP ${res.status}`, "transport", true);
      }

      const data = (await res.json()) as OllamaGenerateResponse;

      if (!data.response) {
        throw new LLMGatewayError("Ollama returned empty response", "transport", true);
      }

      // Attempt to extract tool calls from JSON response if tools were requested.
      let toolCalls: LLMToolCall[] | undefined;
      if (opts.tools && opts.tools.length > 0) {
        try {
          const parsed = JSON.parse(data.response);
          if (parsed && typeof parsed === "object" && parsed.tool_calls) {
            const calls = Array.isArray(parsed.tool_calls) ? parsed.tool_calls : [parsed.tool_calls];
            toolCalls = calls.map((tc: unknown) => {
              const t = tc as { name?: string; arguments?: unknown };
              return {
                id: crypto.randomUUID(),
                type: "function",
                function: { name: t.name ?? "", arguments: JSON.stringify(t.arguments ?? {}) },
              };
            });
          }
        } catch {
          // not tool-calling JSON; treat as plain text
        }
      }

      const text = toolCalls ? "" : data.response;

      return {
        text,
        model: data.model ?? model,
        usage: data.eval_count ? { inputTokens: 0, outputTokens: data.eval_count } : undefined,
        toolCalls,
        finishReason: "stop",
      };
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw new LLMGatewayError(`Ollama request timed out after ${timeoutMs}ms`, "timeout", true);
      }
      if (err instanceof LLMGatewayError) throw err;
      throw new LLMGatewayError(`Ollama call failed: ${(err as Error).message}`, "transport", true);
    } finally {
      clearTimeout(timer);
    }
  }
}
