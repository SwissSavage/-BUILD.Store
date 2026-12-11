-- The SOW is attached to the contract, and paperwork nobody has
-- claimed yet waits in an inbox instead of being dropped.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-11)
--
-- Every SOW is custom and goes out from Documenso, not from the app
-- (decisions 5 to 7 in docs/contract-flow-review.md). The app's job is
-- to learn about it and hold the record. Until now it could do
-- neither: the webhook acknowledged and dropped any document it could
-- not match, and sows / sow_versions had no reader or writer.
--
-- documenso_inbox: one row per Documenso document the webhook saw but
-- could not match to anything the app sent. An admin attaches it to a
-- contract, or sets it aside as not a SOW.
--
-- sow_versions gains what an imported document needs: its title as
-- Documenso has it, the recipients and how far each got, when the
-- account owner countersigned, and why the signed copy could not be
-- fetched when it could not. Documenso hands out the signed PDF only
-- when its storage is S3, so a missing copy needs a stated reason.
--
-- One Documenso document governs at most one contract, so documenso_id
-- is unique across versions. Nothing writes sow_versions before this
-- migration, so no existing row can collide.
--
-- Additive and idempotent, like every migration here.
-- ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "documenso_inbox" (
	"documenso_id" text PRIMARY KEY NOT NULL,
	"title" text,
	"external_id" text,
	"recipients" jsonb DEFAULT '[]'::jsonb NOT NULL,
	-- sent | viewed | completed | rejected | voided. Moves forward only.
	"status" text DEFAULT 'sent' NOT NULL,
	"last_event" text,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_event_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"attached_sow_version_id" text,
	"attached_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"dismissed_by_user_id" text
);

DO $$ BEGIN
 ALTER TABLE "documenso_inbox" ADD CONSTRAINT "documenso_inbox_attached_sow_version_id_fk"
   FOREIGN KEY ("attached_sow_version_id") REFERENCES "public"."sow_versions"("id")
   ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
 ALTER TABLE "documenso_inbox" ADD CONSTRAINT "documenso_inbox_dismissed_by_user_id_fk"
   FOREIGN KEY ("dismissed_by_user_id") REFERENCES "public"."users"("id")
   ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "sow_versions" ADD COLUMN IF NOT EXISTS "title" text;
ALTER TABLE "sow_versions" ADD COLUMN IF NOT EXISTS "recipients" jsonb DEFAULT '[]'::jsonb NOT NULL;
ALTER TABLE "sow_versions" ADD COLUMN IF NOT EXISTS "countersigned_at" timestamp with time zone;
ALTER TABLE "sow_versions" ADD COLUMN IF NOT EXISTS "pdf_fetch_error" text;

CREATE UNIQUE INDEX IF NOT EXISTS "sow_versions_documenso_id_idx"
  ON "sow_versions" ("documenso_id") WHERE "documenso_id" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "documenso_inbox_dismissed_by_user_id_idx"
  ON "documenso_inbox" ("dismissed_by_user_id");
