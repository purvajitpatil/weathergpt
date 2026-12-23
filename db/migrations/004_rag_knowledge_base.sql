-- WeatherGPT Phase 3: RAG Knowledge Base
-- PostgreSQL 16 + pgvector extension for vector similarity search
-- Idempotent: safe to re-run

CREATE EXTENSION IF NOT EXISTS "vector";
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ─── Knowledge base documents (source metadata) ───────────────────────────────

CREATE TABLE IF NOT EXISTS knowledge_documents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    url TEXT NOT NULL UNIQUE,
    title VARCHAR(500),
    publisher VARCHAR(255),
    published_at TIMESTAMPTZ,
    license VARCHAR(128),
    language VARCHAR(8) DEFAULT 'en',
    crop VARCHAR(64),           -- e.g. soybean, rice, wheat (null if general)
    state VARCHAR(128),         -- e.g. Maharashtra (null if national)
    hazard VARCHAR(64),         -- e.g. heavy_rain, flood, extreme_heat
    document_type VARCHAR(32),  -- pdf | html | guidance | glossary | advisory
    fetched_at TIMESTAMPTZ DEFAULT NOW(),
    content_hash VARCHAR(64),   -- to detect changes and avoid re-ingesting
    is_active BOOLEAN DEFAULT true
);

CREATE INDEX IF NOT EXISTS idx_knowledge_documents_crop ON knowledge_documents(crop) WHERE crop IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_knowledge_documents_state ON knowledge_documents(state) WHERE state IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_knowledge_documents_hazard ON knowledge_documents(hazard) WHERE hazard IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_knowledge_documents_lang ON knowledge_documents(language);

-- ─── Knowledge base chunks (vector-embedded text segments) ────────────────────

CREATE TABLE IF NOT EXISTS knowledge_chunks (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    document_id UUID NOT NULL REFERENCES knowledge_documents(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    heading_path TEXT,          -- e.g. "Heat Wave > Precautions > For Farmers"
    content TEXT NOT NULL,
    embedding vector(1024),     -- bge-m3 produces 1024-dim vectors
    token_count INTEGER,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_document ON knowledge_chunks(document_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding ON knowledge_chunks
    USING ivfflat (embedding vector_cosine_ops)
    WITH (lists = 100);

-- Hybrid search: full-text index on content
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_content_fts ON knowledge_chunks
    USING gin(to_tsvector('english', content));

-- ─── RAG query cache (avoid re-embedding identical queries) ────────────────────

CREATE TABLE IF NOT EXISTS rag_query_cache (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    query_hash VARCHAR(64) NOT NULL UNIQUE,
    query_text TEXT NOT NULL,
    language VARCHAR(8) DEFAULT 'en',
    top_chunks JSONB DEFAULT '[]',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    expires_at TIMESTAMPTZ DEFAULT (NOW() + INTERVAL '1 hour')
);

CREATE INDEX IF NOT EXISTS idx_rag_query_cache_hash ON rag_query_cache(query_hash);
CREATE INDEX IF NOT EXISTS idx_rag_query_cache_expires ON rag_query_cache(expires_at);

COMMENT ON TABLE knowledge_documents IS 'Source documents for RAG (NDMA guidelines, IMD glossary, ICAR advisories, etc.)';
COMMENT ON TABLE knowledge_chunks IS 'Chunked text segments with bge-m3 embeddings for semantic search';
COMMENT ON COLUMN knowledge_chunks.embedding IS '1024-dimensional bge-m3 embedding';
