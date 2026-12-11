import { Button } from "@/components/Button";
/**
 * Admin: project oversight. See all RFPs and active projects.
 * Status transitions are admin-only in v1.
 */
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { isProjectStatus, statusChangeProblem } from "@/lib/project-status-rules";
import { requireAdmin } from "@/lib/auth-stub";
import { db } from "@/db/client";
import { projects as projectsTable } from "@/db/schema";
import { getAllProjects } from "@/lib/readers/projects";
import { briefSummary } from "@/components/Brief";
import { getAllApplications } from "@/lib/readers/project-applications";
import { trashProject } from "@/lib/project-trash-actions";
import { INDUSTRY_LABELS, type Project } from "@/lib/types";
import { prospectiveContributionReader, safely } from "@/lib/readers";
import { formatBudget } from "@/lib/budget";

export const dynamic = "force-dynamic";

/**
 * Advance a project's lifecycle status.
 *
 * Writer swap 2026-08-28: this mutated an in-memory fixture, so an
 * admin moving a project to "completed" saw it change, then saw it
 * revert on the next deploy or whenever the request hit a different
 * container process. Now writes to Postgres.
 *
 * No fallback. This used to catch database errors and mutate an
 * in-memory fixture instead, which meant a failed status change
 * rendered as a successful one — the same shape of bug as the profile
 * save. If the update finds no row, that is a real problem and the
 * admin needs to see it.
 */
async function advance(formData: FormData) {
  "use server";
  // The page gate does not reach this. A server action is a public
  // POST endpoint, and without this anyone holding the action id could
  // move any project to completed or cancelled.
  await requireAdmin();
  const id = String(formData.get("id"));
  const next = String(formData.get("status") ?? "");
  // What the row held when this picker was rendered. Without it the
  // picker wrote whatever its select showed, and it had no "awarded"
  // option, so Update on an awarded contract reopened it (#345 through
  // the other door). Same rules as the edit form, from one place.
  const was = String(formData.get("statusWas") ?? "");
  if (!isProjectStatus(next) || !isProjectStatus(was)) {
    throw new Error("Unknown status.");
  }
  if (next === was) return;
  const problem = await statusChangeProblem(id, was, next);
  if (problem) throw new Error(problem);
  const now = new Date().toISOString();

  const res = await db
    .update(projectsTable)
    .set({ status: next, updatedAt: now })
    .where(and(eq(projectsTable.id, id), eq(projectsTable.status, was)))
    .returning({ id: projectsTable.id });

  if (res.length === 0) {
    throw new Error(
      `Project ${id} was not changed: it is gone, or its status moved since this page loaded. Reload and try again.`,
    );
  }

  revalidatePath("/admin/projects");
  revalidatePath("/contracts");
}

const STATUSES: Project["status"][] = ["open", "in_progress", "completed", "cancelled"];

export default async function AdminProjectsPage() {
  await requireAdmin();
  // Reader swap 2026-09-03. This badge counts unreviewed outside
  // offers and read the fixture, so it showed a constant seed number
  // whether or not anybody had actually offered anything. A queue
  // badge that never changes is worse than no badge: it trains an
  // admin to ignore it.
  const newOutsideOffers = (
    await safely(() => prospectiveContributionReader.all(), [])
  ).filter((c) => c.status === "new").length;
  const { projects: allProjects } = await getAllProjects();

  // Pending proposals per project, so the count is on the row rather
  // than behind a click. One read for the whole table.
  const pendingByProject = new Map<string, number>();
  for (const app of await safely(() => getAllApplications(), [])) {
    if (app.status !== "pending") continue;
    pendingByProject.set(
      app.projectId,
      (pendingByProject.get(app.projectId) ?? 0) + 1,
    );
  }

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <h1 className="font-display text-4xl font-semibold">Projects</h1>
      <p className="mt-2 text-ink-muted">All projects across the cooperative.</p>

      <div className="mt-6 flex flex-wrap gap-3">
        <Link
          href="/admin/projects/applications"
          className="rounded-full border border-[var(--surface-border)] px-4 py-2 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
        >
          Member application queue →
        </Link>
        <Link
          href="/admin/projects/contributions"
          className="inline-flex items-center gap-2 rounded-full border border-[#007048]/40 px-4 py-2 text-xs hover:border-[#007048] hover:text-[#007048]"
        >
          Outside contributor queue →
          {newOutsideOffers > 0 && (
            <span
              className="rounded-full px-1.5 py-0.5 text-[10px] font-medium text-white"
              style={{ backgroundColor: "#007048" }}
            >
              {newOutsideOffers}
            </span>
          )}
        </Link>
      </div>

      <div className="mt-8 overflow-hidden rounded-2xl border border-[var(--surface-border)]">
        <table className="w-full text-sm">
          <thead className="bg-[var(--surface-inset)] text-xs uppercase tracking-wider text-ink-muted">
            <tr>
              <th className="p-4 text-left">Title</th>
              <th className="p-4 text-left">Pillar</th>
              <th className="p-4 text-left">Budget</th>
              <th className="p-4 text-left">Status</th>
              <th className="p-4 text-left">Proposals</th>
              <th className="p-4 text-left">Action</th>
            </tr>
          </thead>
          <tbody>
            {allProjects.map((p) => (
              <tr key={p.id} className="border-t border-[var(--surface-border)]">
                <td className="p-4">
                  {/* The row had no way into the thing it describes.
                      Every admin list should be a route to the record,
                      not a readout of it.

                      2026-10-29: it pointed at /projects/[id], the
                      member view. For a contract the admin's home is
                      the hub, which is the only surface that can say
                      what the engagement is waiting on and the only
                      route to attribution, the ledger, settlement and
                      the owner pool. Internal initiatives have no hub,
                      so those still go to the member page. */}
                  <Link
                    href={
                      p.kind === "contract"
                        ? `/admin/contracts/${p.id}`
                        : `/projects/${p.id}`
                    }
                    className="font-medium hover:text-brand-magentaText"
                  >
                    {p.title}
                  </Link>
                  <div className="text-xs text-ink-muted line-clamp-1">
                    {/* Was {p.description}, which rendered the raw
                        rich-text value, so a brief authored in the
                        editor showed as tiptap:{"type":"doc"...} in
                        the list. briefSummary falls back to the plain
                        string when the value is not rich text. */}
                    {briefSummary(p.description, { skipTitle: p.title })}
                  </div>
                </td>
                <td className="p-4 text-ink-muted">
                  {INDUSTRY_LABELS[p.industry]}
                </td>
                <td className="p-4">{formatBudget(p.budget)}</td>
                <td className="p-4 capitalize">{p.status.replace("_", " ")}</td>
                <td className="p-4">
                  {/* Straight into this project's own queue. The
                      cross-cutting list is an index now, so the count
                      here is the only place the number is visible
                      without opening something. */}
                  <Link
                    href={`/admin/projects/${p.id}/applications`}
                    className="text-xs text-brand-magentaText hover:underline"
                  >
                    {pendingByProject.get(p.id)
                      ? `${pendingByProject.get(p.id)} pending`
                      : "Proposals"}
                  </Link>
                </td>
                <td className="p-4">
                  <form action={advance} className="flex items-center gap-2">
                    <input type="hidden" name="id" value={p.id} />
                    <input type="hidden" name="statusWas" value={p.status} />
                    <select
                      name="status"
                      defaultValue={p.status}
                      className="rounded-md border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                    >
                      {/* Awarded is shown when it is the current value,
                          never offered: it is reached by an award. */}
                      {(p.status === "awarded" ? (["awarded", ...STATUSES] as const) : STATUSES).map(
                        (s) => (
                          <option
                            key={s}
                            value={s}
                            disabled={
                              (s === "awarded") ||
                              (p.status === "awarded" && s === "open")
                            }
                          >
                            {s === "awarded" ? "awarded, awaiting SOW" : s.replace("_", " ")}
                          </option>
                        ),
                      )}
                    </select>
                    <Button
                      type="submit"
                      className="rounded-md border border-[var(--surface-border)] px-2 py-1 text-xs hover:border-brand-magenta"
                    >
                      Update
                    </Button>
                  </form>

                  {/* Soft delete. Goes to /admin/trash, restorable
                      for 30 days, and refuses outright if the
                      contract has dispatched payouts. */}
                  <details className="mt-2">
                    <summary className="cursor-pointer text-[11px] text-ink-faint hover:text-brand-magentaText">
                      Delete
                    </summary>
                    <form action={trashProject} className="mt-2 space-y-1.5">
                      <input type="hidden" name="id" value={p.id} />
                      <input
                        name="reason"
                        placeholder="Reason (optional)"
                        className="w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
                      />
                      <Button
                        type="submit"
                        className="rounded-md border border-brand-magenta/50 px-2 py-1 text-[11px] text-brand-magentaText hover:border-brand-magenta"
                      >
                        Move to trash
                      </Button>
                    </form>
                  </details>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
