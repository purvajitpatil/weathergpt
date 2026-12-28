/** Builds the gateway from configuration: the chosen provider first, then any other that has credentials. */
import type { AppConfig } from "../config";
import { LLMGateway } from "./llmGateway";
import { OpenAiCompatibleProvider } from "./openAiCompatible";

export function createGateway(cfg: AppConfig): LLMGateway {
  const all = {
    huggingface: new OpenAiCompatibleProvider({ id: "huggingface", baseUrl: cfg.hfBaseUrl ?? "https://router.huggingface.co/v1", model: cfg.hfModel ?? "google/gemma-4-31B-it", apiKey: cfg.hfApiKey, configured: !!cfg.hfApiKey }),
    ollama: new OpenAiCompatibleProvider({ id: "ollama", baseUrl: `${(cfg.ollamaBaseUrl ?? "http://localhost:11434").replace(/\/$/, "")}/v1`, model: cfg.ollamaModel ?? "qwen3:4b", configured: cfg.llmProvider === "ollama" || !!cfg.ollamaBaseUrl }),
    gemini: new OpenAiCompatibleProvider({ id: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: cfg.geminiModel, apiKey: cfg.geminiApiKey, configured: !!cfg.geminiApiKey }),
  };
  if (cfg.llmProvider === "none") return new LLMGateway({ providers: [] });
  const first = all[cfg.llmProvider];
  return new LLMGateway({ providers: [first, ...Object.values(all).filter((p) => p !== first)], defaultTimeoutMs: cfg.llmTimeoutMs });
}
