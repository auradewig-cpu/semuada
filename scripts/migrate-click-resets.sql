-- Analytics: "Reset Total Klik" -- a history of click-count resets.
--
-- Run ONCE against the target database, BEFORE deploying the code that reads
-- this table. drizzle-kit generate/migrate is deliberately NOT used -- the
-- drizzle/ journal in this repo is stale (see migrate-phase0.sql).
--
--   psql "$DATABASE_URL" -f scripts/migrate-click-resets.sql
--
-- Additive: a new table only. No click is ever deleted -- product_analytics
-- keeps every event, and the Analytics tab counts from the latest reset_at
-- (app/api/analytics/route.ts). Undoing a reset deletes its row, so the
-- previous one (or "all time") becomes the cutoff again.

BEGIN;

CREATE TABLE IF NOT EXISTS click_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reset_at timestamptz NOT NULL DEFAULT now(),
  -- Clicks counted (since the previous cutoff) at the moment of this reset.
  clicks_before integer NOT NULL CHECK (clicks_before >= 0)
);

CREATE INDEX IF NOT EXISTS click_resets_reset_at_idx ON click_resets (reset_at DESC);

COMMIT;
