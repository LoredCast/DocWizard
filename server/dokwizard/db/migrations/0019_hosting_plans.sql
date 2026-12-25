-- Limits a hosting service sets per account (ARCHITECTURE.md §9.2, §13.8).

-- The place in the render queue: each step counts like having waited [render] priority_seconds longer.
ALTER TABLE users ADD COLUMN render_priority INTEGER NOT NULL DEFAULT 0;
-- Render time on the server per month, in seconds. NULL: [render] monthly_seconds. 0: no limit.
ALTER TABLE users ADD COLUMN render_seconds_month INTEGER;
-- What the service calls the account's plan, shown in the settings.
ALTER TABLE users ADD COLUMN plan_name TEXT;

-- Render time used, by calendar month (UTC), for the projects an account owns.
CREATE TABLE render_usage (
    user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    month           TEXT NOT NULL,
    seconds         REAL NOT NULL DEFAULT 0,
    renders         INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, month)
) WITHOUT ROWID;
