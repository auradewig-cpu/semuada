-- Content Generator upload desk: the buy-link line, the angle code and the
-- bulk-upload batch on each video.
--
-- Additive and nullable only, so the code that is live while this runs keeps
-- working: its selects name their columns, and nothing it inserts needs these.
-- MUST run before the code that declares them is deployed -- drizzle's
-- select() lists every declared column, so a missing one fails every read of
-- video_contents (Video Library, the nightly build, purge-trash).
--
-- Run: node --env-file=.env -e "<neon sql runner>"  (see PR description)

ALTER TABLE video_contents ADD COLUMN IF NOT EXISTS link_line text;
ALTER TABLE video_contents ADD COLUMN IF NOT EXISTS angle_code text;
ALTER TABLE video_contents ADD COLUMN IF NOT EXISTS upload_batch_id uuid;
