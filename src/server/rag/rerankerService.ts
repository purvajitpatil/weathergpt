/**
 * WeatherGPT Phase 3 — Reranker (bge-reranker-v2-m3).
 *
 * Uses Hugging Face Inference Providers with BAAI/bge-reranker-v2-m3 to
 * re-score candidate chunks for the query. Improves precision over the
 * initial hybrid (vector + keyword) retrieval.
 *
 * Endpoint: POST {HF_BASE_URL}/reranking
 *   Body: { model: "BAAI/bge-reranker-v2-m3", query: "...", documents: ["..."] }
 *   Response: [{ index: number, score: number }]
 */

import type { RerankerProvider, RerankerOptions } from "./types";
import { logger } from "../logger";

export interface RerankerOptionsExtended {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export class BgeRerankerService implements RerankerProvider {
  readonly id = "bge-reranker-v2-m3";
  private apiKey: string | undefined;
  private baseUrl: string;
  private model: string;
  private available: boolean;

  constructor(opts: RerankerOptionsExtended = {}) {
    this.apiKey = opts.apiKey ?? process.env.HF_API_KEY;
    this.baseUrl = opts.baseUrl ?? process.env.HF_BASE_URL ?? "https://router.huggingface.co/v1";
    this.model = opts.model ?? process.env.RERANKER_MODEL ?? "BAAI/bge-reranker-v2-m3";
    this.available = !!this.apiKey;
    if (!this.available) {
      logger.warn("RAG reranker: HF_API_KEY not set — reranking disabled (hybrid search only)");
    }
  }

  isAvailable(): boolean {
    return this.available;
  }

  async rerank(opts: RerankerOptions): Promise<{ content: string; score: number; index: number }[]> {
    if (!this.apiKey || opts.documents.length === 0) {
      return opts.documents.map((d, i) => ({ content: d.content, score: d.score, index: i }));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const res = await fetch(`${this.baseUrl}/reranking`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          model: this.model,
          query: opts.query,
          documents: opts.documents.map((d) => d.content),
          top_n: opts.topK ?? opts.documents.length,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        logger.warn("HF reranking failed", { status: res.status, error: text });
        return opts.documents.map((d, i) => ({ content: d.content, score: d.score, index: i }));
      }

      const data = (await res.json()) as { results?: Array<{ index: number; score: number }> };
      const results = data.results ?? [];
      return results.map((r) => ({
        content: opts.documents[r.index]?.content ?? "",
        score: r.score,
        index: r.index,
      }));
    } catch (err) {
      logger.warn("HF reranker error", { error: (err as Error).message });
      return opts.documents.map((d, i) => ({ content: d.content, score: d.score, index: i }));
    } finally {
      clearTimeout(timer);
    }
  }
}

export const rerankerService = new BgeRerankerService();
