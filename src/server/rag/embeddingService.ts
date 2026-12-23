/**
 * WeatherGPT Phase 3 — Embedding Service (bge-m3).
 *
 * Generates dense vector embeddings for text using BAAI/bge-m3 via the
 * Hugging Face Inference Providers feature-extraction endpoint.
 *
 * bge-m3 produces 1024-dimensional vectors and supports English, Chinese,
 * and multilingual text (including Hindi/Marathi when present in training).
 *
 * Endpoint: POST {HF_BASE_URL}/feature-extraction
 *   Body: { inputs: "text", model: "BAAI/bge-m3" }
 *   Response: [[float, float, ...]] (single sentence) or [[...], [...]] (batch)
 *
 * If HF_API_KEY is not configured, falls back to a deterministic hash-based
 * pseudo-embedding so the RAG pipeline still works in dev/demo without a key.
 */

import type { EmbeddingProvider } from "./types";
import { logger } from "../logger";

export interface EmbeddingOptions {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
}

export class BgeM3EmbeddingService implements EmbeddingProvider {
  readonly id = "bge-m3";
  readonly dimension = 1024;
  private apiKey: string | undefined;
  private baseUrl: string;
  private model: string;
  private available: boolean;

  constructor(opts: EmbeddingOptions = {}) {
    this.apiKey = opts.apiKey ?? process.env.HF_API_KEY;
    this.baseUrl = opts.baseUrl ?? process.env.HF_BASE_URL ?? "https://router.huggingface.co/v1";
    this.model = opts.model ?? process.env.EMBEDDING_MODEL ?? "BAAI/bge-m3";
    this.available = !!this.apiKey;
    if (!this.available) {
      logger.warn("RAG embeddings: HF_API_KEY not set — using deterministic hash fallback (dev only)");
    }
  }

  isAvailable(): boolean {
    return this.available;
  }

  /** Embed a single text. Returns a 1024-dim vector. */
  async embed(text: string): Promise<number[]> {
    const vectors = await this.embedBatch([text]);
    return vectors[0];
  }

  /** Embed multiple texts in one request. */
  async embedBatch(texts: string[]): Promise<number[][]> {
    if (!this.apiKey) {
      return texts.map((t) => deterministicEmbedding(t, this.dimension));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    try {
      const res = await fetch(`${this.baseUrl}/feature-extraction`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify({
          inputs: texts.length === 1 ? texts[0] : texts,
          model: this.model,
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        logger.warn("HF feature-extraction failed", { status: res.status, error: text });
        return texts.map(() => deterministicEmbedding("", this.dimension));
      }

      const data = (await res.json()) as unknown;
      return vectorsFromResponse(data, texts.length);
    } catch (err) {
      logger.warn("HF embedding error", { error: (err as Error).message });
      return texts.map(() => deterministicEmbedding("", this.dimension));
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Parse HF feature-extraction response into vector[] */
function vectorsFromResponse(data: unknown, expectedCount: number): number[][] {
  const arr = data as number[][] | number[];

  // Single text → flat array [v1, v2, ...]
  if (Array.isArray(arr) && arr.length > 0 && typeof arr[0] === "number") {
    return [arr as number[]];
  }

  // Batch → array of arrays [[v1,...], [v2,...], ...]
  if (Array.isArray(arr)) {
    return (arr as unknown[]).map((row) => row as number[]);
  }

  // Fallback: deterministic vectors
  return Array.from({ length: expectedCount }, () => deterministicEmbedding("", 1024));
}

/**
 * Deterministic pseudo-embedding used when HF is unavailable.
 * Not semantically meaningful but gives stable vectors for dev/demo so the
 * pgvector index and hybrid search structure can be tested end-to-end.
 */
function deterministicEmbedding(text: string, dimension: number): number[] {
  const vec: number[] = new Array(dimension).fill(0);
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash * 31 + text.charCodeAt(i)) | 0;
  }
  const seed = Math.abs(hash) || 1;
  for (let i = 0; i < dimension; i++) {
    // Pseudo-random but stable per input string
    const x = Math.sin(seed * (i + 1)) * 10000;
    vec[i] = x - Math.floor(x);
  }
  // Normalize to unit length for cosine similarity
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (norm > 0) {
    for (let i = 0; i < dimension; i++) vec[i] /= norm;
  }
  return vec;
}

export const embeddingService = new BgeM3EmbeddingService();
