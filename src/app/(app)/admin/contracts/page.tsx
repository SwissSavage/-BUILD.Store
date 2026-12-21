import { Button } from "@/components/Button";
/**
 * Admin contract index — the entry point for the Phase 1 admin surfaces:
 *   - attribution ledger entry per contract
 *   - revenue split engine + settlement
 *
 * Lists every contract grouped by stage in the lifecycle so an admin can
 * pick the next thing that needs them. Internal projects don't appear here.
 */
import { engagementHref } from "@/lib/notification-href";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth-stub";
import { getContracts } from "@/lib/readers/projects";
import { collectedRevenueNow, contractsNeedingCollection } from "@/lib/collected-revenue";
import { CollectionGapsNotice } from "@/components/CollectionGapsNotice";
import { attributionReader, splitReader, safely } from "@/lib/readers";
import { trashProject } from "@/lib/project-trash-actions";
import {
  HUBSPOT_STAGE_LABELS,
  INDUSTRY_LABELS,
  type Project,
  type AttributionEntry,
  type RevenueSplit,
} from "@/lib/types";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { HubspotStageBadge } from "@/components/HubspotStageBadge";
import { MissingDealRepair } from "@/components/MissingDealRepair";
import { formatBudget } from "@/lib/budget";
import { StatusPill } from "@/components/StatusPill";
import { paperworkForProjects, workAllowed, type PaperworkState } from "@/lib/sow-gate";

export const dynamic = "force-dynamic";

export default async function AdminContractsIndex() {
  const user = await getCurrentUser();
  if (!user || !user.isAdmin) redirect("/dashboard");

  const [{ projects: storedContracts }, splits, attributions] = await Promise.all([
    getContracts(),
    safely(() => splitReader.all(), []),
    safely(() => attributionReader.all(), []),
  ]);
  // What each unsettled contract has collected, summed now from its
  // received client payments, so a figure stored before #364 cannot put
  // a contract in the wrong bucket or keep a paid one out of "ready to
  // settle" (collected-revenue, Bayu's review). Settled ones keep theirs.
  const [liveRevenue, unfinished] = await Promise.all([
    collectedRevenueNow(storedContracts.map((p) => p.id)),
    contractsNeedingCollection(),
  ]);
  const contracts = storedContracts.map((p) =>
    liveRevenue.has(p.id) ? { ...p, collectedRevenue: liveRevenue.get(p.id) ?? null } : p,
  );

  // Bucket by lifecycle stage.
  // Grouped by contract so each card gets its own slice without a
  // query per row — this page renders every contract the cooperative
  // has.
  const attributionsBy = new Map<string, AttributionEntry[]>();
  for (const a of attributions) {
    const list = attributionsBy.get(a.contractId) ?? [];
    list.push(a);
    attributionsBy.set(a.contractId, list);
  }
  const splitsBy = new Map<string, RevenueSplit[]>();
  for (const sp of splits) {
    if (!sp.contractId) continue;
    const list = splitsBy.get(sp.contractId) ?? [];
    list.push(sp);
    splitsBy.set(sp.contractId, list);
  }

  // Which contracts have been settled, from the splits themselves.
  const settledContractIds = new Set(
    splits.map((s) => s.contractId).filter((id): id is string => Boolean(id)),
  );
  const hasSplits = contracts.filter((p) => settledContractIds.has(p.id));
  const collectedUnsettled = contracts.filter(
    (p) => p.collectedRevenue && !hasSplits.includes(p),
  );

  // ── Settled is not the same as paid (2026-11-19) ─────────────
  //
  // Jamar: "I meant move past the settlement or log payments where
  // things show awaiting."
  //
  // Running settlement writes the splits. On a rail with an API that
  // also moves the money, so the two were treated as one thing and
  // the Settled section called itself "Splits dispatched. Read-only
  // audit view."
  //
  // Found has no API. Its payouts land in awaiting_manual and sit
  // there until an admin records the send. So the AWS contract was
  // filed under Settled, described as dispatched and read-only,
  // while $520 had not moved and three rows on its own ledger said
  // "Awaiting manual send".
  //
  // A contract with money still to go out is not finished, and the
  // board should not be the last place to find that out.
  const unsentOn = (p: { id: string }) =>
    (splitsBy.get(p.id) ?? []).filter(
      (sp) =>
        sp.payoutStatus === "awaiting_manual" ||
        sp.payoutStatus === "queued" ||
        sp.payoutStatus === "pending",
    );
  const awaitingPayout = hasSplits.filter((p) => unsentOn(p).length > 0);
  const settled = hasSplits.filter((p) => unsentOn(p).length === 0);

  // ── Buckets ──────────────────────────────────────────────────
  //
  // These keyed off rfpApprovedAt alone, which assumed every contract
  // arrived through RFP intake. A directly-composed engagement never
  // had an RFP, so it filed under "In RFP intake" and stayed there
  // after the Builder accepted and the work started, because in-flight
  // required rfpApprovedAt too. The page would have reported a running
  // engagement as awaiting approval until it was marked completed.
  //
  // An engagement is cleared for flight when its Builder accepts, the
  // same way an RFP contract is cleared when an admin approves it.
  // Different gate, same meaning, so they belong in the same bucket.
  const cleared = (p: Project) =>
    Boolean(p.rfpApprovedAt) || p.engagementState === "accepted";

  // Accepted, running, and the CRM has no record of it. Surfaced here
  // rather than left to somebody noticing in HubSpot.
  const missingDeals = contracts
    .filter((p) => p.engagementState === "accepted" && !p.hubspotDealId)
    .map((p) => ({
      id: p.id,
      title: p.title,
      clientDisplayName: p.clientId,
    }));

  const awaitingTalent = contracts.filter(
    (p) => p.engagementState === "awaiting_talent",
  );
  // Awarded and waiting on paperwork is not running work, so it is no
  // longer filed under In-flight (contract flow PR 5). One batched read
  // for every contract on the page.
  const paperworkBy = await safely(
    () => paperworkForProjects(contracts.map((p) => p.id)),
    new Map<string, PaperworkState>(),
  );
  const waitingOnSow = (p: Project) => {
    const state = paperworkBy.get(p.id);
    return p.status === "awarded" && Boolean(state) && !workAllowed(state!);
  };
  const awaitingSow = contracts.filter((p) => cleared(p) && waitingOnSow(p));
  const inFlight = contracts.filter(
    (p) =>
      cleared(p) && !waitingOnSow(p) && !p.collectedRevenue && p.status !== "completed",
  );
  const pending = contracts.filter(
    (p) => !cleared(p) && p.engagementState !== "awaiting_talent",
  );

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <Link href="/admin" className="text-sm text-ink-muted hover:text-ink">
        ← Admin home
      </Link>
      <h1 className="mt-3 font-display text-4xl font-semibold">Contract operations</h1>
      <p className="mt-2 text-ink-muted">
        Run the attribution ledger and the 85 / 12 / 3 split engine. Each contract
        moves left → right through these stages.
      </p>

      <CollectionGapsNotice contracts={unfinished} />

      {collectedUnsettled.length > 0 && (
        <Section
          title={`Ready to settle (${collectedUnsettled.length})`}
          subtitle="Revenue has landed — run the split engine."
          accent="#D828A0"
          contracts={collectedUnsettled}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
        />
      )}

      <MissingDealRepair engagements={missingDeals} />

      {awaitingTalent.length > 0 && (
        <Section
          title={`Awaiting the Builder (${awaitingTalent.length})`}
          subtitle="Composed and sent. The work starts when they accept the terms, not before."
          accent="#D828A0"
          contracts={awaitingTalent}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
          hideActions
        />
      )}

      {awaitingSow.length > 0 && (
        <Section
          title={`Awarded, awaiting SOW (${awaitingSow.length})`}
          subtitle="No work, time or invoices until the client and the account owner have both signed the statement of work, or a returning-client exception is recorded on the contract."
          accent="#B4740F"
          contracts={awaitingSow}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
          paperworkBy={paperworkBy}
        />
      )}

      {inFlight.length > 0 && (
        <Section
          title={`In-flight (${inFlight.length})`}
          subtitle="Open or active contracts. Log attribution as the work happens."
          accent="#5070F0"
          contracts={inFlight}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
          paperworkBy={paperworkBy}
        />
      )}

      {awaitingPayout.length > 0 && (
        <Section
          title={`Awaiting payout (${awaitingPayout.length})`}
          subtitle="Split, not yet sent. Record the payment once the money has actually moved."
          accent="#B4740F"
          contracts={awaitingPayout}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
        />
      )}

      {settled.length > 0 && (
        <Section
          title={`Settled (${settled.length})`}
          subtitle="Split and paid out. Read-only audit view."
          accent="#007048"
          contracts={settled}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
        />
      )}

      {pending.length > 0 && (
        <Section
          title={`In RFP intake (${pending.length})`}
          subtitle="Vet these in /admin/rfps before they show up here."
          accent="#5070F0"
          contracts={pending}
          attributionsBy={attributionsBy}
          splitsBy={splitsBy}
          hideActions
        />
      )}
    </div>
  );
}

function Section({
  title,
  subtitle,
  accent,
  contracts,
  hideActions = false,
  attributionsBy,
  splitsBy,
  paperworkBy,
}: {
  title: string;
  subtitle: string;
  accent: string;
  contracts: Project[];
  hideActions?: boolean;
  attributionsBy: Map<string, AttributionEntry[]>;
  splitsBy: Map<string, RevenueSplit[]>;
  /** Paperwork state per contract, where the section shows it. */
  paperworkBy?: Map<string, PaperworkState>;
}) {
  return (
    <section className="mt-10">
      <h2
        className="font-display text-2xl font-semibold"
        style={{ color: accent }}
      >
        {title}
      </h2>
      <p className="mt-1 text-sm text-ink-muted">{subtitle}</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {contracts.map((p) => (
          <ContractRow
            key={p.id}
            project={p}
            hideActions={hideActions}
            attributions={attributionsBy.get(p.id) ?? []}
            splits={splitsBy.get(p.id) ?? []}
            paperwork={paperworkBy?.get(p.id)}
          />
        ))}
      </div>
    </section>
  );
}

function ContractRow({
  project,
  hideActions,
  attributions,
  splits,
  paperwork,
}: {
  project: Project;
  hideActions: boolean;
  attributions: AttributionEntry[];
  splits: RevenueSplit[];
  paperwork?: PaperworkState;
}) {
  // Allocated on this contract and not yet sent. Drives the "Log
  // payments" action below, so the row offers a way out of the state
  // it is reporting rather than just naming it.
  const unsent = splits.filter(
    (sp) =>
      sp.payoutStatus === "awaiting_manual" ||
      sp.payoutStatus === "queued" ||
      sp.payoutStatus === "pending",
  ).length;

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <CardEyebrow>{INDUSTRY_LABELS[project.industry]}</CardEyebrow>
          {/* The title was plain text on a card full of links to
              sub-surfaces, so the one thing with no route out of it
              was the contract itself.

              2026-10-29: it pointed at /projects/[id], the member
              view, which is the wrong destination from an admin
              operations board. It goes to the contract hub now, which
              is the page that can actually say what this engagement
              is waiting on. Without this the hub had no entry point
              at all, which is how a surface ends up built and
              unreachable. */}
          <Link href={`/admin/contracts/${project.id}`}>
            <CardTitle className="mt-1 truncate hover:text-brand-magentaText">
              {project.title}
            </CardTitle>
          </Link>
        </div>
        <HubspotStageBadge stage={project.hubspotStage} />
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
        <Stat label="Budget" value={formatBudget(project.budget)} />
        <Stat
          label="Collected"
          value={
            project.collectedRevenue
              ? `$${Number(project.collectedRevenue).toLocaleString()}`
              : "—"
          }
        />
        <Stat
          label="Attribution"
          value={attributions.length === 0 ? "0 entries" : `${attributions.length} logged`}
        />
      </div>

      {paperwork && paperwork.kind !== "not_required" && (
        <p className="mt-3 text-xs">
          <StatusPill
            tone={
              paperwork.kind === "executed"
                ? "good"
                : paperwork.kind === "waived" || paperwork.kind === "amending"
                  ? "info"
                  : "waiting"
            }
          >
            {paperwork.kind === "executed"
              ? "SOW executed"
              : paperwork.kind === "waived"
                ? "SOW waived"
                : paperwork.kind === "amending"
                  ? "Amended SOW out for signature"
                  : paperwork.kind === "missing"
                  ? "No SOW attached"
                  : paperwork.signed
                    ? "SOW awaiting countersignature"
                    : "SOW out for signature"}
          </StatusPill>
        </p>
      )}

      {project.hubspotStage && (
        <p className="mt-3 text-xs text-ink-faint">
          HubSpot deal stage: {HUBSPOT_STAGE_LABELS[project.hubspotStage]}
        </p>
      )}

      {hideActions && (
        <div className="mt-4 border-t border-[var(--surface-border)] pt-4">
          <Link
            href={engagementHref(project)}
            className="text-xs text-brand-magentaText hover:underline"
          >
            Open the engagement →
          </Link>
        </div>
      )}

      {!hideActions && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-[var(--surface-border)] pt-4">
          <Link
            href={`/admin/contracts/${project.id}/tracker`}
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:bg-[var(--surface-inset)]"
          >
            Milestone tracker
          </Link>
          <Link
            href={`/admin/contracts/${project.id}/attribution`}
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:bg-[var(--surface-inset)]"
          >
            {attributions.length === 0 ? "Start attribution" : "Edit attribution"}
          </Link>
          <Link
            href={`/admin/contracts/${project.id}/ledger`}
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:bg-[var(--surface-inset)]"
          >
            AR / AP ledger
          </Link>
          {/*
            Reviews sit beside the ledger and settlement, which is the
            point: "Reviews need their own section, just like
            settlement." A section reachable from one page is not a
            section, it is a subpage.
          */}
          <Link
            href={`/admin/contracts/${project.id}/reviews`}
            className="rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Reviews
          </Link>
          <Link
            href={`/admin/contracts/${project.id}/settle`}
            className={`rounded-full px-3 py-1.5 text-xs font-medium text-white ${
              splits.length > 0 ? "" : "shadow"
            }`}
            style={{
              backgroundColor: splits.length > 0 ? "#007048" : "#D828A0",
            }}
          >
            {splits.length > 0 ? "View settlement" : "Settle revenue"}
          </Link>
          {/*
            The step after settlement, which had no entry point from
            here at all. Settling writes the splits; on a rail with no
            API somebody then has to record that the money actually
            moved, and until now the only route to that control was
            already knowing /admin/payments exists.

            Shown only while something on THIS contract is unsent, so
            it disappears once the work is done rather than sitting
            there as another permanent button.
          */}
          {unsent > 0 && (
            <Link
              href="/admin/payments"
              className="rounded-full px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: "#B4740F" }}
            >
              Log {unsent} payment{unsent === 1 ? "" : "s"} →
            </Link>
          )}
        </div>
      )}

      {/* Delete. Soft — goes to /admin/trash and is restorable for 30
          days. Refuses outright once a payout has been dispatched,
          since at that point the contract is a financial record.
          Sits on this page as well as /admin/projects because this is
          where you come looking for a contract. */}
      <details className="mt-3">
        <summary className="cursor-pointer text-[11px] text-ink-faint hover:text-brand-magentaText">
          Delete contract
        </summary>
        <form action={trashProject} className="mt-2 max-w-sm space-y-2">
          <input type="hidden" name="id" value={project.id} />
          <input
            name="reason"
            placeholder="Reason (optional)"
            className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-1.5 text-xs text-ink"
          />
          <Button
            type="submit"
            className="rounded-full border border-brand-magenta/50 px-3 py-1.5 text-[11px] text-brand-magentaText hover:border-brand-magenta"
          >
            Move to trash
          </Button>
        </form>
      </details>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg bg-[var(--surface-inset)] px-3 py-2">
      <div className="text-[10px] uppercase tracking-wider text-ink-faint">
        {label}
      </div>
      <div className="mt-0.5 font-medium text-ink">{value}</div>
    </div>
  );
}
