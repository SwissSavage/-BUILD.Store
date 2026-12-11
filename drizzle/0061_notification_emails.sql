-- Idempotent throughout: scripts/migrate.mjs rolls a whole file back
-- on a duplicate-object error and then records it as applied, so a
-- file that is partly new and partly already-present would silently
-- no-op while being marked done. Every statement here checks first.

-- Email a member the notifications that need them to act.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (issue #323, 2026-11-23)
--
-- When an admin asks a member to change something — EPK feedback,
-- a profile-text fix — the member only learns about it by opening
-- the app and checking the bell. These requests are personal and
-- time-sensitive, and a member who is not logged in can miss one
-- for days. The in-app notification is not the problem; it being
-- the ONLY channel is.
--
-- Admins are deliberately out of scope. They receive the high-volume
-- operational fan-outs (fraud flags, applications, landing intake),
-- and emailing each of those would bury the inbox that is supposed
-- to be carrying the signal. If admins want email later it should be
-- a digest, tracked separately.
--
-- ─────────────────────────────────────────────────────────────
-- TWO COLUMNS, TWO JOBS
--
-- notifications.emailed_at — the send receipt. The writer sets it
-- only after SMTP accepts, so a retry after a failed send does not
-- double-deliver and a successful send is never repeated. Null means
-- "no email was sent for this row", which is the correct state for
-- every notification written before this migration and for every
-- kind outside the allowlist.
--
-- users.email_notifications_enabled — the member's own switch,
-- defaulting on. Every email carries an unsubscribe link that flips
-- it off. Defaulting it on is a decision: the allowlist is scoped to
-- things that are waiting on the member, so silence by default would
-- recreate the problem this is fixing.

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS emailed_at timestamptz;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email_notifications_enabled boolean NOT NULL DEFAULT true;

-- The dispatcher asks "allowlisted kind, not yet emailed" on write.
-- Partial index keeps that cheap and stays small: rows go into it
-- only while they are unsent, and most rows never enter it at all.
CREATE INDEX IF NOT EXISTS notifications_pending_email_idx
  ON notifications (user_id, created_at DESC)
  WHERE emailed_at IS NULL;
