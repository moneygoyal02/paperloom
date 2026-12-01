-- Paperloom schema, version 2: no accounts.
--
-- Every visitor is anonymous. Accounts, sessions, password resets, API keys, teams and
-- billing are removed, together with the columns that existed only for them: the account
-- that owned a file or task, the queue priority of paid plans, and the client address
-- that was kept to count a guest's tasks per day.

DROP TABLE billing_events;
DROP TABLE team_members;
DROP TABLE teams;
DROP TABLE api_keys;
DROP TABLE password_resets;
DROP TABLE sessions;

-- What belonged to an account can no longer be reached by anyone: mark it as expired so
-- that the janitor deletes the files on its next round.
UPDATE uploads SET expires_at = 0 WHERE user_id IS NOT NULL AND deleted_at IS NULL;
UPDATE jobs SET expires_at = 0 WHERE user_id IS NOT NULL AND files_deleted_at IS NULL;

-- Files uploaded by a visitor. The bytes live in DATA_DIR/storage/uploads/<id>.<extension>.
CREATE TABLE uploads_v2 (
    id          TEXT PRIMARY KEY,
    visitor_id  TEXT NOT NULL,                   -- anonymous owner (HttpOnly cookie)
    name        TEXT NOT NULL,                   -- original file name, for display and download names only
    extension   TEXT NOT NULL,
    kind        TEXT NOT NULL,                   -- detected from content: pdf, image, word, ...
    size        INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    deleted_at  INTEGER
);
INSERT INTO uploads_v2 (id, visitor_id, name, extension, kind, size, created_at, expires_at, deleted_at)
    SELECT id, COALESCE(visitor_id, ''), name, extension, kind, size, created_at, expires_at, deleted_at FROM uploads;
DROP TABLE uploads;
ALTER TABLE uploads_v2 RENAME TO uploads;
CREATE INDEX uploads_pending_expiry ON uploads (expires_at) WHERE deleted_at IS NULL;

-- One processing task. Outputs live in DATA_DIR/storage/jobs/<id>/out.
CREATE TABLE jobs_v2 (
    id                 TEXT PRIMARY KEY,
    visitor_id         TEXT NOT NULL,
    tool               TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'processing', 'done', 'failed')),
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
INSERT INTO jobs_v2 (id, visitor_id, tool, status, progress, message, options_json, secrets_encrypted, inputs_json, result_json,
                     error_code, error_message, error_detail_json, input_bytes, output_bytes, worker, created_at, started_at, finished_at,
                     expires_at, files_deleted_at)
    SELECT id, COALESCE(visitor_id, ''), tool, status, progress, message, options_json, secrets_encrypted, inputs_json, result_json,
           error_code, error_message, error_detail_json, input_bytes, output_bytes, worker, created_at, started_at, finished_at,
           expires_at, files_deleted_at
    FROM jobs;
DROP TABLE jobs;
ALTER TABLE jobs_v2 RENAME TO jobs;
-- The queue takes the oldest waiting task.
CREATE INDEX jobs_queue ON jobs (status, created_at);
CREATE INDEX jobs_pending_expiry ON jobs (expires_at) WHERE files_deleted_at IS NULL;

DROP TABLE users;
