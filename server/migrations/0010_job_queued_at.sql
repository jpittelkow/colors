-- When a download last went into the queue (ADR 0023, revised 2026-12-05). NULL = when it was made (created_at).
-- A retry sets it, so "waiting since" is right for a video that failed weeks ago and was put back today.
ALTER TABLE jobs ADD COLUMN queued_at REAL;
