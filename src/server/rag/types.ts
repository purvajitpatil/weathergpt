/**
 * WeatherGPT Phase 3 — RAG types.
 */

export interface RagDocument {
  id?: string;
  url: string;
  title?: string;
  publisher?: string;
  publishedAt?: string;
  license?: string;
  language: string;
  crop?: string;
  state?: string;
  hazard?: string;
  documentType: "pdf" | "html" | "guidance" | "glossary" | "advisory";
  contentHash: string;
  isActive?: boolean;
}

export interface RagChunk {
  id?: string;
  documentId: string;
  chunkIndex: number;
  headingPath?: string;
  content: string;
  embedding?: number[];
  tokenCount?: number;
  metadata?: Record<string, unknown>;
}

export interface RagSearchOptions {
  query: string;
  language?: string;
  crop?: string;
  state?: string;
  hazard?: string;
  documentType?: RagDocument["documentType"];
  topK?: number;
  minScore?: number;
  useReranker?: boolean;
}

export interface RagResult {
  chunkId: string;
  documentId: string;
  documentUrl?: string;
  documentTitle?: string;
  content: string;
  score: number;            // hybrid score (0..1, higher = more relevant)
  vectorScore?: number;
  keywordScore?: number;
  headingPath?: string;
  metadata?: Record<string, unknown>;
  sourceLabel?: string;     // human-readable citation label
}

export interface RagContext {
  results: RagResult[];
  usedReranker: boolean;
  retrievedAt: string;
  note?: string;            // e.g. "weak retrieval — answer may be limited"
}

export interface RerankerOptions {
  query: string;
  documents: { content: string; score: number }[];
  topK?: number;
}

export interface RerankerProvider {
  id: string;
  isAvailable(): boolean;
  rerank(opts: RerankerOptions): Promise<{ content: string; score: number; index: number }[]>;
}

/** Embedding provider abstraction (bge-m3 or fallback). */
export interface EmbeddingProvider {
  id: string;
  dimension: number;
  isAvailable(): boolean;
  embed(text: string): Promise<number[]>;
  embedBatch(texts: string[]): Promise<number[][]>;
}
