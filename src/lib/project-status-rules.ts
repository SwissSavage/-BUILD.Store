/**
 * The rules for an admin moving a project's status by hand, shared by
 * the project edit form (editProject) and the status picker on
 * /admin/projects, so the two cannot drift. The picker used to write
 * any posted string with none of these checks, so pressing Update on
 * an awarded contract reopened it: issue #345 again, through the
 * other door.
 *
 *  - awarded is reached when the client approves a quote or the
 *    Builder accepts terms, never by hand (#345);
 *  - an awarded contract reopens only when the client reopens its
 *    quote, which also reverses the award (#345);
 *  - in_progress and completed wait on the executed SOW or a
 *    returning-client exception (contract flow PR 5). Completed too,
 *    or an awarded contract could be marked delivered with no SOW and
 *    then count as a returning client's history (PR 5 review).
 *
 * Plain server module (it reads the SOW through sow-gate).
 */
import { workBlockedReason } from "@/lib/sow-gate";

export const PROJECT_STATUSES = [
  "open",
  "awarded",
  "in_progress",
  "completed",
  "cancelled",
] as const;
export type ProjectStatusValue = (typeof PROJECT_STATUSES)[number];

export function isProjectStatus(v: string): v is ProjectStatusValue {
  return (PROJECT_STATUSES as readonly string[]).includes(v);
}

/** Why this hand move is refused, or null when it may go ahead. */
export async function statusChangeProblem(
  projectId: string,
  from: string,
  to: string,
): Promise<string | null> {
  if (!isProjectStatus(to)) return "Unknown status.";
  if (from === to) return null;
  if (to === "awarded") {
    return "A contract is awarded when the client approves its quote, not from this form.";
  }
  if (from === "awarded" && to === "open") {
    return "An awarded contract reopens when the client reopens their quote, which also reverses the award. It cannot be reopened from this form.";
  }
  if (to === "in_progress" || to === "completed") return workBlockedReason(projectId);
  return null;
}
