/**
 * Where a notification points.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-12-21)
 *
 * Jamar, after clicking "PM engagement rating needed" and landing on
 * a read-only settlement audit: "Stuff needs to go to what it says."
 * And: "all notifications need to surface whatever is actually
 * relevant, just like on any other site."
 *
 * Two failures were producing that. Hrefs were typed as literals at
 * every call site, so the /projects → /contracts rename left a dozen
 * of them pointing at a route that only redirects. And a notice that
 * asks for an answer was pointing at the page where the answer gets
 * *read* rather than the page where it gets *given*.
 *
 * So: one module, and the rule is that a notification opens the thing
 * it names. If it says a milestone, it opens that milestone. If it
 * asks a question, it opens the form.
 * ─────────────────────────────────────────────────────────────
 */

/** The minimum a caller needs to know to route to an engagement. */
type Routable = { id: string; kind?: "contract" | "internal" | null };

/**
 * The engagement's own page. A contract is not a project: contracts
 * live at /contracts, internal work at /projects. /projects/[id] does
 * redirect contracts, but a notification should not need the hop.
 */
export function engagementHref(project: Routable): string {
  const seg = project.kind === "contract" ? "contracts" : "projects";
  return `/${seg}/${encodeURIComponent(project.id)}`;
}

/** One milestone on that page, scrolled to. */
export function milestoneHref(project: Routable, milestoneId: string): string {
  return `${engagementHref(project)}#milestone-${encodeURIComponent(milestoneId)}`;
}

/** The reviews questionnaire: peer, client and engagement ratings. */
export function reviewsHref(projectId: string): string {
  return `/contracts/${encodeURIComponent(projectId)}/reviews`;
}

/** Accept or decline the engagement terms. */
export function termsHref(projectId: string): string {
  return `/contracts/${encodeURIComponent(projectId)}/terms`;
}

/** The money. Admin only, and read-only once settled. */
export function settleHref(projectId: string): string {
  return `/admin/contracts/${encodeURIComponent(projectId)}/settle`;
}
