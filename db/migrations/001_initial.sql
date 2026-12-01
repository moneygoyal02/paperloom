-- Paperloom schema, version 1.
-- Timestamps are Unix milliseconds (UTC). Identifiers are random hex strings.

CREATE TABLE users (
    id                      TEXT PRIMARY KEY,
    email                   TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name                    TEXT NOT NULL DEFAULT '',
    password_hash           TEXT NOT NULL,
    plan                    TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'business')),
    -- 'default': never changed, 'manual': set by an administrator, 'stripe': driven by a subscription
    plan_source             TEXT NOT NULL DEFAULT 'default' CHECK (plan_source IN ('default', 'manual', 'stripe')),
    plan_interval           TEXT CHECK (plan_interval IN ('month', 'year')),
    plan_renews_at          INTEGER,
    stripe_customer_id      TEXT UNIQUE,
    stripe_subscription_id  TEXT,
    subscription_status     TEXT,
    created_at              INTEGER NOT NULL,
    updated_at              INTEGER NOT NULL,
    last_login_at           INTEGER
);

CREATE TABLE sessions (
    id            TEXT PRIMARY KEY,
    token_hash    TEXT NOT NULL UNIQUE,          -- SHA-256 of the cookie value; the token itself is never stored
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at    INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    last_seen_at  INTEGER NOT NULL,
    user_agent    TEXT,
    ip            TEXT
);
CREATE INDEX sessions_by_user ON sessions (user_id);
CREATE INDEX sessions_by_expiry ON sessions (expires_at);

CREATE TABLE password_resets (
    id          TEXT PRIMARY KEY,
    token_hash  TEXT NOT NULL UNIQUE,
    user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    used_at     INTEGER
);
CREATE INDEX password_resets_by_user ON password_resets (user_id);

-- Files uploaded by a visitor. The bytes live in DATA_DIR/storage/uploads/<id>.<extension>.
CREATE TABLE uploads (
    id          TEXT PRIMARY KEY,
    user_id     TEXT REFERENCES users (id) ON DELETE SET NULL,
    visitor_id  TEXT,                            -- anonymous owner (HttpOnly cookie)
    name        TEXT NOT NULL,                   -- original file name, for display and download names only
    extension   TEXT NOT NULL,
    kind        TEXT NOT NULL,                   -- detected from content: pdf, image, word, ...
    size        INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
CREATE INDEX uploads_by_user ON uploads (user_id);
CREATE INDEX uploads_by_visitor ON uploads (visitor_id);
CREATE INDEX uploads_pending_expiry ON uploads (expires_at) WHERE deleted_at IS NULL;

-- One processing task. Outputs live in DATA_DIR/storage/jobs/<id>/out.
CREATE TABLE jobs (
    id                 TEXT PRIMARY KEY,
    user_id            TEXT REFERENCES users (id) ON DELETE SET NULL,
    visitor_id         TEXT,
    ip                 TEXT,
    tool               TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
    priority           INTEGER NOT NULL DEFAULT 0,
    progress           REAL NOT NULL DEFAULT 0,
    message            TEXT,
    options_json       TEXT NOT NULL,            -- validated options without secrets
    secrets_encrypted  TEXT,                     -- AES-256-GCM; cleared as soon as the job ends
    inputs_json        TEXT NOT NULL,            -- [{ uploadId, name, kind, size, role, key }]
    result_json        TEXT,                     -- { outputs: [...], stats: {...}, notes: [...] }
    error_code         TEXT,
    error_message      TEXT,
    error_detail_json  TEXT,
    input_bytes        INTEGER NOT NULL DEFAULT 0,
    output_bytes       INTEGER,
    worker             TEXT,                     -- which process claimed the job
    created_at         INTEGER NOT NULL,
    started_at         INTEGER,
    finished_at        INTEGER,
    expires_at         INTEGER NOT NULL,
    files_deleted_at   INTEGER
);
-- The queue picks the highest priority, oldest job.
CREATE INDEX jobs_queue ON jobs (status, priority DESC, created_at);
-- Processing history and daily usage counters.
CREATE INDEX jobs_by_user ON jobs (user_id, created_at DESC);
CREATE INDEX jobs_by_visitor ON jobs (visitor_id, created_at DESC);
CREATE INDEX jobs_by_ip ON jobs (ip, created_at);
CREATE INDEX jobs_pending_expiry ON jobs (expires_at) WHERE files_deleted_at IS NULL;

CREATE TABLE api_keys (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    name          TEXT NOT NULL,
    prefix        TEXT NOT NULL,                 -- first characters, shown so a key can be recognised
    key_hash      TEXT NOT NULL UNIQUE,          -- SHA-256 of the key; the key itself is shown once
    created_at    INTEGER NOT NULL,
    last_used_at  INTEGER,
    revoked_at    INTEGER
);
CREATE INDEX api_keys_by_user ON api_keys (user_id);

-- A Business subscriber's team. Members inherit the owner's plan (shared billing).
CREATE TABLE teams (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE TABLE team_members (
    team_id     TEXT NOT NULL REFERENCES teams (id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
    role        TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (team_id, user_id)
);

-- Webhook events already handled, so that retries from the payment provider are harmless.
CREATE TABLE billing_events (
    id          TEXT PRIMARY KEY,
    type        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
);
