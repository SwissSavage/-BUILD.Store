-- Remember which notification emails are still owed.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (issue #356, 2026-12-24)
--
-- 0061 added notifications.emailed_at, a receipt. A null receipt
-- cannot say why there is none: the send failed, the kind is never
-- emailed, the member is an admin, or they had turned email off. So a
-- failed send could not be told apart from one nobody wanted, and
-- nothing retried it.
--
-- email_retry_at is set when a row of an emailed kind is written, in
-- the same insert, so a process that dies before the send still leaves
-- the email owed. It is when the email may next be tried. It goes back
-- to null once the email is sent, or once it should not be: the member
-- is not to be emailed, has read the notice in the app, or it is too
-- old to be worth sending.
--
-- NOT BACKFILLED. Rows written before this migration stay null, and
-- are never emailed. Which of them failed is only in the logs, and
-- guessing from emailed_at would mail people who had opted out.
-- ─────────────────────────────────────────────────────────────

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS email_retry_at timestamptz;

CREATE INDEX IF NOT EXISTS notifications_email_owed_idx
  ON notifications (email_retry_at)
  WHERE email_retry_at IS NOT NULL;
