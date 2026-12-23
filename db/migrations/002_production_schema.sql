-- WeatherGPT Production Schema — Migration 002 (Part 1)
-- PostgreSQL 16+ with PostGIS · RLS · Complete production tables
-- Idempotent (safe to re-run)

-- ═══════════════════════════════════════════════════════════════════════════════
-- EXTENSIONS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE EXTENSION IF NOT EXISTS postgis;

-- ═══════════════════════════════════════════════════════════════════════════════
-- UTILITY FUNCTIONS
-- ═══════════════════════════════════════════════════════════════════════════════

-- Auto-update updated_at column
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ═══════════════════════════════════════════════════════════════════════════════
-- PROFILES (extends Supabase auth.users)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name VARCHAR(128),
  avatar_url TEXT,
  preferred_language VARCHAR(8) DEFAULT 'en',
  preferred_units VARCHAR(16) DEFAULT 'metric',  -- metric | imperial
  timezone VARCHAR(64) DEFAULT 'Asia/Kolkata',
  notification_enabled BOOLEAN DEFAULT true,
  quiet_hours_start TIME,
  quiet_hours_end TIME,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TRIGGER profiles_updated_at BEFORE UPDATE ON profiles FOR EACH ROW EXECUTE FUNCTION update_updated_at();
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY profiles_select_own ON profiles FOR SELECT USING (auth.uid() = id);
CREATE POLICY profiles_insert_own ON profiles FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY profiles_update_own ON profiles FOR UPDATE USING (auth.uid() = id);
CREATE POLICY profiles_delete_own ON profiles FOR DELETE USING (auth.uid() = id);

-- Auto-create profile on signup
CREATE OR REPLACE FUNCTION handle_new_user()
RETURNS TRIGGER AS $$
BEGIN
  INSERT INTO public.profiles (id, display_name, preferred_language)
  VALUES (NEW.id, NEW.raw_user_meta_data->>'name', COALESCE(NEW.raw_user_meta_data->>'language', 'en'));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION handle_new_user();

-- ═══════════════════════════════════════════════════════════════════════════════
-- ORGANIZATIONS
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(255) NOT NULL,
  slug VARCHAR(128) UNIQUE NOT NULL,
  owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  description TEXT,
  logo_url TEXT,
  settings JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE TRIGGER organizations_updated_at BEFORE UPDATE ON organizations FOR EACH ROW EXECUTE FUNCTION update_updated_at();
CREATE INDEX idx_organizations_owner ON organizations(owner_id);
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_select_member ON organizations FOR SELECT USING (
  EXISTS (SELECT 1 FROM organization_members WHERE organization_id = id AND user_id = auth.uid())
);
CREATE POLICY org_insert_owner ON organizations FOR INSERT WITH CHECK (auth.uid() = owner_id);
CREATE POLICY org_update_owner ON organizations FOR UPDATE USING (auth.uid() = owner_id);
CREATE POLICY org_delete_owner ON organizations FOR DELETE USING (auth.uid() = owner_id);

CREATE TABLE IF NOT EXISTS organization_members (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role VARCHAR(32) NOT NULL DEFAULT 'member',  -- owner | admin | member | viewer
  joined_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(organization_id, user_id)
);
CREATE INDEX idx_org_members_org ON organization_members(organization_id);
CREATE INDEX idx_org_members_user ON organization_members(user_id);
ALTER TABLE organization_members ENABLE ROW LEVEL SECURITY;
CREATE POLICY org_members_select ON organization_members FOR SELECT USING (
  auth.uid() = user_id OR
  EXISTS (SELECT 1 FROM organization_members om WHERE om.organization_id = organization_members.organization_id AND om.user_id = auth.uid())
);
CREATE POLICY org_members_insert ON organization_members FOR INSERT WITH CHECK (
  EXISTS (SELECT 1 FROM organization_members om WHERE om.organization_id = organization_members.organization_id AND om.user_id = auth.uid() AND om.role IN ('owner', 'admin'))
);
CREATE POLICY org_members_delete ON organization_members FOR DELETE USING (
  EXISTS (SELECT 1 FROM organization_members om WHERE om.organization_id = organization_members.organization_id AND om.user_id = auth.uid() AND om.role IN ('owner', 'admin'))
);

-- ═══════════════════════════════════════════════════════════════════════════════
-- LOCATIONS (PostGIS geometry)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS locations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name VARCHAR(255) NOT NULL,
  latitude DOUBLE PRECISION NOT NULL,
  longitude DOUBLE PRECISION NOT NULL,
  geom GEOMETRY(Point, 4326),
  timezone VARCHAR(64),
  country VARCHAR(128),
  state VARCHAR(128),
  district VARCHAR(128),
  elevation_m DOUBLE PRECISION,
  is_coastal BOOLEAN DEFAULT false,
  source VARCHAR(64),
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_locations_geom ON locations USING GIST(geom);
CREATE INDEX idx_locations_name_trgm ON locations USING GIN(name gin_trgm_ops);
CREATE INDEX idx_locations_lat_lon ON locations(latitude, longitude);

CREATE TABLE IF NOT EXISTS saved_locations (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  location_id UUID REFERENCES locations(id) ON DELETE SET NULL,
  label VARCHAR(64),       -- home | work | college | farm | trip
  nickname VARCHAR(128),
  city VARCHAR(128) NOT NULL,
  state VARCHAR(128),
  country VARCHAR(128) DEFAULT 'India',
  latitude DECIMAL(9,6),
  longitude DECIMAL(9,6),
  timezone VARCHAR(64),
  is_default BOOLEAN DEFAULT false,
  notification_enabled BOOLEAN DEFAULT true,
  created_at TIMESTAMPTZ DEFAULT NOW()
);
CREATE INDEX idx_saved_locations_user ON saved_locations(user_id);
CREATE INDEX idx_saved_locations_label ON saved_locations(user_id, label);
ALTER TABLE saved_locations ENABLE ROW LEVEL SECURITY;
CREATE POLICY saved_loc_select_own ON saved_locations FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY saved_loc_insert_own ON saved_locations FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY saved_loc_update_own ON saved_locations FOR UPDATE USING (auth.uid() = user_id);
CREATE POLICY saved_loc_delete_own ON saved_locations FOR DELETE USING (auth.uid() = user_id);

-- ═══════════════════════════════════════════════════════════════════════════════
-- GAZETTEER (fuzzy place-name matching for multilingual search)
-- ═══════════════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS gazetteer (
  id SERIAL PRIMARY KEY,
  district_id INT,
  name TEXT NOT NULL,
  script VARCHAR(8) DEFAULT 'latn',  -- latn | deva | taml
  state VARCHAR(128),
  country VARCHAR(128) DEFAULT 'India',
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  timezone VARCHAR(64),
  is_primary BOOLEAN DEFAULT false
);
CREATE INDEX idx_gazetteer_name_trgm ON gazetteer USING GIN(name gin_trgm_ops);
CREATE INDEX idx_gazetteer_district ON gazetteer(district_id);
