import { Button } from "@/components/Button";
/**
 * /admin/projects/[id]/edit — fix a posted listing in place.
 *
 * Editing rather than repost-and-trash: reposting loses the id, every
 * proposal attached to it, and its position on the board. A typo in an
 * RFP should not cost the bids already submitted against it.
 *
 * Money and approval state are deliberately absent. Budget, revenue,
 * payouts, bonus gates and rfpApprovedAt have their own guarded
 * writers, and putting them on a general edit form is how a stray
 * keystroke becomes a payout change.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/auth-stub";
import { getAllUsers } from "@/lib/readers/users";
import { getProjectById } from "@/lib/readers/projects";
import { editProject } from "@/lib/project-edit-actions";
import { trashProject } from "@/lib/project-trash-actions";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { RichTextEditor } from "@/components/RichTextEditor";
import { AdminOwnerField } from "@/components/AdminOwnerField";
import { SubmitButton } from "@/components/SubmitButton";
import { FeaturedImageField } from "@/components/FeaturedImageField";
import { workBlockedReason } from "@/lib/sow-gate";
import { safely } from "@/lib/readers";

export const dynamic = "force-dynamic";

const inputClass =
  "mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-2 text-sm text-ink";
const labelClass = "block text-xs text-ink-muted";

export default async function EditProjectPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const admin = await requireAdmin();
  const { id } = await params;
  const project = await getProjectById(id);
  if (!project) notFound();
  // In progress waits on the executed SOW or a returning-client
  // exception (contract flow PR 5). editProject refuses it either way;
  // the option says why rather than letting the save fail.
  const startBlocked =
    project.status !== "in_progress" && project.status !== "completed"
      ? await safely(() => workBlockedReason(project.id), null)
      : null;

  const { users: roster } = await getAllUsers();
    // The 12% managed-ops pool is a share of revenue, not a platform
  // permission. Filtering candidates by users.isAdmin conflated the
  // two and meant partners who ran the deal could never be put on
  // it: Rob is not flagged isAdmin, so he never appeared. Same list
  // the settle page already offers, which had it right.
  const admins = roster.filter(
    (u) => u.membershipTier !== "viewer" && !u.suspendedAt,
  );

  const backHref =
    project.kind === "contract" ? `/contracts/${id}` : `/projects/${id}`;

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <Link href={backHref} className="text-sm text-ink-muted hover:text-ink">
        ← Back to the listing
      </Link>
      <h1 className="mt-3 font-display text-4xl font-semibold">Edit listing</h1>
      <p className="mt-2 text-ink-muted">
        Changes are audit-logged with the before and after.
      </p>

      <Card className="mt-8">
        <CardEyebrow>{project.kind === "contract" ? "Contract" : "Initiative"}</CardEyebrow>
        <form action={editProject} className="mt-4 space-y-5">
          <input type="hidden" name="id" value={project.id} />

          <label className={labelClass}>
            Title
            <input
              name="title"
              required
              defaultValue={project.title}
              className={inputClass}
            />
          </label>

          <div className={labelClass}>
            <span>Brief</span>
            <RichTextEditor
              name="description"
              initialValue={project.description ?? ""}
            />
          </div>

          <FeaturedImageField
            currentUrl={project.featuredImageUrl ?? null}
            labelClass={labelClass}
            inputClass={inputClass}
          />

          <div className="grid gap-3 md:grid-cols-2">
            <label className={labelClass}>
              Pillar
              <select
                name="industry"
                required
                defaultValue={project.industry}
                className={inputClass}
              >
                <option value="stem">STEM</option>
                <option value="creative-media">Creative + media</option>
                <option value="professional-services">
                  Professional services
                </option>
              </select>
            </label>
            <label className={labelClass}>
              Status
              {/* What the status was when this page rendered. The action
                  writes status only if the select was moved off it, and
                  only if the row still holds it (issue #345). */}
              <input type="hidden" name="statusWas" value={project.status} />
              <select
                name="status"
                defaultValue={project.status}
                className={inputClass}
              >
                <option value="open" disabled={project.status === "awarded"}>
                  Open
                </option>
                {/* Only ever the current value: a contract is awarded by
                    its client's approval, never picked here. Without
                    this option the select fell back to "Open". */}
                {project.status === "awarded" && (
                  <option value="awarded">Awarded, awaiting SOW</option>
                )}
                <option value="in_progress" disabled={Boolean(startBlocked)}>
                  {startBlocked ? "In progress (waits on the SOW)" : "In progress"}
                </option>
                <option value="completed" disabled={Boolean(startBlocked)}>
                  {startBlocked ? "Completed (waits on the SOW)" : "Completed"}
                </option>
                <option value="cancelled">Cancelled</option>
              </select>
              {startBlocked && (
                <span className="mt-1 block text-xs font-normal text-ink-muted">
                  {startBlocked}
                </span>
              )}
            </label>
          </div>

          <label className={labelClass}>
            Skills — one per line, or comma separated
            <textarea
              name="skillsRequired"
              rows={3}
              defaultValue={(project.skillsRequired ?? []).join("\n")}
              className={inputClass}
            />
          </label>

          <AdminOwnerField
            admins={admins}
            selected={project.adminUserIds ?? []}
            currentAdminId={admin.id}
          />

          <SubmitButton
            pendingLabel="Saving…"
            className="fm-btn-primary rounded-full px-5 py-2.5 text-sm font-medium"
          >
            Save changes
          </SubmitButton>
        </form>
      </Card>

      <Card className="mt-6">
        <CardTitle className="text-lg">Move to trash</CardTitle>
        <p className="mt-2 text-sm text-ink-muted">
          Hides it from every board and keeps it restorable from{" "}
          <Link href="/admin/trash" className="text-brand-magentaText hover:underline">
            the trash
          </Link>
          . Refuses if any payout has already been dispatched against it.
        </p>
        <form action={trashProject} className="mt-4 space-y-3">
          <input type="hidden" name="id" value={project.id} />
          {/* Deleting from here removes the subject of THIS page, so
              the action has to navigate rather than re-render a route
              whose project no longer resolves. Without this the admin
              lands on a 404. */}
          <input type="hidden" name="returnTo" value="/admin/projects" />
          <label className={labelClass}>
            Reason (optional)
            <input
              name="reason"
              placeholder="Test listing, posted in error, duplicate…"
              className={inputClass}
            />
          </label>
          <Button
            type="submit"
            className="rounded-full border border-[var(--surface-border)] px-5 py-2 text-sm hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Move to trash
          </Button>
        </form>
      </Card>
    </div>
  );
}
