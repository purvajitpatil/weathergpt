-- WeatherGPT v3 — Supabase Schema (PostGIS + RLS + Realtime)
-- PostgreSQL 16+ · idempotent (safe for docker init AND app migration runner)

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "postgis";

-- ──────────────────────────────────────────────────────────────────────────────
-- ENUMS
-- ──────────────────────────────────────────────────────────────────────────────

DO $$ BEGIN
  CREATE TYPE alert_severity AS ENUM ('green', 'yellow', 'orange', 'red');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE hazard_type AS ENUM (
    'heavy_rain', 'thunderstorm', 'cyclone', 'flood', 'extreme_heat',
    'cold_wave', 'lightning', 'strong_wind', 'fog', 'drought', 'wildfire',
    'air_quality', 'marine', 'other'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE risk_level AS ENUM ('low', 'moderate', 'high', 'extreme');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE data_quality AS ENUM ('current', 'stale', 'expired', 'demo');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE channel_type AS ENUM ('in_app', 'web_push', 'mobile_push', 'email', 'sms', 'whatsapp', 'telegram');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE notification_type AS ENUM ('alert', 'risk', 'forecast', 'daily_briefing', 'system', 'marketing');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE org_role AS ENUM ('owner', 'admin', 'manager', 'member', 'viewer');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE realtime_event_type AS ENUM (
    'weather.updated', 'forecast.updated', 'air_quality.updated', 'marine.updated',
    'risk.created', 'risk.updated', 'risk.resolved', 'alert.created', 'alert.updated',
    'alert.expired', 'notification.created', 'notification.read', 'chat.message.created',
    'chat.message.delta', 'chat.message.completed', 'chat.message.error',
    'location.updated', 'provider.online', 'provider.degraded', 'provider.offline',
    'system.healthy', 'system.degraded', 'presence.updated'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE ingestion_status AS ENUM ('queued', 'running', 'success', 'partial', 'failed');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE usage_metric AS ENUM (
    'weather_api', 'geocoding_api', 'ai_api', 'ai_tokens', 'notification_send',
    'storage_bytes', 'realtime_message'
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ──────────────────────────────────────────────────────────────────────────────
-- CORE: users & profiles
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email VARCHAR(255) UNIQUE,
    name VARCHAR(128),
    avatar_url TEXT,
    preferred_language VARCHAR(8) DEFAULT 'en',
    timezone VARCHAR(64) DEFAULT 'Asia/Kolkata',
    units VARCHAR(8) DEFAULT 'metric',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION public.update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ──────────────────────────────────────────────────────────────────────────────
-- LOCATIONS (PostGIS geography)
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS locations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    org_id UUID REFERENCES organizations(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    full_label VARCHAR(512),
    latitude DOUBLE PRECISION NOT NULL CHECK (latitude BETWEEN -90 AND 90),
    longitude DOUBLE PRECISION NOT NULL CHECK (longitude BETWEEN -180 AND 180),
    country_code CHAR(2),
    state VARCHAR(128),
    city VARCHAR(128),
    district VARCHAR(128),
    timezone VARCHAR(64) DEFAULT 'UTC',
    is_default BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_locations_user ON locations(user_id);
CREATE INDEX IF NOT EXISTS idx_locations_org ON locations(org_id);
CREATE INDEX IF NOT EXISTS idx_locations_geom ON locations USING GIST (
    ST_SetSRID(ST_MakePoint(longitude, latitude), 4326)
);

-- ──────────────────────────────────────────────────────────────────────────────
-- SAVED LOCATIONS
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS saved_locations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    label VARCHAR(255),
    is_default BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────────────────────────────────────
-- WEATHER DATA
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS weather_observations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    observed_at TIMESTAMPTZ NOT NULL,
    temperature_c DECIMAL(6,2),
    feels_like_c DECIMAL(6,2),
    humidity_percent SMALLINT CHECK (humidity_percent BETWEEN 0 AND 100),
    pressure_hpa DECIMAL(6,2),
    wind_speed_kmh DECIMAL(6,2),
    wind_direction_deg SMALLINT CHECK (wind_direction_deg BETWEEN 0 AND 359),
    wind_gust_kmh DECIMAL(6,2),
    precipitation_mm DECIMAL(7,3),
    precipitation_probability SMALLINT CHECK (precipitation_probability BETWEEN 0 AND 100),
    visibility_km DECIMAL(6,2),
    cloud_cover_percent SMALLINT CHECK (cloud_cover_percent BETWEEN 0 AND 100),
    uv_index SMALLINT,
    weather_code INTEGER,
    weather_text VARCHAR(128),
    is_day BOOLEAN,
    data_quality data_quality DEFAULT 'current',
    source VARCHAR(64) NOT NULL,
    data_version VARCHAR(64),
    provenance JSONB,
    captured_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (location_id, observed_at, source)
);

CREATE TABLE IF NOT EXISTS weather_forecasts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_until TIMESTAMPTZ,
    forecast_hours SMALLINT DEFAULT 168,
    source VARCHAR(64) NOT NULL,
    data_version VARCHAR(64),
    data_quality data_quality DEFAULT 'current',
    provenance JSONB,
    hourly_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    daily_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    CHECK (forecast_hours BETWEEN 1 AND 240),
    UNIQUE (location_id, generated_at, source)
);

CREATE TABLE IF NOT EXISTS weather_snapshots (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    snapshot_type VARCHAR(32) NOT NULL DEFAULT 'current',
    captured_at TIMESTAMPTZ DEFAULT NOW(),
    period_start TIMESTAMPTZ,
    period_end TIMESTAMPTZ,
    metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    source VARCHAR(64) NOT NULL,
    data_version VARCHAR(64),
    data_quality data_quality DEFAULT 'current',
    provenance JSONB,
    is_demo BOOLEAN NOT NULL DEFAULT false,
    CHECK (snapshot_type IN ('current', 'hourly', 'daily', 'historical', 'climate'))
);

-- ──────────────────────────────────────────────────────────────────────────────
-- AIR QUALITY
-- ────────────────────.                             ............................................
CREATE TABLE IF NOT EXISTS air_quality (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    observed_at TIMESTAMPTZ NOT NULL,
    us_aqi SMALLINT CHECK (us_aqi BETWEEN 0 AND 500),
    pm25 DECIMAL(7,2),
    pm10 DECIMAL(7,2),
    no2 DECIMAL(7,2),
    o3 DECIMAL(7,2),
    co DECIMAL(7,2),
    so2 DECIMAL(7,2),
    dust DECIMAL(7,2),
    aqi_label VARCHAR(32),
    pollen_count SMALLINT,
    pollen_level VARCHAR(32),
    data_quality data_quality DEFAULT 'current',
    source VARCHAR(64) NOT NULL,
    data_version VARCHAR(64),
    provenance JSONB,
    captured_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (location_id, observed_at, source)
);

-- ──────────────────────────────────────────────────────────────────────────────
-- MARINE WEATHER
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS marine_weather (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    observed_at TIMESTAMPTZ NOT NULL,
    wave_height_m DECIMAL(5,2),
    wave_direction_deg SMALLINT CHECK (wave_direction_deg BETWEEN 0 AND 359),
    wave_period_seconds DECIMAL(5,2),
    swell_height_m DECIMAL(5,2),
    swell_direction_deg SMALLINT,
    swell_period_seconds DECIMAL(5,2),
    sea_temperature_c DECIMAL(5,2),
    ocean_current_kmh DECIMAL(6,2),
    sea_level_mm DECIMAL(8,2),
    wind_speed_kmh DECIMAL(6,2),
    wind_gust_kmh DECIMAL(6,2),
    data_quality data_quality DEFAULT 'current',
    source VARCHAR(64) NOT NULL,
    data_version VARCHAR(64),
    provenance JSONB,
    captured_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (location_id, observed_at, source)
);

-- ────────────────────────────.........................................-- WEATHER ALERTS (replaces legacy `warnings`)
-- ────────────────────.........................................-- WEATHER ALERTS (replaces legacy `warnings`)

CREATE TABLE IF NOT EXISTS weather_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    external_id VARCHAR(64) UNIQUE,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    source VARCHAR(64) NOT NULL,
    source_label VARCHAR(255) NOT NULL,
    source_alert_id VARCHAR(64),
    hazard_type hazard_type NOT NULL,
    severity alert_severity NOT NULL,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    instructions JSONB,
    geometry GEOGRAPHY,
    affected_areas JSONB NOT NULL DEFAULT '[]'::jsonb,
    affected_districts JSONB NOT NULL DEFAULT '[]'::jsonb,
    issued_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    language VARCHAR(8) DEFAULT 'en',
    is_active BOOLEAN DEFAULT true,
    provenance JSONB,
    is_demo BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS alert_areas (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    alert_id UUID NOT NULL REFERENCES weather_alerts(id) ON DELETE CASCADE,
    area VARCHAR(255) NOT NULL,
    area_type VARCHAR(32) DEFAULT 'district',
    geometry GEOGRAPHY
);

-- ──────────────────────────────────────────────────────────────────────────────
-- RISK ASSESSMENTS & EVENTS
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS risk_assessments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    hazard_type hazard_type NOT NULL,
    risk_score SMALLINT NOT NULL CHECK (risk_score BETWEEN 0 AND 100),
    calibrated_probability DECIMAL(5,4) CHECK (calibrated_probability BETWEEN 0 AND 1),
    risk_level risk_level NOT NULL,
    reason_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
    factors JSONB NOT NULL DEFAULT '[]'::jsonb,
    official_alert_severity alert_severity,
    window_start TIMESTAMPTZ,
    window_end TIMESTAMPTZ,
    model_version VARCHAR(64),
    data_quality data_quality DEFAULT 'current',
    provenance JSONB,
    is_demo BOOLEAN NOT NULL DEFAULT false,
    valid_until TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS risk_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    assessment_id UUID REFERENCES risk_assessments(id) ON DELETE CASCADE,
    event_type VARCHAR(32) NOT NULL CHECK (event_type IN ('created', 'updated', 'resolved')),
    severity alert_severity,
    triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────────────────────────────────────
-- AI / CHAT / EVIDENCE
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS conversations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    session_id VARCHAR(128),
    location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
    language VARCHAR(8) DEFAULT 'en',
    model_used VARCHAR(64),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS messages (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content TEXT,
    structured_data JSONB,
    tool_calls JSONB,
    safety_issues JSONB,
    evidence JSONB,
    model_used VARCHAR(64),
    tokens_used INTEGER,
    latency_ms INTEGER,
    data_mode VARCHAR(8),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
    prompt TEXT NOT NULL,
    response TEXT,
    model_used VARCHAR(64),
    tokens_prompt INTEGER,
    tokens_completion INTEGER,
    latency_ms INTEGER,
    cost_usd DECIMAL(12,6),
    safety_issues JSONB,
    data_mode VARCHAR(8),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS evidence (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    conversation_id UUID REFERENCES conversations(id) ON DELETE CASCADE,
    message_id UUID REFERENCES messages(id) ON DELETE CASCADE,
    claim TEXT NOT NULL,
    source VARCHAR(64) NOT NULL,
    source_label VARCHAR(255) NOT NULL,
    source_url TEXT,
    source_id VARCHAR(64),
    retrieved_at TIMESTAMPTZ NOT NULL,
    valid_from TIMESTAMPTZ,
    valid_until TIMESTAMPTZ,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    quality data_quality NOT NULL DEFAULT 'current',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────────────────────────────────────
-- AGRICULTURE
-- ──────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS crop_profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    crop VARCHAR(64) NOT NULL,
    stage VARCHAR(64) NOT NULL,
    rule_json JSONB NOT NULL,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agriculture_profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    crop VARCHAR(64),
    growth_stage VARCHAR(64),
    sowing_date DATE,
    soil_type VARCHAR(64),
    irrigation_available BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS advisories (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    agriculture_profile_id UUID REFERENCES agriculture_profiles(id) ON DELETE CASCADE,
    advisory_type VARCHAR(32) NOT NULL CHECK (advisory_type IN ('weather_derived', 'professional_agronomic')),
    crop VARCHAR(64),
    stage VARCHAR(64),
    action TEXT NOT NULL,
    action_reason TEXT NOT NULL,
    reason_codes JSONB DEFAULT '[]'::jsonb,
    risk_level risk_level,
    window_start TIMESTAMPTZ,
    window_end TIMESTAMPTZ,
    evidence_refs JSONB DEFAULT '[]'::jsonb,
    disclaimer TEXT,
    data_quality data_quality DEFAULT 'current',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ────────────────────.........................................-- NOTIFICATIONS
-- ────────.........................................-- NOTIFICATIONS

CREATE TABLE IF NOT EXISTS notification_preferences (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    notification_type notification_type NOT NULL DEFAULT 'alert',
    channel channel_type NOT NULL DEFAULT 'in_app',
    quiet_hours_start TIME,
    quiet_hours_end TIME,
    severity_min alert_severity DEFAULT 'yellow',
    is_enabled BOOLEAN DEFAULT true,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    type notification_type NOT NULL,
    title VARCHAR(255) NOT NULL,
    body TEXT NOT NULL,
    channel channel_type NOT NULL,
    payload JSONB DEFAULT '{}'::jsonb,
    related_alert_id UUID REFERENCES weather_alerts(id) ON DELETE SET NULL,
    related_risk_id UUID REFERENCES risk_assessments(id) ON DELETE SET NULL,
    is_read BOOLEAN DEFAULT false,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notification_deliveries (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    notification_id UUID NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
    channel channel_type NOT NULL,
    recipient_hash TEXT,
    status VARCHAR(16) NOT NULL CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'bounced')),
    provider VARCHAR(64),
    provider_message_id VARCHAR(255),
    error_message TEXT,
    sent_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ──────────────────────────────────────────────────────────────────────────────
-- ORGANIZATIONS
-- ────────────────────.........................................-- ORGANIZATIONS

CREATE TABLE IF NOT EXISTS organizations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    slug VARCHAR(128) UNIQUE,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organization_members (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    role org_role NOT NULL DEFAULT 'member',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS organization_sites (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    org_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    location_id UUID NOT NULL REFERENCES locations(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ────────────────────.........................................-- DATA SOURCES & INGESTION
-- ────────.........................................-- DATA SOURCES & INGESTION

CREATE TABLE IF NOT EXISTS data_sources (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    provider VARCHAR(64) NOT NULL UNIQUE,
    label VARCHAR(255) NOT NULL,
    category VARCHAR(32) NOT NULL,
    license VARCHAR(255),
    commercial_use BOOLEAN DEFAULT true,
    quota_limit INTEGER,
    quota_period VARCHAR(32),
    update_frequency_minutes SMALLINT DEFAULT 60,
    coverage VARCHAR(255),
    attribution TEXT,
    is_demo BOOLEAN NOT NULL DEFAULT false,
    status VARCHAR(16) DEFAULT 'unknown',
    last_success_at TIMESTAMPTZ,
    last_error TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ingestion_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    source_id UUID REFERENCES data_sources(id) ON DELETE SET NULL,
    worker_name VARCHAR(64) NOT NULL,
    status ingestion_status NOT NULL DEFAULT 'queued',
    items_total INTEGER DEFAULT 0,
    items_processed INTEGER DEFAULT 0,
    items_failed INTEGER DEFAULT 0,
    last_error TEXT,
    started_at TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    metadata JSONB DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS provider_health (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    source_id UUID NOT NULL REFERENCES data_sources(id) ON DELETE CASCADE,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status VARCHAR(16) NOT NULL CHECK (status IN ('ok', 'degraded', 'down')),
    latency_ms INTEGER,
    error TEXT,
    metadata JSONB DEFAULT '{}'::jsonb
);

-- ────────────────────.........................................-- MODELS & PREDICTIONS
-- ────.........................................-- MODELS & PREDICTIONS

CREATE TABLE IF NOT EXISTS model_versions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(64) NOT NULL,
    type VARCHAR(32) NOT NULL,
    version VARCHAR(32) NOT NULL,
    training_data_source VARCHAR(255) NOT NULL,
    training_data_note TEXT,
    is_active BOOLEAN DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS model_predictions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    location_id UUID REFERENCES locations(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    model_version_id UUID NOT NULL REFERENCES model_versions(id) ON DELETE SET NULL,
    model_version VARCHAR(64) NOT NULL,
    location VARCHAR(255) NOT NULL,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    risk_score SMALLINT CHECK (risk_score BETWEEN 0 AND 100),
    calibrated_probability DECIMAL(5,4),
    risk_level risk_level,
    contributing_factors JSONB,
    input_features JSONB,
    is_demo BOOLEAN NOT NULL DEFAULT false,
    predicted_at TIMESTAMPTZ DEFAULT NOW()
);

-- ────.........................................-- USAGE & AUDIT
-- ...........................................-- USAGE & AUDIT

CREATE TABLE IF NOT EXISTS usage_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    metric usage_metric NOT NULL,
    source VARCHAR(64),
    quantity INTEGER DEFAULT 1,
    unit_value DECIMAL(18,6),
    cost_usd DECIMAL(12,6),
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    actor_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    action VARCHAR(64) NOT NULL,
    resource_type VARCHAR(64),
    resource_id UUID,
    metadata JSONB DEFAULT '{}'::jsonb,
    ip_address INET,
    user_agent TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ────.........................................-- REALTIME EVENTS
-- ...........................................-- REALTIME EVENTS

CREATE TABLE IF NOT EXISTS realtime_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    event_type realtime_event_type NOT NULL,
    entity_type VARCHAR(64) NOT NULL,
    entity_id UUID,
    org_id UUID REFERENCES organizations(id) ON DELETE SET NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- ────.........................................-- LEGACY TABLE SHIM (v2 compatibility)
-- ...........................................-- LEGACY TABLE SHIM (v2 compatibility)

-- Legacy tables kept for v2 compatibility during transition
CREATE TABLE IF NOT EXISTS warnings (
    LIKE weather_alerts INCLUDING ALL
);

CREATE TABLE IF NOT EXISTS alerts_sent (
    LIKE notifications INCLUDING ALL
);

CREATE TABLE IF NOT EXISTS ml_predictions (
    LIKE model_predictions INCLUDING ALL
);

CREATE TABLE IF NOT EXISTS forecasts (
    LIKE weather_forecasts INCLUDING ALL
);

CREATE TABLE IF NOT EXISTS users (
    LIKE profiles INCLUDING ALL
);

-- Triggers to sync legacy tables to new ones
CREATE OR REPLACE FUNCTION sync_legacy_to_new()
RETURNS TRIGGER AS $$
BEGIN
    -- This function does nothing - legacy tables are read-only mirrors
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ────.........................................-- ROW LEVEL SECURITY (RLS)
-- ...........................................-- ROW LEVEL SECURITY (RLS)

DO $$
DECLARE
    t text;
BEGIN
    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
             AND tablename NOT IN ('schema_migrations', 'auth', 'storage')
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    END LOOP;
END $$;

-- Helper functions for RLS
CREATE OR REPLACE FUNCTION is_signed_in() RETURNS BOOLEAN AS $$
    SELECT auth.uid() IS NOT NULL;
$$ LANGUAGE SQL STABLE;

CREATE OR REPLACE FUNCTION org_member(org_id UUID) RETURNS BOOLEAN AS $$
    SELECT EXISTS (
        SELECT 1 FROM organization_members om
        WHERE om.org_id = org_id AND om.user_id = auth.uid()
    );
$$ LANGUAGE SQL STABLE;

CREATE OR REPLACE FUNCTION org_owner(org_id UUID) RETURNS BOOLEAN AS $$
    SELECT EXISTS (
        SELECT 1 FROM organizations o
        WHERE o.id = org_id AND o.owner_id = auth.uid()
    );
$$ LANGUAGE SQL STABLE;

-- RLS Policies - profiles (self only)
CREATE POLICY "profiles_self_read" ON profiles FOR SELECT USING (id = auth.uid());
CREATE POLICY "profiles_self_write" ON profiles FOR ALL USING (id = auth.uid()) WITH CHECK (id = auth.uid());

-- locations (self or org member)
CREATE POLICY "locations_self_read" ON locations FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "locations_self_write" ON locations FOR ALL USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- saved_locations (self only)
CREATE POLICY "saved_locations_self_read" ON saved_locations FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "saved_locations_self_write" ON saved_locations FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- weather_observations (self or org member)
CREATE POLICY "weather_observations_self_read" ON weather_observations FOR SELECT USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_observations.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));
CREATE POLICY "weather_observations_self_write" ON weather_observations FOR ALL USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_observations.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_observations.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));

-- weather_forecasts (self or org member)
CREATE POLICY "weather_forecasts_self_read" ON weather_forecasts FOR SELECT USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_forecasts.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));
CREATE POLICY "weather_forecasts_self_write" ON weather_forecasts FOR ALL USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_forecasts.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_forecasts.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));

-- weather_snapshots (self or org member)
CREATE POLICY "weather_snapshots_self_read" ON weather_snapshots FOR SELECT USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_snapshots.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));
CREATE POLICY "weather_snapshots_self_write" ON weather_snapshots FOR ALL USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_snapshots.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = weather_snapshots.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));

-- air_quality (self or org member)
CREATE POLICY "air_quality_self_read" ON air_quality FOR SELECT USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = air_quality.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));
CREATE POLICY "air_quality_self_write" ON air_quality FOR ALL USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = air_quality.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = air_quality.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));

-- marine_weather (self or org member)
CREATE POLICY "marine_weather_self_read" ON marine_weather FOR SELECT USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = marine_weather.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));
CREATE POLICY "marine_weather_self_write" ON marine_weather FOR ALL USING (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = marine_weather.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR EXISTS (SELECT 1 FROM organization_members om JOIN locations l ON l.id = marine_weather.location_id WHERE om.org_id = l.org_id AND om.user_id = auth.uid()));

-- weather_alerts (public for non-demo, self/org for demo)
CREATE POLICY "weather_alerts_public_read" ON weather_alerts FOR SELECT USING (is_demo = false);
CREATE POLICY "weather_alerts_self_read" ON weather_alerts FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "weather_alerts_org_write" ON weather_alerts FOR ALL USING (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- risk_assessments (self or org member)
CREATE POLICY "risk_assessments_self_read" ON risk_assessments FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "risk_assessments_self_write" ON risk_assessments FOR ALL USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- risk_events (self or org member via assessment)
CREATE POLICY "risk_events_self_read" ON risk_events FOR SELECT USING (EXISTS (SELECT 1 FROM risk_assessments ra WHERE ra.id = risk_events.assessment_id AND (ra.user_id = auth.uid() OR ra.org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()))));
CREATE POLICY "risk_events_self_write" ON risk_events FOR ALL USING (EXISTS (SELECT 1 FROM risk_assessments ra WHERE ra.id = risk_events.assessment_id AND (ra.user_id = auth.uid() OR ra.org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())))) WITH CHECK (EXISTS (SELECT 1 FROM risk_assessments ra WHERE ra.id = risk_events.assessment_id AND (ra.user_id = auth.uid() OR ra.org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()))));

-- conversations / messages / ai_runs / evidence (self only)
CREATE POLICY "conversations_self_read" ON conversations FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "conversations_self_write" ON conversations FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "messages_self_read" ON messages FOR SELECT USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()));
CREATE POLICY "messages_self_write" ON messages FOR ALL USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = messages.conversation_id AND c.user_id = auth.uid())) WITH CHECK (EXISTS (SELECT 1 FROM conversations c WHERE c.id = messages.conversation_id AND c.user_id = auth.uid()));

CREATE POLICY "ai_runs_self_read" ON ai_runs FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "ai_runs_self_write" ON ai_runs FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "evidence_self_read" ON evidence FOR SELECT USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = evidence.conversation_id AND c.user_id = auth.uid()));
CREATE POLICY "evidence_self_write" ON evidence FOR ALL USING (EXISTS (SELECT 1 FROM conversations c WHERE c.id = evidence.conversation_id AND c.user_id = auth.uid())) WITH CHECK (EXISTS (SELECT 1 FROM conversations c WHERE c.id = evidence.conversation_id AND c.user_id = auth.uid()));

-- crop_profiles (public read)
CREATE POLICY "crop_profiles_public_read" ON crop_profiles FOR SELECT USING (TRUE);

-- agriculture_profiles / advisories (self or org member)
CREATE POLICY "agriculture_profiles_self_read" ON agriculture_profiles FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "agriculture_profiles_self_write" ON agriculture_profiles FOR ALL USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

CREATE POLICY "advisories_self_read" ON advisories FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "advisories_self_write" ON advisories FOR ALL USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- notification_preferences / notifications / deliveries (self only)
CREATE POLICY "notification_preferences_self_read" ON notification_preferences FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "notification_preferences_self_write" ON notification_preferences FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "notifications_self_read" ON notifications FOR SELECT USING (user_id = auth.uid());
CREATE POLICY "notifications_self_write" ON notifications FOR ALL USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

CREATE POLICY "notification_deliveries_self_read" ON notification_deliveries FOR SELECT USING (EXISTS (SELECT 1 FROM notifications n WHERE n.id = notification_deliveries.notification_id AND n.user_id = auth.uid()));
CREATE POLICY "notification_deliveries_self_write" ON notification_deliveries FOR ALL USING (EXISTS (SELECT 1 FROM notifications n WHERE n.id = notification_deliveries.notification_id AND n.user_id = auth.uid())) WITH CHECK (EXISTS (SELECT 1 FROM notifications n WHERE n.id = notification_deliveries.notification_id AND n.user_id = auth.uid()));

-- organizations / members / sites (owner or member)
CREATE POLICY "organizations_owner_read" ON organizations FOR SELECT USING (owner_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "organizations_owner_write" ON organizations FOR ALL USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

CREATE POLICY "organization_members_read" ON organization_members FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "organization_members_write" ON organization_members FOR ALL USING (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

CREATE POLICY "organization_sites_read" ON organization_sites FOR SELECT USING (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "organization_sites_write" ON organization_sites FOR ALL USING (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- data_sources (public read)
CREATE POLICY "data_sources_public_read" ON data_sources FOR SELECT USING (TRUE);

-- ingestion_runs / provider_health (org members read)
CREATE POLICY "ingestion_runs_org_read" ON ingestion_runs FOR SELECT USING (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()) OR EXISTS (SELECT 1 FROM data_sources ds WHERE ds.id = ingestion_runs.source_id AND ds.is_demo = false));
CREATE POLICY "provider_health_org_read" ON provider_health FOR SELECT USING (EXISTS (SELECT 1 FROM data_sources ds WHERE ds.id = provider_health.source_id AND (ds.is_demo = false OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()))));

-- model_versions (public read)
CREATE POLICY "model_versions_public_read" ON model_versions FOR SELECT USING (TRUE);

-- model_predictions (self or org member)
CREATE POLICY "model_predictions_self_read" ON model_predictions FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));
CREATE POLICY "model_predictions_self_write" ON model_predictions FOR ALL USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid())) WITH CHECK (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- usage_events (self/org read)
CREATE POLICY "usage_events_self_read" ON usage_events FOR SELECT USING (user_id = auth.uid() OR org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()));

-- audit_logs (admin only - restricted)
CREATE POLICY "audit_logs_admin_restricted" ON audit_logs FOR SELECT USING (FALSE);

-- realtime_events (org members read)
CREATE POLICY "realtime_events_org_read" ON realtime_events FOR SELECT USING (org_id IN (SELECT org_id FROM organization_members WHERE user_id = auth.uid()) OR user_id = auth.uid());

-- ────.........................................-- GRANTS
-- ...........................................-- GRANTS

DO $$
DECLARE
    tbl text;
    seq text;
BEGIN
    FOR tbl IN SELECT tablename FROM pg_tables WHERE schemaname = 'public'
             AND tablename NOT IN ('schema_migrations', 'auth', 'storage')
    LOOP
        FOR seq IN SELECT sequencename FROM pg_sequences WHERE schemaname = 'public'
                  AND sequencename LIKE tbl || '%'
        LOOP
            EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE public.%I TO anon, authenticated', seq);
        END LOOP;
    END LOOP;
END $$;

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO anon, authenticated;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;

COMMENT ON SCHEMA public IS 'WeatherGPT v3 schema. All tables have RLS enabled. Auth via supabase.auth.*.';