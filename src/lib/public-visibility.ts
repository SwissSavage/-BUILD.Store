/**
 * What the indexable web is allowed to list.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS IS A FUNCTION AND NOT A FILTER (2026-12-14)
 *
 * Six public surfaces read projects: /contracts and its detail page,
 * the case studies pair, the landing page, the membership page. A
 * rule spelled out in six places is a rule that holds in five of them
 * the first time somebody adds a seventh.
 *
 * Same reasoning as clientInvoicesFor: the thing standing between a
 * client's unstarted work and Google should not be a `.filter()`
 * somebody can forget.
 *
 * ─────────────────────────────────────────────────────────────
 * STEALTH IS NOT ACCESS CONTROL
 *
 * Jamar: "if there could be an option for stealth on projects that
 * could be better. If we want to keep things in progress under
 * wraps."
 *
 * It hides a project from publication. It does not hide it from the
 * people inside the network, and it must never be read as though it
 * does — a flag that did both would get set for one reason and
 * silently enforce the other. Who may reach a project is roles.
 */
import type { Project } from "@/lib/types";

/**
 * May this project appear on a surface a stranger or a crawler can
 * reach?
 *
 * `stealth` is optional on the type for rows read before drizzle/0069
 * added the column. Undefined reads as not stealth, which is what the
 * column default says.
 */
export function publiclyListable(
  project: Pick<Project, "stealth" | "deletedAt">,
): boolean {
  if (project.stealth === true) return false;
  if (project.deletedAt) return false;
  return true;
}

/** The same rule over a list, for the listing pages. */
export function publiclyListableOnly<T extends Pick<Project, "stealth" | "deletedAt">>(
  projects: readonly T[],
): T[] {
  return projects.filter(publiclyListable);
}
