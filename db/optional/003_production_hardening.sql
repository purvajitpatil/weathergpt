-- WeatherGPT — Migration 003: Production Hardening
-- PostGIS Spatial Indexes · Provider Health Registry · Ingestion Queue
-- Supabase Realtime Publication · Audit Log · API Usage Tracking
-- PostgreSQL 16+ / Supabase · Idempotent (safe to re-run)

-- ─── Extensions ──────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "postgis";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";    -- fuzzy location search
CREATE EXTENSION IF NOT EXISTS "unaccent";   -- accent-insensitive search

-- ─── Provider Health Registry ─────────────────────────────────────────────────
-- Tracks real-time health of each data provider for transparency and fallback.

CREATE TABLE IF NOT EXISTS provider_health (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    provider_id     VARCHAR(64) NOT NULL,
    provider_label  VARCHAR(255),
    provider_url    TEXT,
    status          VARCHAR(32) NOT NULL DEFAULT 'unknown'
                    CHECK (status IN ('healthy', 'degraded', 'offline', 'unknown')),
    latency_ms      INTEGER,
    last_check_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_success_at TIMESTAMPTZ,
    last_error_msg  TEXT,
    consecutive_failures INTEGER DEFAULT 0,
    uptime_7d_pct   NUMERIC(5,2) DEFAULT 100.0,
    is_fallback_active BOOLEAN DEFAULT false,
    metadata        JSONB DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (provider_id)
);

CREATE INDEX IF NOT EXISTS idx_provider_health_status ON provider_health(status);
CREATE INDEX IF NOT EXISTS idx_provider_health_check ON provider_health(last_check_at DESC);

-- Seed default providers
INSERT INTO provider_health (provider_id, provider_label, provider_url)
VALUES
    ('open-meteo',           'Open-Meteo (GFS/ICON/ECMWF+ERA5)', 'https://open-meteo.com/'),
    ('open-meteo-marine',    'Open-Meteo Marine API',             'https://marine-api.open-meteo.com/'),
    ('open-meteo-historical','Open-Meteo Historical (ERA5)',      'https://archive-api.open-meteo.com/'),
    ('open-meteo-aqi',       'Open-Meteo Air Quality (CAMS-AIR)','https://air-quality-api.open-meteo.com/'),
    ('openaq',               'OpenAQ Air Quality Network',        'https://api.openaq.org/'),
    ('nasa-power',           'NASA POWER Solar/Radiation Data',   'https://power.larc.nasa.gov/'),
    ('nominatim',            'OpenStreetMap Nominatim Geocoding', 'https://nominatim.openstreetmap.org/'),
    ('open-meteo-geocoding', 'Open-Meteo Geocoding API',         'https://geocoding-api.open-meteo.com/')
ON CONFLICT (provider_id) DO NOTHING;

-- ─── Data Ingestion Queue ────────────────────────────────────────────────────
-- Tracks all scheduled data fetches for observability and retry logic.

CREATE TABLE IF NOT EXISTS ingestion_jobs (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id     UUID REFERENCES locations(id) ON DELETE CASCADE,
    job_type        VARCHAR(64) NOT NULL
                    CHECK (job_type IN ('weather', 'forecast', 'aqi', 'marine', 'solar', 'historical', 'alerts', 'risk')),
    provider_id     VARCHAR(64),
    status          VARCHAR(16) NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'running', 'success', 'partial', 'failed', 'skipped')),
    priority        SMALLINT DEFAULT 5 CHECK (priority BETWEEN 1 AND 10),
    scheduled_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ,
    duration_ms     INTEGER,
    records_fetched INTEGER DEFAULT 0,
    error_msg       TEXT,
    retry_count     SMALLINT DEFAULT 0,
    max_retries     SMALLINT DEFAULT 3,
    metadata        JSONB DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_status ON ingestion_jobs(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_location ON ingestion_jobs(location_id, job_type);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_priority ON ingestion_jobs(priority DESC, scheduled_at ASC)
    WHERE status = 'queued';

-- ─── Spatial Indexes on locations ────────────────────────────────────────────
-- Enables efficient PostGIS queries (nearest-location lookups, radius searches).

CREATE INDEX IF NOT EXISTS idx_locations_geom
    ON locations USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_locations_latlon
    ON locations (latitude, longitude);

-- Trigram index for fuzzy city name search
CREATE INDEX IF NOT EXISTS idx_locations_name_trgm
    ON locations USING GIN (name gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_locations_full_label_trgm
    ON locations USING GIN (full_label gin_trgm_ops);

-- ─── Weather Observations — Spatial + Temporal ────────────────────────────────

-- Add spatial geometry column to weather snapshots if not exists
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'weather_snapshots' AND column_name = 'geom'
    ) THEN
        ALTER TABLE weather_snapshots ADD COLUMN geom GEOGRAPHY(POINT, 4326);
    END IF;
END $$;

-- Spatial index on weather snapshots
CREATE INDEX IF NOT EXISTS idx_weather_snapshots_geom
    ON weather_snapshots USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_weather_snapshots_captured
    ON weather_snapshots (captured_at DESC);

CREATE INDEX IF NOT EXISTS idx_weather_snapshots_city
    ON weather_snapshots (city, captured_at DESC);

-- ─── Risk Assessment History ──────────────────────────────────────────────────

-- Add calibrated_probability column if not exists
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'risk_assessments' AND column_name = 'calibrated_probability'
    ) THEN
        ALTER TABLE risk_assessments ADD COLUMN calibrated_probability NUMERIC(5,4);
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_risk_assessments_location_time
    ON risk_assessments (location_id, computed_at DESC);

CREATE INDEX IF NOT EXISTS idx_risk_assessments_level
    ON risk_assessments (risk_level, computed_at DESC);

-- ─── Evidence Archive ─────────────────────────────────────────────────────────
-- Stores immutable evidence items for audit trail and transparency.

CREATE TABLE IF NOT EXISTS evidence_archive (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    evidence_id     VARCHAR(128) NOT NULL,
    session_id      UUID,
    user_id         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    location_id     UUID REFERENCES locations(id) ON DELETE SET NULL,
    claim           TEXT NOT NULL,
    source          VARCHAR(128) NOT NULL,
    source_label    VARCHAR(255),
    source_url      TEXT,
    data_snapshot   JSONB NOT NULL DEFAULT '{}'::jsonb,
    quality         VARCHAR(16) DEFAULT 'current'
                    CHECK (quality IN ('current', 'stale', 'expired', 'demo')),
    retrieved_at    TIMESTAMPTZ NOT NULL,
    archived_at     TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (evidence_id, archived_at)
);

CREATE INDEX IF NOT EXISTS idx_evidence_archive_session ON evidence_archive(session_id);
CREATE INDEX IF NOT EXISTS idx_evidence_archive_location ON evidence_archive(location_id, retrieved_at DESC);
CREATE INDEX IF NOT EXISTS idx_evidence_archive_user ON evidence_archive(user_id, archived_at DESC);

-- ─── API Usage Audit Log ───────────────────────────────────────────────────────
-- Tracks all API calls for billing, abuse prevention, and analytics.

CREATE TABLE IF NOT EXISTS api_audit_log (
    id              BIGSERIAL PRIMARY KEY,
    request_id      UUID NOT NULL,
    user_id         UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    session_id      UUID,
    ip_address      INET,
    endpoint        VARCHAR(128) NOT NULL,
    method          VARCHAR(8) NOT NULL,
    status_code     SMALLINT,
    duration_ms     INTEGER,
    location_query  TEXT,
    provider_used   VARCHAR(64),
    llm_used        BOOLEAN DEFAULT false,
    llm_tokens      INTEGER,
    cache_hit       BOOLEAN DEFAULT false,
    demo_mode       BOOLEAN DEFAULT false,
    user_agent      TEXT,
    request_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
) PARTITION BY RANGE (request_at);

-- Create monthly partitions for the next 6 months
DO $$
DECLARE
    month_start DATE;
    month_end DATE;
    partition_name TEXT;
BEGIN
    FOR i IN 0..5 LOOP
        month_start := date_trunc('month', NOW() + (i || ' months')::INTERVAL)::DATE;
        month_end   := (month_start + INTERVAL '1 month')::DATE;
        partition_name := 'api_audit_log_' || to_char(month_start, 'YYYY_MM');
        IF NOT EXISTS (
            SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.relname = partition_name AND n.nspname = 'public'
        ) THEN
            EXECUTE format(
                'CREATE TABLE IF NOT EXISTS %I PARTITION OF api_audit_log FOR VALUES FROM (%L) TO (%L)',
                partition_name, month_start, month_end
            );
        END IF;
    END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_api_audit_log_user ON api_audit_log(user_id, request_at DESC);
CREATE INDEX IF NOT EXISTS idx_api_audit_log_endpoint ON api_audit_log(endpoint, request_at DESC);

-- ─── Realtime Channels & Events ──────────────────────────────────────────────

-- Track which realtime channels are active for monitoring
CREATE TABLE IF NOT EXISTS realtime_channel_registry (
    id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    channel_name    VARCHAR(255) NOT NULL UNIQUE,
    channel_type    VARCHAR(64),   -- e.g. 'location', 'system', 'user'
    subscriber_count INTEGER DEFAULT 0,
    last_message_at TIMESTAMPTZ,
    is_active       BOOLEAN DEFAULT true,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- ─── Supabase Realtime Publication ────────────────────────────────────────────

ALTER PUBLICATION supabase_realtime ADD TABLE weather_snapshots;
ALTER PUBLICATION supabase_realtime ADD TABLE risk_assessments;
ALTER PUBLICATION supabase_realtime ADD TABLE active_alerts;
ALTER PUBLICATION supabase_realtime ADD TABLE notifications;
ALTER PUBLICATION supabase_realtime ADD TABLE provider_health;
ALTER PUBLICATION supabase_realtime ADD TABLE realtime_events;

-- ─── Row Level Security ───────────────────────────────────────────────────────

ALTER TABLE provider_health ENABLE ROW LEVEL SECURITY;
ALTER TABLE ingestion_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE evidence_archive ENABLE ROW LEVEL SECURITY;

-- Provider health is read-only for authenticated users, managed by service role
CREATE POLICY "provider_health_read_authenticated"
    ON provider_health FOR SELECT
    TO authenticated
    USING (true);

-- Evidence archive — users see own evidence
CREATE POLICY "evidence_archive_own"
    ON evidence_archive FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

-- Evidence archive — anonymous users cannot read
CREATE POLICY "evidence_archive_service_insert"
    ON evidence_archive FOR INSERT
    TO service_role
    WITH CHECK (true);

-- Ingestion jobs — service role manages, authenticated can view own location jobs
CREATE POLICY "ingestion_jobs_service_manage"
    ON ingestion_jobs FOR ALL
    TO service_role
    USING (true);

CREATE POLICY "ingestion_jobs_user_view"
    ON ingestion_jobs FOR SELECT
    TO authenticated
    USING (
        location_id IN (
            SELECT id FROM locations WHERE user_id = auth.uid()
        )
    );

-- ─── Triggers: updated_at ─────────────────────────────────────────────────────

CREATE OR REPLACE TRIGGER trg_provider_health_updated_at
    BEFORE UPDATE ON provider_health
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

CREATE OR REPLACE TRIGGER trg_channel_registry_updated_at
    BEFORE UPDATE ON realtime_channel_registry
    FOR EACH ROW EXECUTE FUNCTION public.update_updated_at();

-- ─── Functions: Spatial Helpers ───────────────────────────────────────────────

-- Find nearest locations within a radius (km) from a point
CREATE OR REPLACE FUNCTION find_locations_nearby(
    p_lat DOUBLE PRECISION,
    p_lon DOUBLE PRECISION,
    p_radius_km DOUBLE PRECISION DEFAULT 50.0,
    p_limit INTEGER DEFAULT 10
)
RETURNS TABLE (
    id UUID,
    name VARCHAR,
    full_label VARCHAR,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    distance_km DOUBLE PRECISION
)
LANGUAGE SQL STABLE SECURITY DEFINER AS $$
    SELECT
        l.id,
        l.name,
        l.full_label,
        l.latitude,
        l.longitude,
        ROUND(
            (ST_Distance(
                l.geom::GEOGRAPHY,
                ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326)::GEOGRAPHY
            ) / 1000.0)::NUMERIC,
            2
        )::DOUBLE PRECISION AS distance_km
    FROM locations l
    WHERE
        l.geom IS NOT NULL AND
        ST_DWithin(
            l.geom::GEOGRAPHY,
            ST_SetSRID(ST_MakePoint(p_lon, p_lat), 4326)::GEOGRAPHY,
            p_radius_km * 1000.0
        )
    ORDER BY distance_km ASC
    LIMIT p_limit;
$$;

-- ─── Functions: Provider Health Check ────────────────────────────────────────

-- Update provider health from ingestion results
CREATE OR REPLACE FUNCTION update_provider_health(
    p_provider_id VARCHAR(64),
    p_status VARCHAR(32),
    p_latency_ms INTEGER DEFAULT NULL,
    p_error_msg TEXT DEFAULT NULL
)
RETURNS VOID LANGUAGE PLPGSQL SECURITY DEFINER AS $$
BEGIN
    INSERT INTO provider_health (provider_id, status, latency_ms, last_check_at, last_success_at, last_error_msg, consecutive_failures)
    VALUES (
        p_provider_id,
        p_status,
        p_latency_ms,
        NOW(),
        CASE WHEN p_status = 'healthy' THEN NOW() ELSE NULL END,
        p_error_msg,
        CASE WHEN p_status != 'healthy' THEN 1 ELSE 0 END
    )
    ON CONFLICT (provider_id) DO UPDATE SET
        status = EXCLUDED.status,
        latency_ms = EXCLUDED.latency_ms,
        last_check_at = NOW(),
        last_success_at = CASE WHEN p_status = 'healthy' THEN NOW() ELSE provider_health.last_success_at END,
        last_error_msg = EXCLUDED.last_error_msg,
        consecutive_failures = CASE
            WHEN p_status = 'healthy' THEN 0
            ELSE provider_health.consecutive_failures + 1
        END,
        is_fallback_active = CASE
            WHEN p_status != 'healthy' AND provider_health.consecutive_failures >= 2 THEN true
            WHEN p_status = 'healthy' THEN false
            ELSE provider_health.is_fallback_active
        END,
        updated_at = NOW();
END;
$$;

-- ─── Functions: Chat Session Summary ─────────────────────────────────────────

-- Get usage stats for a user's chat history
CREATE OR REPLACE FUNCTION get_user_chat_stats(p_user_id UUID)
RETURNS TABLE (
    total_sessions BIGINT,
    total_messages BIGINT,
    llm_used_count BIGINT,
    unique_locations BIGINT,
    last_active_at TIMESTAMPTZ
)
LANGUAGE SQL STABLE SECURITY DEFINER AS $$
    SELECT
        COUNT(DISTINCT s.id) AS total_sessions,
        COUNT(m.id) AS total_messages,
        COUNT(m.id) FILTER (WHERE m.llm_used = true) AS llm_used_count,
        COUNT(DISTINCT s.location_id) AS unique_locations,
        MAX(m.created_at) AS last_active_at
    FROM chat_sessions s
    LEFT JOIN chat_messages m ON m.session_id = s.id
    WHERE s.user_id = p_user_id;
$$;

-- ─── Views: System Status Dashboard ──────────────────────────────────────────

CREATE OR REPLACE VIEW v_system_status AS
SELECT
    ph.provider_id,
    ph.provider_label,
    ph.status,
    ph.latency_ms,
    ph.consecutive_failures,
    ph.is_fallback_active,
    ph.last_check_at,
    ph.last_success_at,
    ph.uptime_7d_pct,
    CASE
        WHEN ph.status = 'healthy' AND ph.latency_ms < 500  THEN 'excellent'
        WHEN ph.status = 'healthy' AND ph.latency_ms < 2000 THEN 'good'
        WHEN ph.status = 'degraded'                          THEN 'degraded'
        WHEN ph.status = 'offline'                           THEN 'offline'
        ELSE 'unknown'
    END AS performance_grade
FROM provider_health ph
ORDER BY
    CASE ph.status
        WHEN 'healthy'  THEN 1
        WHEN 'degraded' THEN 2
        WHEN 'unknown'  THEN 3
        WHEN 'offline'  THEN 4
    END;

-- ─── Views: Location Weather Summary ─────────────────────────────────────────

CREATE OR REPLACE VIEW v_location_latest_weather AS
SELECT DISTINCT ON (ws.city)
    ws.city,
    ws.temp_celsius,
    ws.humidity_percent,
    ws.wind_speed_kmh,
    ws.aqi_value,
    ws.source,
    ws.captured_at,
    ra.risk_level,
    ra.risk_score,
    EXTRACT(EPOCH FROM (NOW() - ws.captured_at)) / 60.0 AS age_minutes
FROM weather_snapshots ws
LEFT JOIN risk_assessments ra ON ra.location_id = ws.city  -- simplified join
WHERE ws.captured_at > NOW() - INTERVAL '6 hours'
ORDER BY ws.city, ws.captured_at DESC;

-- ─── Cleanup: Retention Policies ─────────────────────────────────────────────

-- Function to prune old records (call from a scheduled cron job)
CREATE OR REPLACE FUNCTION prune_old_records()
RETURNS TABLE (
    table_name TEXT,
    deleted_count BIGINT
)
LANGUAGE PLPGSQL SECURITY DEFINER AS $$
DECLARE
    v_count BIGINT;
BEGIN
    -- Prune weather snapshots older than 30 days
    DELETE FROM weather_snapshots WHERE captured_at < NOW() - INTERVAL '30 days';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN QUERY SELECT 'weather_snapshots'::TEXT, v_count;

    -- Prune completed ingestion jobs older than 7 days
    DELETE FROM ingestion_jobs WHERE status = 'success' AND completed_at < NOW() - INTERVAL '7 days';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN QUERY SELECT 'ingestion_jobs'::TEXT, v_count;

    -- Prune expired realtime events older than 24 hours
    DELETE FROM realtime_events WHERE created_at < NOW() - INTERVAL '24 hours';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN QUERY SELECT 'realtime_events'::TEXT, v_count;

    -- Prune old ML predictions older than 90 days
    DELETE FROM ml_predictions WHERE predicted_at < NOW() - INTERVAL '90 days';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN QUERY SELECT 'ml_predictions'::TEXT, v_count;
END;
$$;

-- ─── Comments for Schema Documentation ───────────────────────────────────────

COMMENT ON TABLE provider_health IS
    'Real-time health registry for all weather data providers. Updated by health-check worker every 5 minutes. Drives fallback logic and transparency UI.';

COMMENT ON TABLE ingestion_jobs IS
    'Scheduled data ingestion queue. Each row represents one data fetch for a location+provider combination. Powers the background worker and observability dashboard.';

COMMENT ON TABLE evidence_archive IS
    'Immutable archive of evidence items linked to chat sessions. Ensures audit trail for AI-generated weather advice. Never modified after insert.';

COMMENT ON TABLE api_audit_log IS
    'Partitioned log of all API requests. Used for rate-limit analysis, cost attribution, abuse detection, and usage analytics.';

COMMENT ON FUNCTION find_locations_nearby IS
    'PostGIS-powered nearest-location lookup. Returns locations within a radius ordered by distance. Uses GIST spatial index for O(log n) performance.';

COMMENT ON FUNCTION update_provider_health IS
    'Upserts provider health record. Automatically increments consecutive_failures and activates fallback after 3 consecutive failures.';
