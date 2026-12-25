-- Encrypted projects (ARCHITECTURE.md §15.1). Everything named "sealed", "meta" or "data" here is
-- AES-256-GCM ciphertext made in a browser; no key that opens it ever reaches the server. These
-- tables are apart from the ordinary projects on purpose: nothing that reads, renders, searches,
-- publishes or syncs those can come across an encrypted one.

-- One per account: its master key, sealed once with the passphrase and once with the recovery code.
CREATE TABLE vaults (
    user_id         INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    sealed_json     TEXT NOT NULL,
    revision        INTEGER NOT NULL DEFAULT 1,
    created_at      REAL NOT NULL,
    updated_at      REAL NOT NULL
);

CREATE TABLE encrypted_projects (
    id              TEXT PRIMARY KEY,
    owner_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    meta            TEXT NOT NULL,
    meta_revision   INTEGER NOT NULL DEFAULT 1,
    created_at      REAL NOT NULL,
    updated_at      REAL NOT NULL
);
CREATE INDEX encrypted_projects_owner ON encrypted_projects(owner_id);

CREATE TABLE encrypted_members (
    project_id      TEXT NOT NULL REFERENCES encrypted_projects(id) ON DELETE CASCADE,
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role            TEXT NOT NULL CHECK (role IN ('owner', 'editor', 'viewer')),
    sealed_key      TEXT NOT NULL,              -- the project's key, sealed with the member's master key
    joined_at       REAL NOT NULL,
    PRIMARY KEY (project_id, user_id)
) WITHOUT ROWID;
CREATE INDEX encrypted_members_user ON encrypted_members(user_id);

CREATE TABLE encrypted_files (
    id              TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES encrypted_projects(id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('text', 'binary')),
    meta            TEXT NOT NULL,              -- the path
    meta_revision   INTEGER NOT NULL DEFAULT 1,
    version         INTEGER NOT NULL DEFAULT 0, -- texts: the number of operations so far
    blob_sha256     TEXT,                       -- binaries: the ciphertext in blobs/
    size            INTEGER NOT NULL DEFAULT 0, -- ciphertext bytes that count towards the quota
    updated_at      REAL NOT NULL,
    deleted_at      REAL
);
CREATE INDEX encrypted_files_project ON encrypted_files(project_id);

CREATE TABLE encrypted_ops (
    file_id         TEXT NOT NULL REFERENCES encrypted_files(id) ON DELETE CASCADE,
    version         INTEGER NOT NULL,           -- the version this operation applies to
    client_id       TEXT NOT NULL,
    data            TEXT NOT NULL,
    created_at      REAL NOT NULL,
    PRIMARY KEY (file_id, version)
) WITHOUT ROWID;

CREATE TABLE encrypted_snapshots (
    id              INTEGER PRIMARY KEY,
    file_id         TEXT NOT NULL REFERENCES encrypted_files(id) ON DELETE CASCADE,
    version         INTEGER NOT NULL,
    data            TEXT NOT NULL,
    label           TEXT,                       -- sealed; set for versions someone named
    author          TEXT,                       -- the account's display name, as in the member list
    created_at      REAL NOT NULL
);
CREATE INDEX encrypted_snapshots_file ON encrypted_snapshots(file_id, version);

-- Invitation links. The part of the link after # holds the project's key and stays in the browser.
CREATE TABLE encrypted_invites (
    token_hash      TEXT PRIMARY KEY,
    project_id      TEXT NOT NULL REFERENCES encrypted_projects(id) ON DELETE CASCADE,
    role            TEXT NOT NULL CHECK (role IN ('editor', 'viewer')),
    created_by      INTEGER REFERENCES users(id) ON DELETE CASCADE,
    created_at      REAL NOT NULL,
    expires_at      REAL NOT NULL
);
CREATE INDEX encrypted_invites_project ON encrypted_invites(project_id);
