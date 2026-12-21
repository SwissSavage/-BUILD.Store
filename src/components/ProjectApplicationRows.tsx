/**
 * The rows of a proposal queue, shared by the per-project queue and the
 * cross-cutting one.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-08)
 *
 * These lived inside /admin/projects/applications, which was a single
 * flat log of every application to every project. Jamar: "each project
 * should have its own isolated application queue... the unified log
 * works small, that does not work at scale."
 *
 * He is right, and the failure mode is specific: triaging a proposal
 * means comparing it to the other proposals for the SAME piece of work,
 * and a merged list makes that a scrolling exercise that gets worse
 * every time the cooperative wins anything. The data was already scoped
 * (`getApplicationsForProject` has existed all along). Only the admin
 * surface was flat.
 *
 * So the rows move here and both surfaces render the same ones. One
 * definition, so the per-project queue cannot drift from the global one
 * the way the three admin nav lists did.
 * ─────────────────────────────────────────────────────────────
 */
import { engagementHref } from "@/lib/notification-href";
import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import {
  approveProjectApplication,
  rejectProjectApplication,
} from "@/lib/project-application-actions";
import {
  editProposalAsAdmin,
  withdrawProposalAsAdmin,
  restoreProposalAsAdmin,
} from "@/lib/project-edit-actions";
import {
  PROJECT_APPLICATION_STATUS_LABELS,
  TIER_LABELS,
  adminName,
  type ProjectApplication,
  type Project,
  type User,
} from "@/lib/types";
import { Card, CardTitle } from "@/components/Card";
import { StructuredText } from "@/components/StructuredText";
import { AdminProposalAttachments } from "@/components/AdminProposalAttachments";
import { formatProposalHours, formatProposalPrice } from "@/lib/proposal-terms";

const STATUS_ACCENT: Record<ProjectApplication["status"], string> = {
  pending: "#5070F0",
  approved: "#007048",
  rejected: "#D828A0",
  withdrawn: "#666666",
};

export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/**
 * Build a row-lookup closure over the already-loaded roster and
 * project list. Each row would otherwise cost two queries.
 */
export type RowLookup = (application: ProjectApplication) => {
  applicant: User | undefined;
  project: Project | undefined;
};

export function makeLookup(roster: User[], projects: Project[]): RowLookup {
  const userById = new Map(roster.map((u) => [u.id, u]));
  const projectById = new Map(projects.map((p) => [p.id, p]));
  return (application) => ({
    applicant: userById.get(application.userId),
    project: projectById.get(application.projectId),
  });
}

export function PendingRow({
  application,
  lookup,
}: {
  application: ProjectApplication;
  lookup: RowLookup;
}) {
  const { applicant, project } = lookup(application);

  return (
    <Card className="border-[#5070F0]/40">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <CardTitle>
            {applicant ? adminName(applicant) : "Unknown member"}
          </CardTitle>
          <p className="mt-1 text-xs text-ink-muted">
            {applicant ? TIER_LABELS[applicant.membershipTier] : ""} ·{" "}
            {formatProposalHours(application.hoursPerWeek, application.hoursPerWeekMax)} · submitted{" "}
            {formatDate(application.createdAt)}
          </p>
        </div>
        <Link
          href={project ? engagementHref(project) : "/projects"}
          className="text-xs text-brand-magentaText hover:underline"
        >
          {project ? project.title : "Project missing"} →
        </Link>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-[2fr_1fr]">
        <div>
          <p className="text-xs uppercase tracking-wider text-ink-muted">
            Proposed role
          </p>
          <p className="mt-1 font-medium">{application.proposedRole}</p>
          {project?.kind === "contract" && (
            <p className="mt-2 text-sm text-ink-muted">{formatProposalPrice(application)}</p>
          )}

          <p className="mt-4 text-xs uppercase tracking-wider text-ink-muted">
            Pitch
          </p>
          <StructuredText text={application.pitch} />

          {application.portfolioLink && (
            <p className="mt-3 text-xs">
              <span className="text-ink-muted">Reference: </span>
              <a
                href={application.portfolioLink}
                target="_blank"
                rel="noopener noreferrer"
                className="text-brand-magentaText hover:underline"
              >
                {application.portfolioLink}
              </a>
            </p>
          )}
        </div>

        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-inset)] p-4 text-xs">
          <p className="text-ink-muted">Member skills on file:</p>
          <p className="mt-1 text-ink">
            {applicant?.skills?.join(", ") || "—"}
          </p>
          {applicant?.bio && (
            <StructuredText text={applicant.bio} className="text-ink-muted" />
          )}
        </div>
      </div>

      {application.clientPresentedAt ? (
        <p className="mt-5 border-t border-[var(--surface-border)] pt-4 text-sm text-ink-muted">
          Client quote sent {formatDate(application.clientPresentedAt)}. This proposal is locked to preserve the version the client received.
        </p>
      ) : (
        <form
          action={editProposalAsAdmin}
          encType="multipart/form-data"
          className="mt-5 space-y-3 border-t border-[var(--surface-border)] pt-4"
        >
          <input type="hidden" name="id" value={application.id} />
          <p className="text-xs uppercase tracking-wider text-ink-muted">
            Admin review edit
          </p>
          <p className="text-xs text-ink-faint">
            Updates the pending proposal before it is presented to a client.
          </p>
          <AdminProposalAttachments
            proposalId={application.id}
            attachments={application.attachments ?? []}
          />
          <div className="grid gap-3 md:grid-cols-2">
            <label className="block text-xs text-ink-muted">
              Proposed role
              <input name="proposedRole" defaultValue={application.proposedRole} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
            </label>
            <label className="block text-xs text-ink-muted">
              Minimum hours per week
              <input name="hoursPerWeek" type="number" required min="1" max={project?.kind === "contract" ? "80" : "60"} defaultValue={application.hoursPerWeek || ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
            </label>
            <label className="block text-xs text-ink-muted">
              Maximum hours per week (optional)
              <input name="hoursPerWeekMax" type="number" min="1" max={project?.kind === "contract" ? "80" : "60"} defaultValue={application.hoursPerWeekMax ?? ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
            </label>
            {project?.kind === "contract" && (
              <>
                <label className="block text-xs text-ink-muted">
                  Pricing mode
                  <select name="priceMode" defaultValue={application.priceMode ?? "hourly"} style={{ colorScheme: "dark" }} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-3 py-2 text-sm text-ink">
                    <option className="bg-[#1A1A1A] text-white" value="hourly">Hourly</option>
                    <option className="bg-[#1A1A1A] text-white" value="fixed">Total project price</option>
                    <option className="bg-[#1A1A1A] text-white" value="negotiable">Negotiable</option>
                  </select>
                </label>
                <p className="self-end text-xs text-ink-faint">Fill only the price fields for the selected mode. Maximum is optional.</p>
                <label className="block text-xs text-ink-muted">
                  Minimum hourly rate (USD)
                  <input name="hourlyRate" type="number" min="20" max="2500" step="0.01" defaultValue={application.hourlyRate ?? ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
                </label>
                <label className="block text-xs text-ink-muted">
                  Maximum hourly rate (optional)
                  <input name="hourlyRateMax" type="number" min="20" max="2500" step="0.01" defaultValue={application.hourlyRateMax ?? ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
                </label>
                <label className="block text-xs text-ink-muted">
                  Minimum total project price (USD)
                  <input name="fixedPriceMin" type="number" min="0.01" step="0.01" defaultValue={application.fixedPriceMin ?? ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
                </label>
                <label className="block text-xs text-ink-muted">
                  Maximum total project price (optional)
                  <input name="fixedPriceMax" type="number" min="0.01" step="0.01" defaultValue={application.fixedPriceMax ?? ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
                </label>
              </>
            )}
            <label className="block text-xs text-ink-muted">
              Portfolio link
              <input name="portfolioLink" type="url" defaultValue={application.portfolioLink ?? ""} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
            </label>
          </div>
          <label className="block text-xs text-ink-muted">
            Pitch
            <textarea name="pitch" rows={4} defaultValue={application.pitch} className="mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink" />
          </label>
          <SubmitButton pendingLabel="Saving…" className="rounded-full border border-brand-magenta/40 px-4 py-2 text-sm text-brand-magentaText hover:bg-brand-magenta/10">
            Save admin edit
          </SubmitButton>
        </form>
      )}

      <form
        action={rejectProjectApplication}
        className="mt-5 space-y-3 border-t border-[var(--surface-border)] pt-4"
      >
        <input type="hidden" name="id" value={application.id} />
        <label
          htmlFor={`note-${application.id}`}
          className="block text-xs uppercase tracking-wider text-ink-muted"
        >
          Admin note (sent in the inbox notification)
        </label>
        <textarea
          id={`note-${application.id}`}
          name="adminNote"
          rows={2}
          placeholder="Optional. Pair them with another contractor, set scope, or note what this round needed instead."
          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
        />
        <div className="flex flex-wrap gap-2">
          <SubmitButton pendingLabel="Saving…"
            formAction={approveProjectApplication}
            className="rounded-full px-4 py-2 text-sm font-medium text-white"
            style={{ backgroundColor: "#007048" }}
          >
            Select for the team
          </SubmitButton>
          <SubmitButton pendingLabel="Saving…"
            className="rounded-full border border-[var(--surface-border)] px-4 py-2 text-sm hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Not this round
          </SubmitButton>
        </div>
      </form>

      {/* Removing is separate from deciding. "Not this round" is a
          judgement the contractor hears about; this is queue cleanup
          for test data and mistakes, and it is reversible. */}
      <form action={withdrawProposalAsAdmin} className="mt-3">
        <input type="hidden" name="id" value={application.id} />
        <SubmitButton pendingLabel="Saving…"
          className="text-xs text-ink-faint underline hover:text-brand-magentaText"
        >
          Remove from queue
        </SubmitButton>
      </form>
    </Card>
  );
}

export function DecidedRow({
  application,
  lookup,
  roster,
}: {
  application: ProjectApplication;
  lookup: RowLookup;
  roster: User[];
}) {
  const { applicant, project } = lookup(application);
  const accent = STATUS_ACCENT[application.status];
  const decidedDate =
    application.reviewedAt ?? application.withdrawnAt ?? application.createdAt;
  const decidedBy = application.reviewedBy
    ? roster.find((u) => u.id === application.reviewedBy)
    : undefined;

  return (
    <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-5 py-4">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div className="text-sm">
          <span className="font-medium">
            {applicant ? adminName(applicant) : "Unknown member"}
          </span>
          <span className="text-ink-muted">
            {" "}
            · {application.proposedRole}
          </span>
          {project && (
            <Link
              href={engagementHref(project)}
              className="ml-2 text-xs text-brand-magentaText hover:underline"
            >
              {project.title} →
            </Link>
          )}
        </div>
        <span
          className="rounded-full px-2 py-0.5 text-[10px] uppercase tracking-wider"
          style={{ backgroundColor: accent + "22", color: accent }}
        >
          {PROJECT_APPLICATION_STATUS_LABELS[application.status]}
          {application.status === "withdrawn" && (
            <form action={restoreProposalAsAdmin} className="mt-1">
              <input type="hidden" name="id" value={application.id} />
              <SubmitButton pendingLabel="Saving…"
                className="text-[11px] text-ink-faint underline hover:text-brand-magentaText"
              >
                Put back in the queue
              </SubmitButton>
            </form>
          )}
        </span>
      </div>
      <p className="mt-1 text-xs text-ink-muted">
        Decided {formatDate(decidedDate)}
        {decidedBy ? ` by ${adminName(decidedBy)}` : ""}
      </p>
      {application.adminNote && (
        <p className="mt-2 text-xs italic" style={{ color: accent }}>
          "{application.adminNote}"
        </p>
      )}
    </div>
  );
}
