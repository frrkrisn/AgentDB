-- Agents with history cannot be hard-deleted (runs, logs and events are append-only).
-- deleted_at hides an agent from the API and UI while keeping its history.
ALTER TABLE agents ADD COLUMN deleted_at DATETIME NULL;
