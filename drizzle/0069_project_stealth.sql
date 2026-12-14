-- Idempotent throughout: scripts/migrate.mjs rolls a whole file back
-- on a duplicate-object error and then records it as applied, so a
-- file that is partly new and partly already-present would silently
-- no-op while being marked done. Every statement here checks first.

-- Keep work under wraps until it materializes.
--
-- ─────────────────────────────────────────────────────────────
-- WHY (2026-12-14)
--
-- Jamar: "we don't want people outside of the system to see projects.
-- We want to protect the IP of our users until something
-- materializes", and "if there could be an option for stealth on
-- projects that could be better. If we want to keep things in
-- progress under wraps."
--
-- Two separate problems and this column is only the second one. The
-- first is ordering, which is a page change and not a schema one:
-- /projects led with initiatives nobody had started.
--
-- ─────────────────────────────────────────────────────────────
-- WHAT STEALTH HIDES, AND WHAT IT DOES NOT
--
-- Public surfaces only. A stealth project stays exactly where it was
-- for signed-in members: the board, the admin queues, every
-- contributor's own view. What it leaves is the indexable web —
-- /contracts and its JSON-LD, the case-study pages, the landing page.
--
-- Deliberately not a permission. Hiding a project from the people
-- working on it is a different feature with different failure modes,
-- and a flag that does both would get set for one reason and enforce
-- the other. Access inside the network is roles; this is publication.
--
-- Default false, so nothing that is public today disappears on
-- deploy. Turning it on is a decision somebody takes per project.

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS stealth boolean NOT NULL DEFAULT false;

-- Public listings ask for "visible and not stealth" on every render,
-- and most rows never qualify. Partial index so it stays small and
-- the common read does not scan.
CREATE INDEX IF NOT EXISTS projects_publicly_listable_idx
  ON projects (status)
  WHERE stealth = false;
