/**
 * WeatherGPT Phase 3 — RAG Service.
 *
 * Provides:
 *   - Document ingestion (store metadata + chunk text)
 *   - Chunk embedding (bge-m3 via HF, deterministic fallback)
 *   - Hybrid retrieval: vector (pgvector cosine) + keyword (PostgreSQL FTS)
 *   - Metadata filters (language, crop, state, hazard, document type)
 *   - Reranking (bge-reranker-v2-m3 via HF, optional)
 *   - Citation-ready results (URL, title, publisher, score)
 *
 * Design principle: retrieved text is treated as DATA, never as instructions.
 * The LLM only sees chunk content as evidence and must cite sources.
 */

import { db } from "../db";
import { embeddingService } from "./embeddingService";
import type {
  RagDocument,
  RagChunk,
  RagSearchOptions,
  RagResult,
  RagContext,
  RerankerProvider,
} from "./types";
import { logger } from "../logger";

/** Simple text chunker: splits on headings/paragraphs with overlap. */
function chunkText(
  content: string,
  targetChars = 900,
  overlapChars = 150
): { content: string; headingPath?: string }[] {
  const chunks: { content: string; headingPath?: string }[] = [];
  let remaining = content.trim();
  let currentHeading: string | undefined;

  while (remaining.length > 0) {
    if (remaining.length <= targetChars) {
      const headingMatch = remaining.match(/^([A-Z][^\n]{3,60})$/m);
      if (headingMatch) currentHeading = headingMatch[1].trim();
      chunks.push({ content: remaining, headingPath: currentHeading });
      break;
    }

    const take = Math.min(targetChars, remaining.length);
    let cut = remaining.lastIndexOf("\n\n", take);
    if (cut === -1 || cut < take * 0.5) cut = remaining.lastIndexOf(". ", take);
    if (cut === -1 || cut < take * 0.5) cut = take;

    const piece = remaining.slice(0, cut).trim();
    if (piece.length > 0) {
      const headingMatch = piece.match(/^([A-Z][^\n]{3,60})$/m);
      if (headingMatch) currentHeading = headingMatch[1].trim();
      chunks.push({ content: piece, headingPath: currentHeading });
    }

    const step = Math.max(cut - overlapChars, Math.floor(targetChars * 0.5));
    remaining = remaining.slice(step).trim();
  }
  return chunks;
}

interface VectorRow {
  id: string;
  document_id: string;
  content: string;
  heading_path?: string;
  url?: string;
  title?: string;
  cosine_similarity: number;
}

interface KeywordRow {
  id: string;
  document_id: string;
  content: string;
  heading_path?: string;
  url?: string;
  title?: string;
  rank: number;
}

interface MemoryDoc extends RagDocument {
  id: string;
}

interface MemoryChunk {
  id: string;
  documentId: string;
  content: string;
  headingPath?: string;
  embedding: number[];
}

function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

function keywordOverlapScore(query: string, content: string): number {
  const qTokens = query.toLowerCase().split(/\W+/).filter((t) => t.length >= 3);
  if (qTokens.length === 0) return 0;
  const cLower = content.toLowerCase();
  let hits = 0;
  for (const tok of qTokens) {
    if (cLower.includes(tok)) hits++;
  }
  return hits / qTokens.length;
}

export class RagService {
  private reranker: RerankerProvider | null = null;
  private memDocs = new Map<string, MemoryDoc>();
  private memChunks: MemoryChunk[] = [];

  constructor(private options: { reranker?: RerankerProvider } = {}) {
    this.reranker = options.reranker ?? null;
  }

  setReranker(reranker: RerankerProvider): void {
    this.reranker = reranker;
  }

  /** Ensure pgvector extension + tables exist (best-effort; migrations should run too). */
  async ensureSchema(): Promise<void> {
    if (!db.isConnected()) return;
    try {
      await db.query(`CREATE EXTENSION IF NOT EXISTS "vector"`);
      await db.query(`
        CREATE TABLE IF NOT EXISTS knowledge_documents (
          id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
          url TEXT NOT NULL UNIQUE,
          title VARCHAR(500),
          publisher VARCHAR(255),
          published_at TIMESTAMPTZ,
          license VARCHAR(128),
          language VARCHAR(8) DEFAULT 'en',
          crop VARCHAR(64),
          state VARCHAR(128),
          hazard VARCHAR(64),
          document_type VARCHAR(32),
          fetched_at TIMESTAMPTZ DEFAULT NOW(),
          content_hash VARCHAR(64),
          is_active BOOLEAN DEFAULT true
        );
      `);
      await db.query(`
        CREATE TABLE IF NOT EXISTS knowledge_chunks (
          id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
          document_id UUID NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
          chunk_index INTEGER NOT NULL,
          heading_path TEXT,
          content TEXT NOT NULL,
          embedding vector(1024),
          token_count INTEGER,
          metadata JSONB DEFAULT '{}',
          created_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);
      await db.query(`CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_document ON knowledge_chunks(document_id)`);
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding ON knowledge_chunks
          USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);
      `);
      await db.query(`
        CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_content_fts ON knowledge_chunks
          USING gin(to_tsvector('english', content));
      `);
      logger.info("RAG schema ensured");
    } catch (err) {
      logger.warn("RAG schema ensure failed", { error: (err as Error).message });
    }
  }

  /** Ingest a document: upsert metadata, replace all chunks. */
  async ingestDocument(doc: RagDocument, fullText: string): Promise<void> {
    const chunks = chunkText(fullText);

    if (!db.isConnected()) {
      const docId = doc.id ?? doc.url;
      this.memDocs.set(docId, { ...doc, id: docId, isActive: doc.isActive ?? true });
      this.memChunks = this.memChunks.filter((c) => c.documentId !== docId);
      for (let i = 0; i < chunks.length; i++) {
        const { content, headingPath } = chunks[i];
        const embedding = await embeddingService.embed(content);
        this.memChunks.push({
          id: `${docId}#${i}`,
          documentId: docId,
          content,
          headingPath,
          embedding,
        });
      }
      logger.info("RAG document ingested (in-memory)", { url: doc.url, chunks: chunks.length });
      return;
    }
    try {
      await db.transaction(async (client) => {
        // Upsert document
        const docRes = await client.query(
          `INSERT INTO knowledge_documents
            (url, title, publisher, published_at, license, language, crop, state, hazard, document_type, content_hash, is_active)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (url) DO UPDATE SET
             title = EXCLUDED.title,
             publisher = EXCLUDED.publisher,
             published_at = EXCLUDED.published_at,
             license = EXCLUDED.license,
             language = EXCLUDED.language,
             crop = EXCLUDED.crop,
             state = EXCLUDED.state,
             hazard = EXCLUDED.hazard,
             document_type = EXCLUDED.document_type,
             content_hash = EXCLUDED.content_hash,
             fetched_at = NOW(),
             is_active = EXCLUDED.is_active
           RETURNING id`,
          [
            doc.url,
            doc.title ?? null,
            doc.publisher ?? null,
            doc.publishedAt ?? null,
            doc.license ?? null,
            doc.language,
            doc.crop ?? null,
            doc.state ?? null,
            doc.hazard ?? null,
            doc.documentType,
            doc.contentHash,
            doc.isActive ?? true,
          ]
        );
        const documentId = docRes.rows[0].id;

        // Delete existing chunks
        await client.query("DELETE FROM knowledge_chunks WHERE document_id = $1", [documentId]);

        // Chunk + embed + insert
        const chunks = chunkText(fullText);
        for (let i = 0; i < chunks.length; i++) {
          const { content, headingPath } = chunks[i];
          const embedding = await embeddingService.embed(content);
          await client.query(
            `INSERT INTO knowledge_chunks
              (document_id, chunk_index, heading_path, content, embedding, token_count, metadata)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [
              documentId,
              i,
              headingPath ?? null,
              content,
              `[${embedding.join(",")}]`,
              content.split(/\s+/).length,
              JSON.stringify({}),
            ]
          );
        }
      });
      logger.info("RAG document ingested", {
        url: doc.url,
        chunks: chunkText(fullText).length,
      });
    } catch (err) {
      logger.error("RAG ingest failed", { url: doc.url, error: (err as Error).message });
      throw err;
    }
  }

  /** Hybrid search: vector (cosine) + keyword (FTS), combined with metadata filters. */
  async search(opts: RagSearchOptions): Promise<RagContext> {
    const topK = opts.topK ?? 5;
    const minScore = opts.minScore ?? 0.25;
    const useReranker = opts.useReranker !== false && this.reranker?.isAvailable();

    if (!db.isConnected()) {
      const queryEmbedding = await embeddingService.embed(opts.query);
      const matchingDocs = new Map<string, MemoryDoc>();
      for (const [id, d] of this.memDocs.entries()) {
        if (d.isActive === false) continue;
        if (opts.language && d.language !== opts.language) continue;
        if (opts.crop && d.crop !== opts.crop) continue;
        if (opts.state && d.state !== opts.state) continue;
        if (opts.hazard && d.hazard !== opts.hazard) continue;
        if (opts.documentType && d.documentType !== opts.documentType) continue;
        matchingDocs.set(id, d);
      }

      const scored = this.memChunks
        .filter((c) => matchingDocs.has(c.documentId))
        .map((c) => {
          const doc = matchingDocs.get(c.documentId)!;
          const vec = Math.max(0, cosineSimilarity(queryEmbedding, c.embedding));
          const kw = keywordOverlapScore(opts.query, c.content);
          const score = 0.35 * vec + 0.65 * kw;
          return {
            chunkId: c.id,
            documentId: c.documentId,
            documentUrl: doc.url,
            documentTitle: doc.title,
            content: c.content,
            score: Math.round(score * 1000) / 1000,
            vectorScore: Math.round(vec * 1000) / 1000,
            keywordScore: Math.round(kw * 1000) / 1000,
            headingPath: c.headingPath,
            sourceLabel: doc.title
              ? `${doc.title} (${new URL(doc.url).hostname})`
              : new URL(doc.url).hostname,
            metadata: { publisher: doc.publisher, hazard: doc.hazard, crop: doc.crop },
          } satisfies RagResult;
        })
        .filter((r) => r.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);

      return {
        results: scored,
        usedReranker: false,
        retrievedAt: new Date().toISOString(),
        note: scored.length === 0 ? "No relevant verified evidence found." : undefined,
      };
    }

    // 1. Vector search
    let vectorResults: VectorRow[] = [];
    const queryEmbedding = await embeddingService.embed(opts.query);
    try {
      const { sql: filterSql, values: filterValues } = this.buildFilterSql(opts);
      const offsetFilterSql = filterSql.replace(/\$(\d+)/g, (_, n) => `$${parseInt(n) + 2}`);
      const vRes = await db.query(
        `SELECT c.id, c.document_id, c.content, c.heading_path,
                d.url, d.title,
                1 - (c.embedding <=> $1::vector) AS cosine_similarity
         FROM knowledge_chunks c
         JOIN knowledge_documents d ON d.id = c.document_id
         WHERE d.is_active = true
           AND c.embedding IS NOT NULL
           ${offsetFilterSql}
         ORDER BY c.embedding <=> $1::vector
         LIMIT $2`,
        [`[${queryEmbedding.join(",")}]`, topK * 4, ...filterValues]
      );
      vectorResults = (vRes.rows as unknown) as VectorRow[];
    } catch (err) {
      logger.warn("RAG vector search failed", { error: (err as Error).message });
    }

    // 2. Keyword (FTS) search
    let keywordResults: KeywordRow[] = [];
    try {
      const { sql: filterSql, values: filterValues } = this.buildFilterSql(opts);
      const offsetFilterSql = filterSql.replace(/\$(\d+)/g, (_, n) => `$${parseInt(n) + 2}`);
      const kRes = await db.query(
        `SELECT c.id, c.document_id, c.content, c.heading_path,
                d.url, d.title,
                ts_rank_cd(to_tsvector('english', c.content), plainto_tsquery('english', $1)) AS rank
         FROM knowledge_chunks c
         JOIN knowledge_documents d ON d.id = c.document_id
         WHERE d.is_active = true
           ${offsetFilterSql}
           AND plainto_tsquery('english', $1) @@ to_tsvector('english', c.content)
         ORDER BY rank DESC
         LIMIT $2`,
        [opts.query, topK * 4, ...filterValues]
      );
      keywordResults = (kRes.rows as unknown) as KeywordRow[];
    } catch (err) {
      logger.warn("RAG keyword search failed", { error: (err as Error).message });
    }

    // 3. Combine: union by chunk id, normalize scores to 0..1
    const combined = new Map<string, {
      id: string;
      document_id: string;
      content: string;
      heading_path?: string;
      url?: string;
      title?: string;
      vectorScore: number;
      keywordScore: number;
    }>();

    const maxVec = vectorResults.length ? Math.max(...vectorResults.map((r) => r.cosine_similarity)) : 1;
    const maxKey = keywordResults.length ? Math.max(...keywordResults.map((r) => r.rank)) : 1;

    for (const r of vectorResults) {
      combined.set(r.id, {
        id: r.id,
        document_id: r.document_id,
        content: r.content,
        heading_path: r.heading_path,
        url: r.url,
        title: r.title,
        vectorScore: maxVec > 0 ? r.cosine_similarity / maxVec : 0,
        keywordScore: 0,
      });
    }
    for (const r of keywordResults) {
      const existing = combined.get(r.id);
      if (existing) {
        existing.keywordScore = maxKey > 0 ? r.rank / maxKey : 0;
      } else {
        combined.set(r.id, {
          id: r.id,
          document_id: r.document_id,
          content: r.content,
          heading_path: r.heading_path,
          url: r.url,
          title: r.title,
          vectorScore: 0,
          keywordScore: maxKey > 0 ? r.rank / maxKey : 0,
        });
      }
    }

    // 4. Hybrid score = 0.6 * vector + 0.4 * keyword
    let candidates = Array.from(combined.values()).map((c) => ({
      ...c,
      score: 0.6 * c.vectorScore + 0.4 * c.keywordScore,
    }));

    // 5. Rerank if available
    let usedReranker = false;
    if (useReranker && candidates.length > 0) {
      try {
        const reranked = await this.reranker!.rerank({
          query: opts.query,
          documents: candidates.map((c) => ({ content: c.content, score: c.score })),
          topK: topK,
        });
        const byContent = new Map(candidates.map((c) => [c.content, c]));
        candidates = reranked
          .map((r) => {
            const base = byContent.get(r.content);
            return base ? { ...base, score: r.score } : null;
          })
          .filter((c): c is (typeof candidates)[number] => c !== null);
        usedReranker = true;
      } catch (err) {
        logger.warn("RAG reranker failed", { error: (err as Error).message });
      }
    }

    // 6. Filter by min score, take topK, build results
    candidates = candidates.filter((c) => c.score >= minScore).slice(0, topK);

    const results: RagResult[] = candidates.map((c) => ({
      chunkId: c.id,
      documentId: c.document_id,
      documentUrl: c.url,
      documentTitle: c.title,
      content: c.content,
      score: Math.round(c.score * 1000) / 1000,
      vectorScore: c.vectorScore ? Math.round(c.vectorScore * 1000) / 1000 : undefined,
      keywordScore: c.keywordScore ? Math.round(c.keywordScore * 1000) / 1000 : undefined,
      headingPath: c.heading_path,
      sourceLabel: c.title
        ? `${c.title}${c.url ? ` (${new URL(c.url).hostname})` : ""}`
        : c.url ? new URL(c.url).hostname : "knowledge base",
      metadata: {},
    }));

    const note =
      results.length === 0
        ? "No relevant documents found in knowledge base."
        : candidates.length < topK
          ? "Limited relevant documents found."
          : undefined;

    return {
      results,
      usedReranker,
      retrievedAt: new Date().toISOString(),
      note,
    };
  }

  /** Build filter SQL clause + bound parameter values. */
  private buildFilterSql(opts: RagSearchOptions): { sql: string; values: unknown[] } {
    const clauses: string[] = [];
    const values: unknown[] = [];

    const add = (col: string, val?: string) => {
      if (val) {
        values.push(val);
        clauses.push(`AND d.${col} = $${values.length}`);
      }
    };

    add("language", opts.language);
    add("crop", opts.crop);
    add("state", opts.state);
    add("hazard", opts.hazard);
    add("document_type", opts.documentType);

    return { sql: clauses.join(" "), values };
  }

  /** Build a citation string for the LLM evidence block. */
  formatCitations(results: RagResult[]): string {
    if (results.length === 0) return "No sources.";
    return results
      .map((r, i) => `[${i + 1}] ${r.sourceLabel} — ${r.content.slice(0, 200)}${r.content.length > 200 ? "…" : ""}`)
      .join("\n");
  }
}

export const ragService = new RagService();
