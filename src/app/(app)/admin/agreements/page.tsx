/**
 * /admin/agreements — signed paperwork registry surface.
 *
 * The single source of truth for "who signed what, when." Every
 * paperwork event (talent-data release, membership covenant, LOI,
 * seller agreement, contributor agreement) lives in one Agreement
 * row. Gate helpers in the rest of the app read from this store to
 * answer questions like "does this member have a current talent-data
 * release on file?"
 *
 * Layout:
 *   1. Author-new form (top) — pick a user, agreement type, provider,
 *      version, signed date, and optional external ref / storage
 *      pointer / notes.
 *   2. Existing rows grouped by user, freshest signature first,
 *      with a Remove action and a light-weight edit affordance.
 *   3. OG unmatched-holder rail — placeholder while the on-chain
 *      reconciliation isn't wired. See task #258 for the eventual
 *      cross-reference against $BUILD holder addresses.
 *
 * Gated to admin. Every mutation writes to the audit log.
 */
import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth-stub";
import { getAllUsers } from "@/lib/readers/users";
import { agreementReader, safely } from "@/lib/readers";
import { publicName } from "@/lib/types";
import type { Agreement, User } from "@/lib/types";
import {
  AGREEMENT_PROVIDER_LABELS,
  AGREEMENT_TYPE_LABELS,
  adminName,
} from "@/lib/types";
import { createAgreement, removeAgreement, sendLoiForSignature, sendNcndaForSignature } from "@/lib/agreement-actions";

import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { Avatar } from "@/components/Avatar";
import { listCounterparties } from "@/lib/writers/counterparties";
import { AttachSowForm } from "@/components/AttachSowForm";
import { StatusPill } from "@/components/StatusPill";
import {
  getAttachableContracts,
  getInboxResolvedCounts,
  getOpenInboxDocuments,
} from "@/lib/readers/sows";
import { dismissInboxDocument } from "@/lib/sow-actions";
import { unfiledExecutedSows } from "@/lib/sow-documents";
import { SowSweepForm } from "@/components/SowFilingForm";

/**
 * Pick the user roster the author form allows to attach agreements
 * to. Members + Partners + Prospects only — Viewers don't have a
 * relationship that would warrant paperwork yet. Admins can attach
 * paperwork to themselves (founder covenant, self-signed talent
 * releases).
 */
function agreementCandidates(roster: User[]) {
  return [...roster]
    .filter(
      (u) =>
        u.membershipTier === "member" ||
        u.membershipTier === "partner",
    )
    .sort((a, b) =>
      publicName(a).localeCompare(publicName(b), "en", { sensitivity: "base" }),
    );
}

/**
 * Sort key for an agreement.
 *
 * signedAt is null while an envelope is still out, so an unsigned row
 * would sort as if it were the oldest thing on file. It falls back to
 * createdAt, which for a sent-but-unsigned envelope is when it went
 * out, and that is the date an admin actually cares about while
 * chasing it.
 */
function agreementDate(a: Agreement): string {
  return a.signedAt ?? a.createdAt ?? "";
}

/**
 * Group agreements by the party they belong to, freshest first.
 *
 * Keyed on userId when it is a member and counterpartyId when it is an
 * outside party, because userId is nullable since migration 0025.
 * Grouping on userId alone would have collapsed every NCNDA in the
 * system into one bucket keyed on null.
 */
function groupAgreementsByUser(rows: Agreement[]): Map<string, Agreement[]> {
  const byUser = new Map<string, Agreement[]>();
  for (const row of rows) {
    const key = row.userId ?? row.counterpartyId ?? "unattached";
    const list = byUser.get(key) ?? [];
    list.push(row);
    byUser.set(key, list);
  }
  for (const list of byUser.values()) {
    list.sort((a, b) => agreementDate(b).localeCompare(agreementDate(a)));
  }
  return byUser;
}

/**
 * Warning message for rows with soft-validation gaps. Adobe Sign /
 * DocuSign entries should carry externalRef; manual entries should
 * carry storageUrl or an explanatory note. Returns null when the row
 * looks clean.
 */
function warningFor(row: Agreement): string | null {
  if (
    (row.provider === "adobesign" || row.provider === "docusign") &&
    !row.externalRef
  ) {
    return `${AGREEMENT_PROVIDER_LABELS[row.provider]}: externalRef missing. Add the envelope id.`;
  }
  if (row.provider === "manual" && !row.storageUrl && !row.notes) {
    return "Manual entry has no storageUrl or notes. File the countersigned artifact under signed-agreements/ and record the path.";
  }
  return null;
}

/**
 * Format an ISO signed-at as `YYYY-MM-DD` for compact table display.
 * Full timestamp is available on hover via `title=`.
 */
function formatSignedAt(iso: string): string {
  return iso.slice(0, 10);
}

export const dynamic = "force-dynamic";

export default async function AdminAgreementsPage() {
  const viewer = await getCurrentUser();
  if (!viewer || !viewer.isAdmin) redirect("/signin?next=/admin/agreements");

  // Reader swap 2026-08-29: signed agreements and the candidate list
  // both read seed data, so a real member's signed LOI never appeared.
  const [
    allAgreements,
    { users: roster },
    counterparties,
    inbox,
    inboxResolved,
    attachable,
    unfiledSows,
  ] = await Promise.all([
    safely(() => agreementReader.all(), []),
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => listCounterparties(), []),
    safely(() => getOpenInboxDocuments(), []),
    safely(() => getInboxResolvedCounts(), { attached: 0, dismissed: 0 }),
    safely(() => getAttachableContracts(), []),
    safely(() => unfiledExecutedSows(), []),
  ]);
  const userById = new Map(roster.map((u) => [u.id, u]));
  const counterpartyById = new Map(counterparties.map((c) => [c.id, c]));

  // Envelopes that have gone out and not come back.
  //
  // Before 2026-09-03 there was nowhere to see this. Rows were only
  // created when Documenso reported completion, so a sent-but-unsigned
  // agreement existed nowhere except the audit log. Jamar: "I just
  // sent out another NCNDA to Aftab, but I'm not seeing it in my
  // inbox." He was right, and there was nothing to see.
  const outstanding = allAgreements
    .filter((a) => !a.signedAt)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));

  const partyName = (a: Agreement): string => {
    if (a.userId) {
      const u = userById.get(a.userId);
      return u ? adminName(u) : a.userId;
    }
    if (a.counterpartyId) {
      const c = counterpartyById.get(a.counterpartyId);
      if (c) return c.company ? `${c.name} (${c.company})` : c.name;
    }
    return "Unattached";
  };

  const rows = [...allAgreements].sort((a, b) =>
    agreementDate(b).localeCompare(agreementDate(a)),
  );
  const grouped = groupAgreementsByUser(rows);
  const candidates = agreementCandidates(roster);

  const totalRows = rows.length;
  const totalWarnings = rows.filter((r) => warningFor(r) !== null).length;

  return (
    <div className="mx-auto max-w-4xl px-6 py-12">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <CardEyebrow>Admin · Signed agreements</CardEyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold">
            Paperwork registry
          </h1>
          <p className="mt-3 max-w-2xl text-sm text-ink-muted">
            The single source of truth for who signed what, when. One
            row per signature event — re-signing a revised covenant
            creates a new row, the old row stays for the historical
            record. Gate helpers across the platform read from this
            store to answer "does this member have a current signature
            on record?"
          </p>
        </div>
        <div className="text-right text-xs text-ink-faint">
          <p>
            {totalRows} row{totalRows === 1 ? "" : "s"} on file
          </p>
          {totalWarnings > 0 && (
            <p className="text-brand-magentaText">
              {totalWarnings} row{totalWarnings === 1 ? "" : "s"} need
              attention
            </p>
          )}
        </div>
      </div>

      {/* Executed SOWs with no row here: executed before filing existed,
          a filing that failed, or one where who signed for the client
          has to be decided (PR 360 review). Counted, so "none on file"
          is never mistaken for "none executed". */}
      {unfiledSows.length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-2xl font-semibold">
            Executed SOWs not on file ({unfiledSows.length})
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Signed by the client and countersigned, with no row in this
            registry. Filing them writes the same row a completed
            signature would. Any where it is not clear who signed for
            the client stay listed, to settle on the contract page.
          </p>
          <ul className="mt-3 space-y-1 text-sm">
            {unfiledSows.map((s) => (
              <li key={s.versionId}>
                <Link
                  href={`/admin/contracts/${encodeURIComponent(s.projectId)}`}
                  className="text-brand-magentaText hover:underline"
                >
                  {s.projectTitle}
                </Link>{" "}
                <span className="text-ink-faint">v{s.versionNumber}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <SowSweepForm count={unfiledSows.length} />
          </div>
        </section>
      )}

      {/* Send Talent Partner LOI via Documenso */}
      {outstanding.length > 0 && (
        <section className="mt-10">
          <h2 className="font-display text-2xl font-semibold">
            Awaiting signature ({outstanding.length})
          </h2>
          <p className="mt-1 text-sm text-ink-muted">
            Sent and not yet returned. Chase these.
          </p>
          <div className="mt-4 space-y-2">
            {outstanding.map((a) => (
              <Card key={a.id} className="flex flex-wrap items-baseline justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{partyName(a)}</p>
                  <p className="mt-0.5 text-xs text-ink-faint">
                    {AGREEMENT_TYPE_LABELS[a.agreementType]}
                    {a.notes ? ` · ${a.notes}` : ""}
                  </p>
                </div>
                <p className="shrink-0 text-xs text-ink-muted">
                  sent {(a.createdAt ?? "").slice(0, 10)}
                </p>
              </Card>
            ))}
          </div>
        </section>
      )}

      {/* Unassigned paperwork (PR 3). Documents the Documenso webhook
          saw and could not match to anything the app sent: a SOW sent
          by hand, or any other paperwork. They used to be acknowledged
          and dropped. */}
      <section className="mt-10">
        <h2 className="font-display text-2xl font-semibold">
          Unassigned paperwork ({inbox.length})
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          Documents sent from Documenso that are not tied to anything here
          yet. Attach a SOW to its contract, or set aside anything that is
          not one.
        </p>
        {inbox.length === 0 ? (
          <Card className="mt-4 text-sm text-ink-muted">
            Nothing waiting.{" "}
            {inboxResolved.attached + inboxResolved.dismissed > 0
              ? `${inboxResolved.attached} attached to a contract and ${inboxResolved.dismissed} set aside so far.`
              : "No unmatched document has come in from Documenso yet."}
          </Card>
        ) : (
          <div className="mt-4 space-y-2">
            {inbox.map((d) => (
              <Card key={d.documensoId} className="grid gap-3 sm:grid-cols-[1fr_18rem]">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{d.title ?? "Untitled document"}</p>
                  <p className="mt-0.5 text-xs text-ink-faint">
                    Documenso {d.documensoId} · last heard {d.lastEventAt.slice(0, 10)}
                  </p>
                  <div className="mt-2">
                    <StatusPill
                      tone={
                        d.status === "completed"
                          ? "good"
                          : d.status === "rejected" || d.status === "voided"
                            ? "bad"
                            : "waiting"
                      }
                    >
                      {d.status === "completed"
                        ? "Completed"
                        : d.status === "rejected"
                          ? "Declined"
                          : d.status === "voided"
                            ? "Cancelled"
                            : d.status === "viewed"
                              ? "Opened, not signed"
                              : "Out for signature"}
                    </StatusPill>
                  </div>
                  {d.recipients.length > 0 && (
                    <p className="mt-2 text-xs text-ink-muted">
                      To {d.recipients.map((r) => r.name ?? r.email).join(", ")}
                    </p>
                  )}
                </div>
                <div className="space-y-2">
                  <AttachSowForm
                    documensoId={d.documensoId}
                    contracts={attachable.map((c) => ({ id: c.id, title: c.title }))}
                  />
                  <form action={dismissInboxDocument}>
                    <input type="hidden" name="documensoId" value={d.documensoId} />
                    <button type="submit" className="text-xs text-ink-muted hover:text-ink hover:underline">
                      Not a SOW, set aside
                    </button>
                  </form>
                </div>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section className="mt-10">
        <h2 className="font-display text-2xl font-semibold">
          Send Talent Partner LOI for signature
        </h2>
        <p className="mt-2 text-sm text-ink-muted">
          Dispatches the FM-branded LOI template through Documenso
          (self-hosted at sign.afuturemodern.com). The invitee receives
          an email with the signing link. On completion, the webhook
          handler auto-creates an Agreement row here with provider=
          <code className="mx-1 rounded bg-[var(--surface-inset)] px-1 py-0.5 text-[11px]">
            documenso
          </code>
          and signature status advanced to
          <code className="mx-1 rounded bg-[var(--surface-inset)] px-1 py-0.5 text-[11px]">
            completed
          </code>
          .
        </p>

        <form
          action={sendLoiForSignature}
          className="mt-6 space-y-4 rounded-2xl border border-brand-magenta/20 bg-brand-magenta/[0.03] p-6"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="loi-userId"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Invitee
              </label>
              <select
                id="loi-userId"
                name="userId"
                required
                defaultValue=""
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              >
                <option value="" disabled>
                  Pick a user
                </option>
                {candidates.map((u) => (
                  <option key={u.id} value={u.id}>
                    {publicName(u)} · {u.membershipTier}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="loi-email"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Recipient email (optional override)
              </label>
              <input
                id="loi-email"
                name="recipientEmail"
                type="email"
                placeholder="Defaults to the user's account email"
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <SubmitButton pendingLabel="Sending…"
              className="fm-btn-primary rounded-full px-5 py-2 text-sm font-medium shadow-lg shadow-brand-magenta/20 transition-colors"
            >
              Send LOI for signature
            </SubmitButton>
          </div>
        </form>
      </section>


      {/* Send Mutual NCNDA via Documenso — bilateral variant */}
      <section className="mt-10">
        <h2 className="font-display text-2xl font-semibold">
          Send Mutual NCNDA for signature
        </h2>
        <p className="mt-2 text-sm text-ink-muted">
          Client outreach paperwork. Bilateral for one counterparty,
          multi-party (up to three) when the deal involves multiple
          entities. Signer accounts are not required on Documenso; the
          counterparty just clicks the link in the email. Retroactive
          receipt-style account-required assurance is not enabled for
          NCNDAs — signature is via email link only.
        </p>

        {/* Bilateral variant */}
        <form
          action={sendNcndaForSignature}
          className="mt-6 space-y-4 rounded-2xl border border-brand-magenta/20 bg-brand-magenta/[0.03] p-6"
        >
          <input type="hidden" name="variant" value="bilateral" />
          <div>
            <CardEyebrow>Bilateral · FM + 1 counterparty</CardEyebrow>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            <div>
              <label
                htmlFor="ncnda-1-name"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Counterparty name
              </label>
              <input
                id="ncnda-1-name"
                name="name_1"
                type="text"
                required
                placeholder="Jane Doe"
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="ncnda-1-email"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Email
              </label>
              <input
                id="ncnda-1-email"
                name="email_1"
                type="email"
                required
                placeholder="jane@example.com"
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="ncnda-1-company"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Company (optional)
              </label>
              <input
                id="ncnda-1-company"
                name="company_1"
                type="text"
                placeholder="Acme Ventures"
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <SubmitButton pendingLabel="Sending…"
              className="fm-btn-primary rounded-full px-5 py-2 text-sm font-medium shadow-lg shadow-brand-magenta/20 transition-colors"
            >
              Send bilateral NCNDA
            </SubmitButton>
          </div>
        </form>

        {/* Multi-party variant */}
        <form
          action={sendNcndaForSignature}
          className="mt-4 space-y-4 rounded-2xl border border-brand-blue/20 bg-brand-blue/[0.03] p-6"
        >
          <input type="hidden" name="variant" value="multi" />
          <div>
            <CardEyebrow>Multi-party · FM + up to 3 counterparties</CardEyebrow>
            <p className="mt-1 text-[11px] text-ink-faint">
              Counterparty 1 is required. 2 and 3 are optional; leave
              blank if unused.
            </p>
          </div>
          {[1, 2, 3].map((i) => (
            <div key={i} className="grid gap-4 md:grid-cols-3">
              <div>
                <label
                  htmlFor={`ncnda-m${i}-name`}
                  className="block text-xs uppercase tracking-wider text-ink-muted"
                >
                  {i === 1 ? "Counterparty 1 name" : `Counterparty ${i} name (optional)`}
                </label>
                <input
                  id={`ncnda-m${i}-name`}
                  name={`name_${i}`}
                  type="text"
                  required={i === 1}
                  placeholder={i === 1 ? "Jane Doe" : ""}
                  className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor={`ncnda-m${i}-email`}
                  className="block text-xs uppercase tracking-wider text-ink-muted"
                >
                  Email
                </label>
                <input
                  id={`ncnda-m${i}-email`}
                  name={`email_${i}`}
                  type="email"
                  required={i === 1}
                  placeholder={i === 1 ? "jane@example.com" : ""}
                  className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label
                  htmlFor={`ncnda-m${i}-company`}
                  className="block text-xs uppercase tracking-wider text-ink-muted"
                >
                  Company (optional)
                </label>
                <input
                  id={`ncnda-m${i}-company`}
                  name={`company_${i}`}
                  type="text"
                  className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
                />
              </div>
            </div>
          ))}
          <div className="flex justify-end">
            <SubmitButton pendingLabel="Sending…"
              className="rounded-full bg-brand-blue px-5 py-2 text-sm font-medium text-brand-white shadow-lg shadow-brand-blue/20 transition-colors hover:bg-brand-blue/90"
            >
              Send multi-party NCNDA
            </SubmitButton>
          </div>
        </form>
      </section>

      {/* Author a new agreement */}
      <section className="mt-10">
        <h2 className="font-display text-2xl font-semibold">
          Log a signed agreement
        </h2>
        <p className="mt-2 text-sm text-ink-muted">
          Attach to an existing user + agreement type. Provider-native
          entries (Adobe Sign / DocuSign) should include the envelope
          id in externalRef. Manual entries should point storageUrl
          at the filed artifact under
          <code className="ml-1 rounded bg-[var(--surface-inset)] px-1 py-0.5 text-[11px]">
            Future Modern/deliverables/legal/signed-agreements/
          </code>
          .
        </p>

        <form
          action={createAgreement}
          className="mt-6 space-y-5 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-6"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label
                htmlFor="userId"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                User
              </label>
              <select
                id="userId"
                name="userId"
                required
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              >
                <option value="">Pick a user</option>
                {candidates.map((u) => (
                  <option key={u.id} value={u.id}>
                    {publicName(u)} · {u.membershipTier}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="agreementType"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Type
              </label>
              <select
                id="agreementType"
                name="agreementType"
                required
                defaultValue="talent_data"
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              >
                {(Object.keys(AGREEMENT_TYPE_LABELS) as Array<
                  keyof typeof AGREEMENT_TYPE_LABELS
                >).map((t) => (
                  <option key={t} value={t}>
                    {AGREEMENT_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div>
              <label
                htmlFor="version"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Version
              </label>
              <input
                id="version"
                name="version"
                type="text"
                placeholder="1.0"
                required
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="signedAt"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Signed at
              </label>
              <input
                id="signedAt"
                name="signedAt"
                type="date"
                required
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="provider"
                className="block text-xs uppercase tracking-wider text-ink-muted"
              >
                Provider
              </label>
              <select
                id="provider"
                name="provider"
                required
                defaultValue="adobesign"
                className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
              >
                {(Object.keys(AGREEMENT_PROVIDER_LABELS) as Array<
                  keyof typeof AGREEMENT_PROVIDER_LABELS
                >).map((p) => (
                  <option key={p} value={p}>
                    {AGREEMENT_PROVIDER_LABELS[p]}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="externalRef"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              External ref (optional)
            </label>
            <input
              id="externalRef"
              name="externalRef"
              type="text"
              placeholder="Adobe Sign / DocuSign envelope id"
              className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="storageUrl"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Storage URL (optional)
            </label>
            <input
              id="storageUrl"
              name="storageUrl"
              type="text"
              placeholder="Future Modern/deliverables/legal/signed-agreements/2026-07-30-example.pdf"
              className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="notes"
              className="block text-xs uppercase tracking-wider text-ink-muted"
            >
              Notes (optional)
            </label>
            <textarea
              id="notes"
              name="notes"
              rows={3}
              placeholder="Countersignature dates, cross-reference notes, redline commentary."
              className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
          </div>

          <div className="flex justify-end">
            <SubmitButton pendingLabel="Sending…"
              className="fm-btn-primary rounded-full px-5 py-2 text-sm font-medium shadow-lg shadow-brand-magenta/20 transition-colors"
            >
              Log agreement
            </SubmitButton>
          </div>
        </form>
      </section>

      {/* Existing rows, grouped by user */}
      <section className="mt-16">
        <h2 className="font-display text-2xl font-semibold">On file</h2>
        {grouped.size === 0 ? (
          <Card className="mt-6">
            <p className="text-sm text-ink-muted">
              No agreements on record yet. Log the first one above.
            </p>
          </Card>
        ) : (
          <ul className="mt-6 space-y-4">
            {Array.from(grouped.entries()).map(([userId, userRows]) => {
              const user = userById.get(userId);
              // Outside parties (an NCNDA firm, a client whose executed
              // SOW was filed) have no user row. This returned null for
              // them, so everything they had signed was on file and
              // invisible here (contract flow PR 5).
              const counterparty = user ? null : counterpartyById.get(userId);
              if (!user && !counterparty) return null;
              return (
                <li key={userId}>
                  <Card>
                    <div className="flex items-center gap-3">
                      {user && <Avatar user={user} size="sm" />}
                      <div className="min-w-0">
                        <CardTitle className="text-lg">
                          {user ? publicName(user) : partyName(userRows[0])}
                        </CardTitle>
                        <p className="text-[11px] text-ink-faint">
                          {user ? user.membershipTier : `Outside party · ${counterparty?.email}`}
                          {" · "}
                          {userRows.length} agreement
                          {userRows.length === 1 ? "" : "s"}
                        </p>
                      </div>
                    </div>

                    <ul className="mt-4 divide-y divide-[var(--surface-border)]">
                      {userRows.map((row) => {
                        const warning = warningFor(row);
                        return (
                          <li key={row.id} className="py-3">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div>
                                <p className="font-medium text-sm">
                                  {AGREEMENT_TYPE_LABELS[row.agreementType]}{" "}
                                  <span className="text-ink-faint">
                                    v{row.version}
                                  </span>
                                </p>
                                <p className="text-[11px] text-ink-faint">
                                  {AGREEMENT_PROVIDER_LABELS[row.provider]}
                                  {" · "}
                                  {row.signedAt ? (
                                    <span title={row.signedAt}>
                                      Signed {formatSignedAt(row.signedAt)}
                                    </span>
                                  ) : (
                                    <span className="text-brand-magentaText">
                                      Awaiting signature
                                    </span>
                                  )}
                                </p>
                              </div>
                              {row.agreementType === "sow" && row.projectId ? (
                                // Filed from the contract when its SOW
                                // was executed. It is the record of what
                                // was signed, so it is not removed here.
                                <Link
                                  href={`/admin/contracts/${row.projectId}`}
                                  className="text-xs text-brand-magentaText hover:underline"
                                >
                                  Open the contract
                                </Link>
                              ) : (
                                <form action={removeAgreement}>
                                  <input
                                    type="hidden"
                                    name="id"
                                    value={row.id}
                                  />
                                  <SubmitButton pendingLabel="Sending…"
                                    className="text-xs text-ink-faint hover:text-brand-magentaText"
                                  >
                                    Remove
                                  </SubmitButton>
                                </form>
                              )}
                            </div>

                            {row.externalRef && (
                              <p className="mt-1 text-[11px] text-ink-faint">
                                Ref:{" "}
                                <code className="rounded bg-[var(--surface-inset)] px-1 py-0.5">
                                  {row.externalRef}
                                </code>
                              </p>
                            )}
                            {row.storageUrl && (
                              <p className="mt-1 text-[11px] text-ink-faint break-all">
                                Storage:{" "}
                                <code className="rounded bg-[var(--surface-inset)] px-1 py-0.5">
                                  {row.storageUrl}
                                </code>
                              </p>
                            )}
                            {row.notes && (
                              <p className="mt-1 text-[11px] text-ink-muted">
                                {row.notes}
                              </p>
                            )}
                            {warning && (
                              <p className="mt-2 rounded-md border border-brand-magenta/30 bg-brand-magenta/5 px-2 py-1 text-[11px] text-brand-magentaText">
                                {warning}
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* OG unmatched-holder rail — placeholder for task #258 */}
      <section className="mt-16">
        <h2 className="font-display text-2xl font-semibold">
          Unmatched holders — OG onboarding
        </h2>
        <Card className="mt-4">
          <p className="text-sm text-ink-muted">
            When an on-chain $BUILD holder appears with no matching
            Agreement row, they surface here for outreach. That is
            expected for original contributors who predate the
            paperwork registry — treat as onboarding backlog, not
            compliance failure. Reach out, get them caught up on
            talent-data + membership covenant, and they get filed
            here.
          </p>
          <p className="mt-3 text-[11px] text-ink-faint">
            On-chain cross-reference not wired yet. See{" "}
            <Link
              href="/admin/audit-log"
              className="text-brand-magentaText hover:underline"
            >
              /admin/audit-log
            </Link>{" "}
            for the current agreement-mutation trail.
          </p>
        </Card>
      </section>
    </div>
  );
}
