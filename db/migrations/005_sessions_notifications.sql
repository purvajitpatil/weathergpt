-- WeatherGPT 3.0: per-session records, wider warning columns, indexes for private conversations.
-- Works on plain PostgreSQL 14+.

CREATE TABLE IF NOT EXISTS session_items (
    session_id VARCHAR(128) NOT NULL,
    kind VARCHAR(16) NOT NULL CHECK (kind IN ('rule', 'push', 'notice', 'settings', 'feedback')),
    id VARCHAR(64) NOT NULL,
    data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (session_id, kind, id)
);
CREATE INDEX IF NOT EXISTS idx_session_items_kind ON session_items(kind, created_at DESC);

-- CAP identifiers, titles and source names are longer than the first schema allowed.
ALTER TABLE warnings ALTER COLUMN external_id TYPE TEXT;
ALTER TABLE warnings ALTER COLUMN source TYPE TEXT;
ALTER TABLE warnings ALTER COLUMN title TYPE TEXT;
ALTER TABLE warnings ALTER COLUMN language TYPE VARCHAR(35);
CREATE INDEX IF NOT EXISTS idx_warnings_expires ON warnings(expires_at);

ALTER TABLE messages ALTER COLUMN model_used TYPE TEXT;
CREATE INDEX IF NOT EXISTS idx_conversations_session ON conversations(session_id, created_at DESC);
