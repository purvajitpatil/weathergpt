-- WeatherGPT Production Schema — Migration 003
-- Weather data · Alerts · Risk · Conversations

-- ═══════════════════════════════════════════════════════════════════════════════
-- WEATHER OBSERVATIONS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS weather_observations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  timezone VARCHAR(64),
  provider VARCHAR(64) NOT NULL,
  temperature_c DOUBLE PRECISION,
  feels_like_c DOUBLE PRECISION,
  humidity_pct DOUBLE PRECISION,
  wind_speed_kmh DOUBLE PRECISION,
  wind_direction_deg DOUBLE PRECISION,
  wind_gust_kmh DOUBLE PRECISION,
  pressure_hpa DOUBLE PRECISION,
  cloud_cover_pct DOUBLE PRECISION,
  visibility_km DOUBLE PRECISION,
  uv_index DOUBLE PRECISION,
  precipitation_mm DOUBLE PRECISION,
  dew_point_c DOUBLE PRECISION,
  weather_code INT,
  weather_text VARCHAR(256),
  is_day BOOLEAN,
  raw JSONB,
  retrieved_at TIMESTAMPTZ DEFAULT NOW(),
  valid_from TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  is_demo BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_wx_obs_location ON weather_observations(latitude, longitude, retrieved_at DESC);
CREATE INDEX idx_wx_obs_location_id ON weather_observations(location_id, retrieved_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- WEATHER FORECASTS (hourly + daily)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS weather_forecasts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  timezone VARCHAR(64),
  provider VARCHAR(64) NOT NULL,
  model VARCHAR(64),
  hourly JSONB,
  daily JSONB,
  raw JSONB,
  retrieved_at TIMESTAMPTZ DEFAULT NOW(),
  valid_from TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  is_demo BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_wx_fc_location ON weather_forecasts(latitude, longitude, retrieved_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- WEATHER SNAPSHOTS (denormalized current state per location)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS weather_snapshots (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  city VARCHAR(128) NOT NULL,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  temp_celsius DECIMAL(5,2),
  feels_like_celsius DECIMAL(5,2),
  condition VARCHAR(128),
  humidity_percent SMALLINT,
  wind_speed_kmh DECIMAL(5,2),
  aqi_value SMALLINT,
  aqi_label VARCHAR(32),
  forecast_json JSONB,
  source VARCHAR(64) DEFAULT 'open-meteo',
  data_version VARCHAR(64),
  provenance JSONB,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  captured_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_snapshots_city ON weather_snapshots(city, captured_at DESC);
CREATE INDEX idx_snapshots_location ON weather_snapshots(location_id, captured_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- AIR QUALITY
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS air_quality_observations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  provider VARCHAR(64) NOT NULL,
  us_aqi DOUBLE PRECISION,
  pm25 DOUBLE PRECISION,
  pm10 DOUBLE PRECISION,
  o3 DOUBLE PRECISION,
  no2 DOUBLE PRECISION,
  so2 DOUBLE PRECISION,
  co DOUBLE PRECISION,
  dust DOUBLE PRECISION,
  uv_index DOUBLE PRECISION,
  data_type VARCHAR(16) DEFAULT 'forecast',  -- observed | forecast | estimated
  raw JSONB,
  retrieved_at TIMESTAMPTZ DEFAULT NOW(),
  valid_from TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_aq_location ON air_quality_observations(latitude, longitude, retrieved_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- MARINE WEATHER
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS marine_weather (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  provider VARCHAR(64) NOT NULL,
  wave_height_m DOUBLE PRECISION,
  wave_direction_deg DOUBLE PRECISION,
  wave_period_s DOUBLE PRECISION,
  swell_height_m DOUBLE PRECISION,
  sea_surface_temp_c DOUBLE PRECISION,
  ocean_current_speed_kmh DOUBLE PRECISION,
  sea_level_m DOUBLE PRECISION,
  sea_condition VARCHAR(64),
  raw JSONB,
  retrieved_at TIMESTAMPTZ DEFAULT NOW(),
  valid_from TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_marine_location ON marine_weather(latitude, longitude, retrieved_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- WEATHER ALERTS / WARNINGS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS weather_alerts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  source VARCHAR(64) NOT NULL,
  source_alert_id VARCHAR(128),
  hazard_type VARCHAR(32),
  severity VARCHAR(16) NOT NULL CHECK (severity IN ('green', 'yellow', 'orange', 'red', 'watch', 'alert', 'warning')),
  title VARCHAR(255) NOT NULL,
  description TEXT,
  instructions TEXT,
  geometry JSONB,
  affected_areas JSONB,
  affected_districts JSONB,
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  issued_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  is_active BOOLEAN DEFAULT true,
  dedupe_key VARCHAR(256),
  provenance JSONB,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TRIGGER alerts_updated_at BEFORE UPDATE ON weather_alerts FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE INDEX idx_alerts_active ON weather_alerts(is_active, severity) WHERE is_active = true;
CREATE INDEX idx_alerts_location ON weather_alerts(latitude, longitude, is_active) WHERE is_active = true;
CREATE INDEX idx_alerts_dedupe ON weather_alerts(dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Alert areas (for spatial matching)
CREATE TABLE IF NOT EXISTS alert_areas (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  alert_id UUID NOT NULL REFERENCES weather_alerts(id) ON DELETE CASCADE,
  area VARCHAR(255) NOT NULL,
  area_type VARCHAR(32) DEFAULT 'district',
  geom GEOMETRY(Geometry, 4326)
);
CREATE INDEX idx_alert_areas_geom ON alert_areas USING GIST(geom);
CREATE INDEX idx_alert_areas_area ON alert_areas(area);

-- ═══════════════════════════════════════════════════════════════════════════════
-- RISK ASSESSMENTS (independent per hazard type)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS risk_assessments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  hazard_type VARCHAR(32) NOT NULL,  -- flood | heavy_rain | heat | wind | lightning | landslide | visibility | marine
  score DOUBLE PRECISION CHECK (score BETWEEN 0 AND 100),
  severity VARCHAR(16) CHECK (severity IN ('low', 'moderate', 'high', 'extreme')),
  confidence DOUBLE PRECISION CHECK (confidence BETWEEN 0 AND 1),
  evidence JSONB,
  model_version VARCHAR(64),
  factors JSONB,
  calculated_at TIMESTAMPTZ DEFAULT NOW(),
  valid_until TIMESTAMPTZ,
  is_active BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_risk_location ON risk_assessments(latitude, longitude, hazard_type, calculated_at DESC);
CREATE INDEX idx_risk_active ON risk_assessments(is_active, hazard_type) WHERE is_active = true;

-- Risk events (change log)
CREATE TABLE IF NOT EXISTS risk_events (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  assessment_id UUID REFERENCES risk_assessments(id) ON DELETE SET NULL,
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  hazard_type VARCHAR(32) NOT NULL,
  event_type VARCHAR(16) NOT NULL,  -- created | updated | resolved
  previous_severity VARCHAR(16),
  new_severity VARCHAR(16),
  previous_score DOUBLE PRECISION,
  new_score DOUBLE PRECISION,
  evidence JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_risk_events_time ON risk_events(created_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- ML PREDICTIONS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS ml_predictions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  location VARCHAR(255) NOT NULL,
  latitude DECIMAL(9,6),
  longitude DECIMAL(9,6),
  model_version VARCHAR(32) NOT NULL,
  risk_score SMALLINT CHECK (risk_score BETWEEN 0 AND 100),
  risk_level VARCHAR(16) CHECK (risk_level IN ('low', 'moderate', 'high', 'extreme')),
  probability REAL,
  contributing_factors JSONB,
  input_features JSONB,
  is_extrapolation BOOLEAN DEFAULT false,
  is_demo BOOLEAN NOT NULL DEFAULT false,
  predicted_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_ml_pred_location ON ml_predictions(location, predicted_at DESC);

-- ═══════════════════════════════════════════════════════════════════════════════
-- CONVERSATIONS & MESSAGES
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS conversations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  session_id VARCHAR(128),
  title VARCHAR(255),
  location VARCHAR(255),
  language VARCHAR(8) DEFAULT 'en',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TRIGGER conversations_updated_at BEFORE UPDATE ON conversations FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE INDEX idx_conv_user ON conversations(user_id, created_at DESC);
ALTER TABLE conversations ENABLE ROW LEVEL SECURITY;
CREATE POLICY conv_select_own ON conversations FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY conv_insert_own ON conversations FOR INSERT WITH CHECK (auth.uid() = user_id OR user_id IS NULL);
CREATE POLICY conv_update_own ON conversations FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY conv_delete_own ON conversations FOR DELETE USING (auth.uid() = user_id);

CREATE TABLE IF NOT EXISTS messages (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  conversation_id UUID NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role VARCHAR(16) NOT NULL CHECK (role IN ('user', 'assistant', 'system', 'tool')),
  content TEXT,
  structured_data JSONB,
  tool_calls JSONB,
  tool_outputs JSONB,
  safety_issues JSONB,
  evidence JSONB,
  model_used VARCHAR(64),
  tokens_used INTEGER,
  latency_ms INTEGER,
  data_mode VARCHAR(8),
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_messages_conv ON messages(conversation_id, created_at);
ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY messages_select_own ON messages FOR SELECT USING (
  EXISTS (SELECT 1 FROM conversations c WHERE c.id = conversation_id AND c.user_id = auth.uid())
);

-- AI runs (cost tracking, prompt versioning)
CREATE TABLE IF NOT EXISTS ai_runs (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  provider VARCHAR(64),
  model VARCHAR(64),
  prompt_version VARCHAR(32),
  input_tokens INT,
  output_tokens INT,
  total_tokens INT,
  cost_usd NUMERIC(10,6),
  latency_ms INT,
  tool_calls JSONB,
  safety_issues JSONB,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_ai_runs_user ON ai_runs(user_id, created_at DESC);
CREATE INDEX idx_ai_runs_time ON ai_runs(created_at DESC);

-- Evidence items (traceable provenance for every claim)
CREATE TABLE IF NOT EXISTS evidence_items (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  message_id UUID REFERENCES messages(id) ON DELETE CASCADE,
  source VARCHAR(128) NOT NULL,
  metric VARCHAR(128) NOT NULL,
  value TEXT,
  unit VARCHAR(32),
  timestamp TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_evidence_message ON evidence_items(message_id);
