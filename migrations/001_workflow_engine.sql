-- SQLite migration, applied idempotently by WorkflowStore on web/worker startup.
CREATE TABLE IF NOT EXISTS wf_definitions (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), user_id TEXT NOT NULL REFERENCES users(id),
 employee_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('draft','active','paused')),
 version INTEGER NOT NULL, next_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS wf_due ON wf_definitions(status,next_at);
CREATE INDEX IF NOT EXISTS wf_tenant ON wf_definitions(org_id,user_id);
CREATE TABLE IF NOT EXISTS wf_versions (
 workflow_id TEXT NOT NULL REFERENCES wf_definitions(id), version INTEGER NOT NULL, definition TEXT NOT NULL CHECK(json_valid(definition)),
 created_at INTEGER NOT NULL, PRIMARY KEY(workflow_id,version)
);
CREATE TABLE IF NOT EXISTS wf_runs (
 id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, version INTEGER NOT NULL, org_id TEXT NOT NULL REFERENCES organizations(id),
 user_id TEXT NOT NULL REFERENCES users(id), employee_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('queued','running','waiting_approval','completed','failed','cancelled')),
 request_key TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0,
 available_at INTEGER NOT NULL, lease_until INTEGER, lease_token TEXT, error TEXT,
 created_at INTEGER NOT NULL, finished_at INTEGER,
 UNIQUE(workflow_id,request_key), FOREIGN KEY(workflow_id,version) REFERENCES wf_versions(workflow_id,version)
);
CREATE INDEX IF NOT EXISTS wf_queue ON wf_runs(status,available_at,lease_until);
CREATE INDEX IF NOT EXISTS wf_runs_tenant ON wf_runs(org_id,user_id,created_at);
CREATE TABLE IF NOT EXISTS wf_step_runs (
 run_id TEXT NOT NULL REFERENCES wf_runs(id), position INTEGER NOT NULL, employee_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('prepared','dispatched','completed','skipped','failed')),
 action TEXT CHECK(action IS NULL OR json_valid(action)), output TEXT, updated_at INTEGER NOT NULL,
 PRIMARY KEY(run_id,position)
);
CREATE TABLE IF NOT EXISTS wf_approvals (
 id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES wf_runs(id), position INTEGER NOT NULL,
 org_id TEXT NOT NULL REFERENCES organizations(id), user_id TEXT NOT NULL REFERENCES users(id),
 action_hash TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','expired','consumed','cancelled')),
 expires_at INTEGER NOT NULL, reviewed_at INTEGER, reviewer_id TEXT, UNIQUE(run_id,position)
);
CREATE TABLE IF NOT EXISTS wf_triggers (
 workflow_id TEXT PRIMARY KEY REFERENCES wf_definitions(id), instance_id TEXT NOT NULL UNIQUE,
 account_id TEXT NOT NULL, provider_user_id TEXT NOT NULL, slug TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wf_events (
 event_id TEXT PRIMARY KEY, received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wf_notifications (
 id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), user_id TEXT NOT NULL REFERENCES users(id),
 run_id TEXT REFERENCES wf_runs(id), kind TEXT NOT NULL, message TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER
);
CREATE INDEX IF NOT EXISTS wf_notifications_tenant ON wf_notifications(org_id,user_id,created_at);
CREATE TABLE IF NOT EXISTS wf_audit (
 id INTEGER PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), actor_id TEXT NOT NULL,
 workflow_id TEXT, run_id TEXT, action TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS wf_audit_no_update BEFORE UPDATE ON wf_audit BEGIN SELECT RAISE(ABORT,'Audit logs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS wf_audit_no_delete BEFORE DELETE ON wf_audit BEGIN SELECT RAISE(ABORT,'Audit logs are append-only'); END;
CREATE TRIGGER IF NOT EXISTS wf_version_no_update BEFORE UPDATE ON wf_versions BEGIN SELECT RAISE(ABORT,'Workflow versions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS wf_version_no_delete BEFORE DELETE ON wf_versions BEGIN SELECT RAISE(ABORT,'Workflow versions are immutable'); END;
CREATE TABLE IF NOT EXISTS wf_inputs (
 run_id TEXT PRIMARY KEY REFERENCES wf_runs(id), payload TEXT NOT NULL CHECK(json_valid(payload))
);
-- Reserve each provider source before the remote upsert so another workflow cannot alter it.
CREATE UNIQUE INDEX IF NOT EXISTS wf_trigger_source ON wf_triggers(account_id,provider_user_id,slug);

CREATE TABLE IF NOT EXISTS wf_worker_health (id TEXT PRIMARY KEY, heartbeat_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS wf_agent_state (
 run_id TEXT PRIMARY KEY REFERENCES wf_runs(id), model_calls INTEGER NOT NULL DEFAULT 0,
 tool_calls INTEGER NOT NULL DEFAULT 0, runtime_ms INTEGER NOT NULL DEFAULT 0, summary TEXT
);
CREATE TABLE IF NOT EXISTS wf_agent_steps (
 run_id TEXT NOT NULL REFERENCES wf_runs(id), position INTEGER NOT NULL,
 step TEXT NOT NULL CHECK(json_valid(step)), explanation TEXT NOT NULL,
 PRIMARY KEY(run_id,position)
);
CREATE TABLE IF NOT EXISTS wf_authorizations (
 workflow_id TEXT NOT NULL, version INTEGER NOT NULL, actor_id TEXT NOT NULL, confirmed_at INTEGER NOT NULL,
 PRIMARY KEY(workflow_id,version), FOREIGN KEY(workflow_id,version) REFERENCES wf_versions(workflow_id,version)
);
CREATE TABLE IF NOT EXISTS wf_processed_actions (
 workflow_id TEXT NOT NULL, action_hash TEXT NOT NULL, run_id TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(workflow_id,action_hash)
);

CREATE TABLE IF NOT EXISTS wf_processed_records (
 workflow_id TEXT NOT NULL, account_id TEXT NOT NULL, record_id TEXT NOT NULL,
 run_id TEXT NOT NULL, created_at INTEGER NOT NULL,
 PRIMARY KEY(workflow_id,account_id,record_id)
);
