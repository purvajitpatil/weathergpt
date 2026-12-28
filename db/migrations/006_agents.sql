-- WeatherGPT 4.0: monitoring tasks, agent executions, approvals, notification events and an audit log.
-- Only adds tables, so version 3.0 keeps working on this schema.

CREATE TABLE IF NOT EXISTS agent_tasks (
    id UUID PRIMARY KEY,
    session_id VARCHAR(128) NOT NULL,
    -- the approval that created the task; a repeated approval must not create a second one
    approval_id UUID UNIQUE,
    title VARCHAR(200) NOT NULL,
    spec JSONB NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'expired', 'failed')),
    next_run_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    lease_until TIMESTAMPTZ,
    failures INTEGER NOT NULL DEFAULT 0,
    state JSONB NOT NULL DEFAULT '{}',
    last_run_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_session ON agent_tasks(session_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_due ON agent_tasks(next_run_at) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS agent_executions (
    id UUID PRIMARY KEY,
    session_id VARCHAR(128) NOT NULL,
    task_id UUID REFERENCES agent_tasks(id) ON DELETE CASCADE,
    agent VARCHAR(64) NOT NULL,
    trigger VARCHAR(16) NOT NULL CHECK (trigger IN ('chat', 'schedule')),
    request TEXT NOT NULL,
    status VARCHAR(24) NOT NULL CHECK (status IN ('running', 'waiting_approval', 'completed', 'failed', 'interrupted')),
    -- plan, tools, evidence, response, errors, usage
    detail JSONB NOT NULL DEFAULT '{}',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agent_executions_session ON agent_executions(session_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_executions_task ON agent_executions(task_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_executions_open ON agent_executions(updated_at) WHERE status = 'running';

CREATE TABLE IF NOT EXISTS agent_approvals (
    id UUID PRIMARY KEY,
    session_id VARCHAR(128) NOT NULL,
    execution_id UUID REFERENCES agent_executions(id) ON DELETE CASCADE,
    action VARCHAR(64) NOT NULL,
    payload JSONB NOT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    decided_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agent_approvals_session ON agent_approvals(session_id, status, created_at DESC);

-- One row for each thing a person was told. The unique key is what stops a second message about the same thing.
CREATE TABLE IF NOT EXISTS notification_events (
    task_id UUID NOT NULL REFERENCES agent_tasks(id) ON DELETE CASCADE,
    event_key TEXT NOT NULL,
    session_id VARCHAR(128) NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    delivered BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (task_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_notification_events_session ON notification_events(session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_log (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    session_id VARCHAR(128) NOT NULL,
    actor VARCHAR(16) NOT NULL CHECK (actor IN ('person', 'agent', 'worker')),
    action VARCHAR(64) NOT NULL,
    target VARCHAR(64),
    detail JSONB
);
CREATE INDEX IF NOT EXISTS idx_audit_log_session ON audit_log(session_id, at DESC);

-- The personal agent's settings are one more kind of session record.
ALTER TABLE session_items DROP CONSTRAINT IF EXISTS session_items_kind_check;
ALTER TABLE session_items ADD CONSTRAINT session_items_kind_check CHECK (kind IN ('rule', 'push', 'notice', 'settings', 'feedback', 'profile'));
