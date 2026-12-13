/**
 * /admin/contracts/[id] — the engagement, as one object.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS PAGE EXISTS (2026-10-28)
 *
 * Jamar: "admins should be able to settle cards directly from the job.
 * That's most practical."
 *
 * A contract had four admin pages hanging off it, attribution, ledger,
 * settle and tracker, and no page of its own. The URL structure
 * mirrored the machinery, four tables so four screens, and the
 * engagement itself had nowhere to live. You navigated the engine
 * instead of the deal.
 *
 * The cost of that is not clicks. It is that the order of operations
 * became knowledge somebody had to carry in their head. Attribution
 * has to precede settlement because the contributor pool divides by
 * it. Revenue has to land before the allocator will render. Owners
 * have to be set before settlement or the 12% operations pool is
 * written with no recipient. None of those four pages knows about the
 * other three, so none of them could ever say so, and the first time
 * anyone found out was by asking.
 *
 * This page knows about all of them. It reads the state of each stage,
 * says which are done, and names the unmet prerequisites on the ones
 * that are not.
 *
 * WHY THERE IS NO SETTLE BUTTON HERE
 *
 * Settlement writes money and cannot be taken back. Collapsing it to
 * one click on a summary card is how a split gets written against
 * empty attribution at eleven at night. The stages are consolidated;
 * the gates are not. Each action still happens on the surface that
 * owns it, with the full context in front of you.
 *
 * The one exception is the owners field, which is inline, because it
 * is a single column, it blocks settlement, and the only reason it was
 * ever somewhere else is that it happened to live on a project edit
 * form.
 * ─────────────────────────────────────────────────────────────
 */
import { collectedRevenueNow } from "@/lib/collected-revenue";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import {
  attributionEntries,
  buildVouchers,
  customerFeedback,
  invoices as invoicesTable,
  portfolioEntries,
  revenueSplits,
} from "@/db/schema";
import { requireAdmin } from "@/lib/auth-stub";
import { getProjectById } from "@/lib/readers/projects";
import { getAllUsers } from "@/lib/readers/users";
import { getRemittancesForContract } from "@/lib/readers/remittances";
import { getMilestonesForProject, safely } from "@/lib/readers";
import { setContractOwners } from "@/lib/contract-owner-actions";
import { publicName } from "@/lib/types";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { AdminOwnerField } from "@/components/AdminOwnerField";
import { EngagementRolePicker } from "@/components/EngagementRolePicker";
import { getEngagementRoles } from "@/lib/readers";
import { MilestoneProgress } from "@/components/MilestoneProgress";
import { StatusPill, type StatusTone } from "@/components/StatusPill";
import { isClientPayment } from "@/lib/collection-math";
import { AttachSowForm } from "@/components/AttachSowForm";
import { getOpenInboxDocuments, getSowVersionsForProject, type SowVersionRow } from "@/lib/readers/sows";
import { refetchSowSignedCopy } from "@/lib/sow-actions";
import { SowRefreshButton } from "@/components/SowRefreshButton";
import { HubspotWinRetryButton } from "@/components/HubspotWinRetryButton";
import { accountOwnerEmail } from "@/lib/sow-documents";
import { SowWaiverForm } from "@/components/SowWaiverForm";
import { SowFilingForm } from "@/components/SowFilingForm";
import { sowFilingStatus, type SowFilingStatus } from "@/lib/sow-documents";
import {
  completedContractsForSameClient,
  paperworkFor,
  type PaperworkState,
} from "@/lib/sow-gate";

export const dynamic = "force-dynamic";

const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD" });

const SOW_STATUS: Record<SowVersionRow["signatureStatus"], { tone: StatusTone; word: string }> = {
  draft: { tone: "neutral", word: "Draft in Documenso" },
  sent: { tone: "waiting", word: "Out for signature" },
  viewed: { tone: "waiting", word: "Opened, not signed" },
  signed: { tone: "good", word: "Executed" },
  declined: { tone: "bad", word: "Declined" },
  voided: { tone: "bad", word: "Cancelled in Documenso" },
};

const shortDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "";

/**
 * The SOW, attached from Documenso (PR 3). Executed means Documenso
 * reported the whole document completed AND the account owner is among
 * the signers. A completed document without the owner says so rather
 * than passing as done.
 */
function SowStage({
  projectId,
  versions,
  inbox,
  hubspotOwed,
  paperwork,
  returningEvidence,
  filing,
}: {
  projectId: string;
  versions: SowVersionRow[];
  inbox: Array<{ documensoId: string; title: string | null }>;
  /** The deal is won here and HubSpot has not accepted it yet. */
  hubspotOwed: { error: string | null } | null;
  /** The gate's own answer (src/lib/sow-gate.ts), so this page and the
   *  writers it explains cannot disagree. */
  paperwork: PaperworkState | null;
  /** The client's other completed contracts, if any. */
  returningEvidence: Array<{ id: string; title: string }>;
  /** Where the executed version stands in the agreements registry. */
  filing: SowFilingStatus | null;
}) {
  const current = versions.find((v) => !v.supersededAt) ?? null;
  const earlier = versions.filter((v) => v !== current);
  const owner = accountOwnerEmail();
  const executed = paperwork?.kind === "executed";
  const ownerMissing = current?.signatureStatus === "signed" && !current.countersignedAt;

  return (
    <Stage
      n={1}
      title="Statement of work"
      done={executed}
      detail={
        current
          ? `v${current.versionNumber}: ${current.title ?? "Untitled"} (Documenso ${current.documensoId})`
          : "No SOW attached. It is written and sent from Documenso, then attached here, so the contract holds the record of what was signed."
      }
    >
      {current && (
        <div className="space-y-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            {/* "Executed" needs the countersignature too. A completed
                document without it says what is missing instead. */}
            {ownerMissing ? (
              <StatusPill tone="bad">
                {current.recipients.length === 0
                  ? "Completed, signers unknown"
                  : "Completed, not countersigned"}
              </StatusPill>
            ) : (
              <StatusPill tone={SOW_STATUS[current.signatureStatus].tone}>
                {SOW_STATUS[current.signatureStatus].word}
              </StatusPill>
            )}
            {current.signedAt && (
              <span className="text-ink-muted">Completed {shortDate(current.signedAt)}</span>
            )}
          </div>
          {ownerMissing && (
            <p className="rounded-lg border border-[var(--fm-red-text)]/40 px-3 py-2 text-ink">
              {current.recipients.length === 0
                ? "Documenso reports it completed, but who signed could not be read. Check with Documenso again to fill it in."
                : `Documenso reports it completed, but the account owner (${owner}) is not among the signers. It is not executed until FM countersigns.`}
            </p>
          )}
          {current.recipients.length > 0 && (
            <ul className="space-y-0.5 text-ink-muted">
              {current.recipients.map((r) => (
                <li key={r.email}>
                  {r.name ?? r.email}
                  {r.email === owner ? " (account owner)" : ""}:{" "}
                  {String(r.signingStatus ?? "").toUpperCase() === "SIGNED"
                    ? `signed${r.signedAt ? ` ${shortDate(r.signedAt)}` : ""}`
                    : String(r.signingStatus ?? "").toUpperCase() === "REJECTED"
                      ? "declined"
                      : r.role === "CC" || r.role === "VIEWER"
                        ? "copied"
                        : "not signed yet"}
                </li>
              ))}
            </ul>
          )}
          {current.signatureStatus === "signed" &&
            (current.hasSignedCopy ? (
              <a
                href={`/api/admin/sow-versions/${encodeURIComponent(current.id)}/signed-copy`}
                className="text-brand-magentaText hover:underline"
              >
                Signed copy (PDF) ↓
              </a>
            ) : (
              <form action={refetchSowSignedCopy} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="versionId" value={current.id} />
                <span className="text-ink">
                  No signed copy stored
                  {current.pdfFetchError ? `: ${current.pdfFetchError}` : "."}
                </span>
                <button
                  type="submit"
                  className="rounded-full border border-[var(--surface-border)] px-3 py-1 hover:border-brand-magenta hover:text-brand-magentaText"
                >
                  Fetch it again
                </button>
              </form>
            ))}
          {/* For an event that never arrived, or arrived without what it
              needed: reads the document and brings this version up to
              it, forward only (PR 352 review). */}
          {!executed && <SowRefreshButton versionId={current.id} />}
          {executed && filing?.kind === "filed" && (
            <p className="text-ink-muted">
              Filed in the{" "}
              <Link href="/admin/agreements" className="text-brand-magentaText hover:underline">
                agreements registry
              </Link>
              .
            </p>
          )}
          {executed && filing?.kind === "unfiled" && (
            <div className="space-y-2 rounded-lg border border-[var(--fm-red-text)]/40 px-3 py-2 text-ink">
              <p>
                <StatusPill tone="bad">Not filed</StatusPill>{" "}
                {filing.choice.kind === "found"
                  ? `Not in the agreements registry yet: it was executed before filing existed, or the filing failed. It will be filed under ${filing.choice.signer.name ?? filing.choice.signer.email} (${filing.choice.signer.email}).`
                  : filing.choice.kind === "ambiguous"
                    ? "Not filed: more than one person outside the cooperative signed, and none is the client's primary contact on record, so who signed for the client is not guessed."
                    : "Not filed: nobody outside the cooperative signed this version (only the account owner, an admin or the crew), so there is no client to file it under."}
              </p>
              {filing.choice.kind === "found" && (
                <SowFilingForm projectId={projectId} versionId={current.id} />
              )}
              {filing.choice.kind === "ambiguous" && (
                <SowFilingForm
                  projectId={projectId}
                  versionId={current.id}
                  candidates={filing.choice.candidates.map((c) => ({
                    email: c.email,
                    name: c.name ?? null,
                  }))}
                />
              )}
            </div>
          )}
          {executed && hubspotOwed && (
            <div className="space-y-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] px-3 py-2">
              <p>
                The SOW is executed, but HubSpot has not moved the deal to
                closed won yet.{hubspotOwed.error ? ` ${hubspotOwed.error}` : ""}
              </p>
              <HubspotWinRetryButton projectId={projectId} />
            </div>
          )}
          {earlier.length > 0 && (
            <details className="text-ink-muted">
              <summary className="cursor-pointer">
                {earlier.length} earlier {earlier.length === 1 ? "version" : "versions"}, kept on the record
              </summary>
              <ul className="mt-1 space-y-0.5">
                {earlier.map((v) => (
                  <li key={v.id}>
                    v{v.versionNumber}: {v.title ?? "Untitled"} (Documenso {v.documensoId}),{" "}
                    {SOW_STATUS[v.signatureStatus].word.toLowerCase()}, replaced {shortDate(v.supersededAt)}
                    {v.changeNote ? `. ${v.changeNote}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {paperwork?.kind === "amending" && (
        <p className="mt-3 text-xs text-ink-muted">
          An earlier version was executed and governs until this one is,
          so work carries on meanwhile.
        </p>
      )}
      {paperwork && !executed && paperwork.kind !== "amending" && (
        <div className="mt-4 space-y-2 border-t border-[var(--surface-border)] pt-3 text-xs">
          {paperwork.kind === "waived" ? (
            <p className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] px-3 py-2 text-ink">
              <StatusPill tone="info">SOW waived</StatusPill>{" "}
              Work may start before the SOW is signed. Recorded{" "}
              {paperwork.by ? `by ${paperwork.by} ` : ""}on {shortDate(paperwork.at)}:{" "}
              {paperwork.reason}
            </p>
          ) : (
            <>
              <p className="text-ink">
                <StatusPill tone="waiting">Work waits on the SOW</StatusPill>{" "}
                No time, milestones or invoices until it is executed.
              </p>
              <p className="text-ink-muted">
                {returningEvidence.length > 0
                  ? `This client completed ${returningEvidence.map((c) => c.title).join(", ")} with the cooperative. A returning client may start before the SOW is signed.`
                  : "A returning client may start before the SOW is signed. No completed contract for this client is on record here, so say what makes them one."}
              </p>
              <SowWaiverForm
                projectId={projectId}
                suggestedReason={
                  returningEvidence.length > 0
                    ? `Returning client: completed ${returningEvidence.map((c) => c.title).join(", ")}.`
                    : undefined
                }
              />
            </>
          )}
        </div>
      )}
      <div
        className={
          current || (paperwork && !executed && paperwork.kind !== "amending")
            ? "mt-4 border-t border-[var(--surface-border)] pt-3"
            : undefined
        }
      >
        <AttachSowForm projectId={projectId} inbox={inbox} replacing={Boolean(current)} />
      </div>
    </Stage>
  );
}

/**
 * One stage of the engagement.
 *
 * `blockedBy` is the whole point of the component. A stage that cannot
 * run says why, in the words of the thing that is missing, rather than
 * rendering a link that leads to a page which refuses.
 */
function Stage({
  n,
  title,
  done,
  detail,
  blockedBy,
  href,
  hrefLabel,
  children,
}: {
  n: number;
  title: string;
  done: boolean;
  detail?: string;
  blockedBy?: string[];
  href?: string;
  hrefLabel?: string;
  children?: React.ReactNode;
}) {
  const blocked = (blockedBy?.length ?? 0) > 0;
  return (
    <Card className={done ? "border-[#13A06A]/40" : undefined}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-medium"
            style={
              done
                ? { backgroundColor: "rgba(19,160,106,0.15)", color: "#13A06A" }
                : {
                    backgroundColor: "rgba(102,102,102,0.15)",
                    color: "var(--ink-muted)",
                  }
            }
          >
            {done ? "✓" : n}
          </span>
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            {detail && (
              <p className="mt-1 text-xs text-ink-muted">{detail}</p>
            )}
          </div>
        </div>
        {href && !blocked && (
          <Link
            href={href}
            className="shrink-0 text-xs text-brand-magentaText hover:underline"
          >
            {hrefLabel ?? "Open"} →
          </Link>
        )}
      </div>

      {blocked && (
        <p className="mt-3 rounded-lg border border-brand-magenta/40 bg-brand-magenta/5 px-3 py-2 text-xs text-ink">
          Waiting on {blockedBy!.join(", ")}.
        </p>
      )}

      {children && <div className="mt-3">{children}</div>}
    </Card>
  );
}

export default async function ContractHubPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const viewer = await requireAdmin();
  const { id } = await params;

  const project = await getProjectById(id);
  if (!project || project.kind !== "contract") notFound();

  const [
    { users: roster },
    engagementRoles,
    attributions,
    splits,
    invoices,
    vouchers,
    feedback,
    portfolio,
    milestones,
    statements,
    sowVersions,
    inbox,
  ] = await Promise.all([
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => getEngagementRoles(id), new Map<string, string[]>()),
    safely(
      () =>
        db
          .select()
          .from(attributionEntries)
          .where(eq(attributionEntries.contractId, id)),
      [],
    ),
    safely(
      () => db.select().from(revenueSplits).where(eq(revenueSplits.contractId, id)),
      [],
    ),
    safely(
      () => db.select().from(invoicesTable).where(eq(invoicesTable.contractId, id)),
      [],
    ),
    safely(
      () =>
        db
          .select()
          .from(buildVouchers)
          .where(eq(buildVouchers.sourceRefId, id)),
      [],
    ),
    safely(
      () =>
        db
          .select()
          .from(customerFeedback)
          .where(eq(customerFeedback.contextId, id)),
      [],
    ),
    safely(
      () =>
        db
          .select()
          .from(portfolioEntries)
          .where(eq(portfolioEntries.projectId, id))
          .limit(1),
      [],
    ),
    safely(() => getMilestonesForProject(id), []),
    safely(() => getRemittancesForContract(id), []),
    safely(() => getSowVersionsForProject(id), [] as SowVersionRow[]),
    safely(() => getOpenInboxDocuments(), []),
  ]);

    // The 12% executive pool is a share of revenue, not a platform
  // permission. Filtering candidates by users.isAdmin conflated the
  // two and meant partners who ran the deal could never be put on
  // it: Rob is not flagged isAdmin, so he never appeared. Same list
  // the settle page already offers, which had it right.
  const adminRoster = roster.filter(
    (u) => u.membershipTier !== "viewer" && !u.suspendedAt,
  );
  const nameById = new Map(roster.map((u) => [u.id, publicName(u)]));

  const owners = project.adminUserIds ?? [];
  const hasOwners = owners.length > 0;
  const hasAttribution = attributions.length > 0;
  // Summed now from the received client payments until the contract is
  // settled, not the stored figure (collected-revenue, Bayu's review).
  const liveCollected = (await collectedRevenueNow([project.id])).get(project.id) ?? null;
  const collected = liveCollected ? Number(liveCollected) : 0;
  const hasRevenue = collected > 0;
  const isSettled = splits.length > 0;
  // Client payments only, the same rows collectedRevenue is summed
  // from. Builder invoices are marked received when approved and used
  // to be counted here as if the client had paid them.
  const received = invoices.filter(
    (i) => i.status === "received" && isClientPayment(i.direction),
  );
  const entry = portfolio[0] ?? null;
  const completedMilestones = milestones.filter(
    (m) => m.status === "completed",
  ).length;

  // Self-billing, from the admin side. A statement nobody confirmed is
  // the open end of a settlement, and a disputed one is somebody saying
  // we got the money wrong. Both belong on the hub rather than only on
  // the recipient's own payouts page.
  const confirmed = statements.filter((r) => r.acknowledgedAt).length;
  const disputed = statements.filter((r) => r.disputedAt);

  // The prerequisites, stated once. Everything below reads them rather
  // than re-deriving its own opinion of what blocks what.
  const settleBlockers: string[] = [];
  if (!hasRevenue) settleBlockers.push("revenue to land on the ledger");
  if (!hasAttribution) settleBlockers.push("attribution entries");

  // Executed means Documenso completed the SOW and the account owner
  // signed it. One test, the gate's, for the header, the stage and
  // every writer that refuses work (contract flow PR 5).
  const currentSow = sowVersions.find((v) => !v.supersededAt);
  const [paperwork, returningEvidence, filing] = await Promise.all([
    safely(() => paperworkFor(id), null),
    safely(() => completedContractsForSameClient(id), []),
    currentSow ? safely(() => sowFilingStatus(currentSow.id), null) : Promise.resolve(null),
  ]);
  const sowExecuted = paperwork?.kind === "executed" || paperwork?.kind === "amending";

  const stage = isSettled
    ? "Settled"
    : hasRevenue
      ? "Ready to settle"
      : project.status === "completed"
        ? "Delivered, unbilled"
        : project.status === "awarded"
          ? sowExecuted
            ? "Awarded, SOW executed"
            : paperwork?.kind === "waived"
              ? "Awarded, SOW waived (returning client)"
              : "Awarded, awaiting SOW"
          : project.status === "open"
            ? "Open for bids"
            : project.engagementState === "awaiting_talent"
              ? "Awaiting the Builder"
              : "In flight";

  // Who is on the crew, by name. An awarded RFP puts every Builder on
  // the approved quote here; without it the page never said who won.
  const crewNames = (project.assignedMemberIds ?? []).map((uid) => {
    const u = roster.find((r) => r.id === uid);
    return u ? publicName(u) : uid;
  });

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <Link
        href="/admin/contracts"
        className="text-sm text-ink-muted hover:text-ink"
      >
        ← Contract operations
      </Link>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <CardEyebrow>
            {project.isRfp ? "Won through an RFP" : "Direct engagement"}
          </CardEyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold">
            {project.title}
          </h1>
        </div>
        <span
          className="mt-2 shrink-0 rounded-full px-3 py-1 text-[11px] uppercase tracking-wider"
          style={{
            backgroundColor: isSettled
              ? "rgba(19,160,106,0.15)"
              : "rgba(80,112,240,0.15)",
            color: isSettled ? "#13A06A" : "#5070F0",
          }}
        >
          {stage}
        </span>
      </div>

      <p className="mt-2 text-sm text-ink-muted">
        Every stage of this engagement, and what each one is waiting on.
        Actions still happen on the surface that owns them.
      </p>

      <p className="mt-3 text-sm text-ink">
        <span className="text-ink-muted">Crew: </span>
        {crewNames.length > 0 ? crewNames.join(", ") : "nobody assigned yet"}
      </p>

      <div className="mt-8 space-y-4">
        <SowStage
          projectId={project.id}
          versions={sowVersions}
          inbox={inbox.map((d) => ({ documensoId: d.documensoId, title: d.title }))}
          hubspotOwed={
            project.hubspotStage === "closed_won" &&
            project.hubspotDealId &&
            !project.hubspotWonSyncedAt
              ? { error: project.hubspotSyncError ?? null }
              : null
          }
          paperwork={paperwork}
          returningEvidence={returningEvidence}
          filing={filing}
        />

        <Stage
          n={2}
          title="Executive share"
          done={hasOwners}
          detail={
            hasOwners
              ? owners.map((o) => nameById.get(o) ?? o).join(", ")
              : "The 12% executive pool splits evenly across this list at settlement. Anyone who ran the deal belongs here, whether or not they are an app administrator. Empty means that share is written with no recipient."
            }
        >
          {!isSettled && (
            <form action={setContractOwners}>
              <input type="hidden" name="projectId" value={project.id} />
              <AdminOwnerField
                admins={adminRoster}
                selected={owners}
                currentAdminId={viewer.id}
                hint="Splits the 12% evenly at settlement, can open reference files, and hears about overdue milestones. Members and partners, not just administrators."
              />
              <button
                type="submit"
                className="mt-3 rounded-full border border-[var(--surface-border)] px-4 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
              >
                Save owners
              </button>
            </form>
          )}

          {/*
            Roles are set here, where the owners are, rather than left
            to review time. Jamar: "we should be setting roles at
            contract signing, that's usually predetermined, but that
            should be editable after."

            Predetermined is the point. Who holds the client, who
            directs the work, who pays, is known when the deal is
            struck. Leaving it until reviews go out meant the first
            time anybody wrote it down was the moment it decided what
            questions got asked about them.

            Still editable afterwards, here and on the reviews
            surface. What somebody did can turn out differently from
            what was agreed.
          */}
          {owners.length > 0 && (
            <div className="mt-6 border-t border-[var(--surface-border)] pt-4">
              <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                What each of them does on this engagement
              </p>
              <p className="mt-1 text-[11px] text-ink-faint">
                Decides which questions get asked about them when
                reviews go out. Nobody is rated on work they did not do.
              </p>
              <div className="mt-3 space-y-3">
                {owners.map((ownerId) => (
                  <div
                    key={ownerId}
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-inset)] p-3"
                  >
                    <div className="text-sm font-medium">
                      {nameById.get(ownerId) ?? ownerId}
                    </div>
                    <EngagementRolePicker
                      projectId={project.id}
                      userId={ownerId}
                      personName={nameById.get(ownerId) ?? "They"}
                      current={engagementRoles.get(ownerId) ?? []}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}
        </Stage>

        <Stage
          n={3}
          title="Delivery"
          done={milestones.length > 0 && completedMilestones === milestones.length}
          detail={
            milestones.length === 0
              ? "No milestones on this engagement."
              : `${completedMilestones} of ${milestones.length} landed.`
          }
          href={`/admin/contracts/${project.id}/tracker`}
          hrefLabel="Tracker"
        >
          <MilestoneProgress
            completed={completedMilestones}
            total={milestones.length}
            label="Milestones"
            compact
          />
        </Stage>

        <Stage
          n={4}
          title="Attribution"
          done={hasAttribution}
          detail={
            hasAttribution
              ? `${attributions.length} ${attributions.length === 1 ? "entry" : "entries"} logged. This is what the 85% contributor pool divides by.`
              : "Nobody is on the ledger yet, so the contributor pool has nothing to divide by."
          }
          href={`/admin/contracts/${project.id}/attribution`}
          hrefLabel="Attribution"
        />

        <Stage
          n={5}
          title="Revenue"
          done={hasRevenue}
          detail={
            hasRevenue
              ? `${usd(collected)} collected across ${received.length} paid client ${received.length === 1 ? "invoice" : "invoices"}.`
              : `${invoices.length} ${invoices.length === 1 ? "invoice" : "invoices"} on file, no client payment fully received yet. Recording one on the ledger or on /admin/invoices is what writes collectedRevenue.`
          }
          href={`/admin/contracts/${project.id}/ledger`}
          hrefLabel="Ledger"
        />

        <Stage
          n={6}
          title="Settlement"
          done={isSettled}
          blockedBy={isSettled ? undefined : settleBlockers}
          detail={
            isSettled
              ? `${splits.length} splits written. This is also what set the contract to completed.`
              : "Writes the 85/12/3 splits, flips the contract to completed, and issues the $BUILD vouchers in the same pass."
          }
          href={`/admin/contracts/${project.id}/settle`}
          hrefLabel="Settle"
        />

        <Stage
          n={7}
          title="Vouchers"
          done={vouchers.length > 0}
          detail={
            vouchers.length > 0
              ? `${vouchers.length} issued, ${usd(vouchers.reduce((a, v) => a + Number(v.amount), 0))} total.`
              : "Issued automatically by settlement. Nothing to do here by hand, and issuing manually beforehand double-issues."
          }
          href={vouchers.length > 0 ? "/admin/vouchers" : undefined}
          hrefLabel="Vouchers"
        />

        <Stage
          n={8}
          title="Payout statements"
          done={statements.length > 0 && confirmed === statements.length}
          blockedBy={isSettled ? undefined : ["settlement"]}
          detail={
            statements.length === 0
              ? "Issued automatically by settlement, one per recipient, cash and $BUILD on the same document. Nobody invoices us."
              : disputed.length > 0
                ? `${disputed.length} disputed: ${disputed
                    .map((r) => r.recipientLabel)
                    .join(", ")}. Read the note on the recipient's statement and correct the allocation if they are right.`
                : `${confirmed} of ${statements.length} confirmed by the recipient. The confirmation is the record an invoice would have been.`
          }
          href={`/admin/contracts/${project.id}/attribution`}
          hrefLabel="Attribution"
        />

        <Stage
          n={9}
          title="Reviews"
          done={feedback.length > 0}
          detail={
            /*
              Was "Client feedback", pointing at the settle page with
              an "Issue link" label. Both parts are now wrong: reviews
              are more than the client's reading, and the link is not
              something anyone issues — it goes out on every milestone
              with no control to skip it. A stage that tells an admin
              to press a button that no longer exists is worse than no
              stage.
            */
            Number(project.talentBonusAmount ?? 0) > 0
              ? feedback.length > 0
                ? `${feedback.length} client reading${feedback.length === 1 ? "" : "s"} in. Blended with peer and PM, this decides what share of the Bonus Margin is earned.`
                : "Nothing back from the client yet. Requests go out automatically as milestones complete. Settlement waits on this while there is a Bonus Margin to resolve."
              : feedback.length > 0
                ? `${feedback.length} client reading${feedback.length === 1 ? "" : "s"} in. No Bonus Margin here, so this feeds standing only.`
                : "No Bonus Margin on this engagement, so reviews feed standing only and nothing waits on them. They still go out."
          }
          href={`/admin/contracts/${project.id}/reviews`}
          hrefLabel="Reviews"
        />

        <Stage
          n={10}
          title="Portfolio"
          done={entry?.state === "published"}
          blockedBy={
            project.status === "completed" ? undefined : ["the contract to complete"]
          }
          detail={
            entry
              ? entry.state === "published"
                ? `Published as a case study, with consent from ${entry.clientConsentBy}.`
                : entry.clientConsentAt
                  ? "Written up and the client has agreed. Ready to publish."
                  : "Written up. Needs recorded client consent before it can be published."
              : "Not written up. Nothing reaches the public case studies without going through here first."
          }
          href="/admin/portfolio"
          hrefLabel="Portfolio"
        />
      </div>

      {/* The full record, for the fields this page does not carry.
          Linked from here because /admin/projects/[id]/edit was
          reachable by typing the URL and no other way, which is how
          the owner pool ended up invisible for months. */}
      <div className="mt-8 flex flex-wrap items-center gap-4 text-xs">
        <Link
          href={`/admin/projects/${project.id}/edit`}
          className="text-brand-magentaText hover:underline"
        >
          Edit the full record →
        </Link>
        <Link
          href={`/contracts/${project.id}`}
          target="_blank"
          rel="noreferrer"
          className="text-ink-muted hover:text-ink"
        >
          Public contract page ↗
        </Link>
      </div>

      <p className="mt-6 text-xs text-ink-faint">
        There is deliberately no settle button on this page. Settlement
        writes money and cannot be undone, so it happens on its own
        surface with the allocator in front of you.
      </p>
    </div>
  );
}
