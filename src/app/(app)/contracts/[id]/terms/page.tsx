/**
 * Where the email lands.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-08)
 *
 * An engagement composed through the direct motion sits in
 * awaiting_talent until the assigned Builder accepts the terms. This
 * is the screen the review email points at.
 *
 * Gated on being the assigned Builder, not on holding the link. A link
 * in an email forwards, and this page is the one place in the app where
 * a single click commits somebody's hours.
 *
 * The decision itself is gated again inside the server action, because
 * a server action is a public POST endpoint whose id is a content hash:
 * the gate here protects the page and nothing behind it. That confusion
 * was the dominant bug class in this codebase and it is not repeated.
 * ─────────────────────────────────────────────────────────────
 */
import { engagementHref } from "@/lib/notification-href";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { clients, engagementTerms, projects } from "@/db/schema";
import {
  builderTermChanges,
  termsDecisionRefusal,
  termsOfProject,
  termsOfRow,
} from "@/lib/engagement-terms";
import { getCurrentUser } from "@/lib/auth-stub";
import { EngagementReviewCard } from "@/components/EngagementReviewCard";

// Reads the database, and who may decide depends on rows that change.
export const dynamic = "force-dynamic";

interface EngagementAttachment {
  name: string;
  mimeType: string;
  sizeBytes: number;
  base64: string;
}

export default async function EngagementReviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const user = await getCurrentUser();
  if (!user) redirect(`/signin?next=/contracts/${id}/terms`);

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, id))
    .limit(1);
  if (!project || project.deletedAt) notFound();

  const assigned = (project.assignedMemberIds ?? []) as string[];
  const admins = (project.adminUserIds ?? []) as string[];
  const isTalent = assigned.includes(user.id);
  const isAdmin = user.isAdmin || admins.includes(user.id);
  if (!isTalent && !isAdmin) notFound();

  // Not a direct engagement. Nothing here to review.
  if (!project.engagementState) redirect(engagementHref(project));

  const [client] = project.clientRefId
    ? await db
        .select({ displayName: clients.displayName })
        .from(clients)
        .where(eq(clients.id, project.clientRefId))
        .limit(1)
    : [];
  const clientDisplayName = client?.displayName ?? project.clientId;

  const files = ((project.engagementAttachments ?? []) as EngagementAttachment[]).map(
    (f) => ({ name: f.name, sizeBytes: f.sizeBytes }),
  );
  const links = (project.engagementLinks ?? []) as { label: string; url: string }[];

  // What is waiting on the Builder, if anything: the first offer, or an
  // amendment to terms they already accepted (contract flow PR 4).
  const [pending] = await db
    .select()
    .from(engagementTerms)
    .where(and(eq(engagementTerms.projectId, id), eq(engagementTerms.status, "pending")))
    .limit(1);
  const offered = pending ? termsOfRow(pending, project.engagementRate) : termsOfProject(project);
  const amendment =
    pending && project.engagementState === "accepted"
      ? { changes: builderTermChanges(termsOfProject(project), offered) }
      : null;

  // Already decided. Show what happened rather than the buttons.
  if (
    !pending ||
    (project.engagementState !== "awaiting_talent" && project.engagementState !== "accepted")
  ) {
    const accepted = project.engagementState === "accepted";
    return (
      <main className="mx-auto max-w-2xl px-4 py-10">
        <div
          className={`rounded-2xl border p-6 ${
            accepted
              ? "border-[var(--surface-border)] bg-[var(--surface)]"
              : "border-red-500/50 bg-red-500/5"
          }`}
        >
          <p className="text-[11px] uppercase tracking-wider text-ink-muted">
            {clientDisplayName}
          </p>
          <h1 className="mt-1 text-2xl font-semibold">{project.title}</h1>
          <p className="mt-4 text-sm text-ink-muted">
            {!accepted
              ? "These terms were sent back."
              : project.status === "awarded"
                ? "Terms accepted. Work starts once the client signs the statement of work."
                : "Terms accepted. This engagement is running."}
          </p>
          {!accepted && project.engagementDeclineReason && (
            <p className="mt-2 rounded-lg bg-[var(--surface-raised)] px-3 py-2 text-sm">
              {project.engagementDeclineReason}
            </p>
          )}
          <Link
            href={`/contracts/${id}`}
            className="mt-5 inline-block text-[11px] text-brand-magentaText hover:underline"
          >
            Open the engagement
          </Link>
        </div>
      </main>
    );
  }

  // The buttons show only to the Builder the terms are addressed to,
  // by the same check decideEngagementTerms refuses with. Being on the
  // roster is not enough once a second member has been added to it.
  const refusal = termsDecisionRefusal(user.id, pending, assigned);

  // Somebody else on the engagement sees the terms, figures and all
  // (2026-12-15, docs/handoff-engagement-transparency.md), and is told
  // why they cannot decide them: seeing is not deciding. An admin
  // looking at the Builder's screen sees it the same way, and cannot act
  // on it either: accepting on their behalf is the hot start this flow
  // removed.
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {refusal && !isAdmin && (
        <div className="mb-5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-raised)] px-4 py-3 text-xs text-ink-muted">
          {refusal}
        </div>
      )}
      {refusal && isAdmin && (
        <div className="mb-5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-raised)] px-4 py-3 text-xs text-ink-muted">
          This is the Builder&rsquo;s review screen, waiting on them
          {amendment ? " to accept an amendment" : ""}. You cannot accept it
          for them.
          {isTalent ? ` ${refusal}` : ""}
        </div>
      )}
      {!refusal ? (
        <EngagementReviewCard
          projectId={project.id}
          title={project.title}
          clientDisplayName={clientDisplayName}
          scope={offered.scope}
          basis={offered.basis}
          payout={String(offered.baseAmount)}
          bonus={offered.bonusAmount === null ? null : String(offered.bonusAmount)}
          clientRate={offered.clientRate === null ? null : String(offered.clientRate)}
          ceilingHours={offered.ceilingHours === null ? null : String(offered.ceilingHours)}
          links={links}
          files={files}
          sentAt={pending.proposedAt}
          termsVersion={pending.version}
          amendment={amendment}
        />
      ) : (
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-6">
          <p className="text-[11px] uppercase tracking-wider text-ink-muted">
            {clientDisplayName}
          </p>
          <h1 className="mt-1 text-2xl font-semibold">{project.title}</h1>
          <p className="mt-3 whitespace-pre-line text-sm text-ink-muted">
            {offered.scope}
          </p>
          {offered.clientRate !== null && (
            <p className="mt-4 text-sm">
              The client pays ${offered.clientRate}
              {offered.basis === "hourly" ? "/hr" : ""}.
            </p>
          )}
          <p className="mt-2 text-sm">
            Builder is guaranteed ${offered.baseAmount}
            {offered.basis === "hourly" ? "/hr" : ""}
            {(offered.bonusAmount ?? 0) > 0
              ? `, plus up to $${offered.bonusAmount}${offered.basis === "hourly" ? "/hr" : ""} earned on the work`
              : ""}
            {offered.ceilingHours !== null
              ? `, not to exceed ${offered.ceilingHours} hours`
              : ", no hours cap set"}
            .
          </p>
          {(links.length > 0 || files.length > 0) && (
            <ul className="mt-4 space-y-1.5">
              {links.map((l) => (
                <li key={l.url}>
                  <a
                    href={l.url}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="text-sm text-brand-magentaText hover:underline"
                  >
                    {l.label}
                  </a>
                </li>
              ))}
              {files.map((f, i) => (
                <li key={`${f.name}:${i}`}>
                  <a
                    href={`/api/engagements/${project.id}/attachments/${i}`}
                    className="text-sm text-brand-magentaText hover:underline"
                  >
                    {f.name}
                  </a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </main>
  );
}
