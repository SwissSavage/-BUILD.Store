/**
 * Says why work controls are missing on a contract whose paperwork is
 * not done (contract flow PR 5). Shown where a control was taken away:
 * time logging, the milestone tracker, the ledger, the project page.
 * The writers refuse on their own; this is so nobody meets a refusal
 * they could not have seen coming.
 *
 * Presentational: takes the state as a prop, never reads the database,
 * so it is safe anywhere (scripts/check-client-boundary.mjs).
 */
import Link from "next/link";
import { StatusPill } from "@/components/StatusPill";
import type { PaperworkState } from "@/lib/sow-gate";

export function PaperworkNotice({
  state,
  audience,
  contractHref,
}: {
  state: PaperworkState | null | undefined;
  audience: "admin" | "builder";
  /** Where an admin records the SOW or the exception. */
  contractHref?: string;
}) {
  if (!state || state.kind === "not_required" || state.kind === "executed") return null;

  if (state.kind === "amending") {
    if (audience !== "admin") return null;
    return (
      <p className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] px-3 py-2 text-xs text-ink">
        <StatusPill tone="info">Amended SOW out</StatusPill>{" "}
        An amended statement of work is out for signature. Work carries on
        under the executed version until it is signed.
      </p>
    );
  }

  if (state.kind === "waived") {
    // Only admins need reminding that this one runs on an exception.
    if (audience !== "admin") return null;
    return (
      <p className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] px-3 py-2 text-xs text-ink">
        <StatusPill tone="info">SOW waived</StatusPill>{" "}
        Work is running before the SOW is signed, on a returning-client
        exception{state.reason ? `: ${state.reason}` : "."}
      </p>
    );
  }

  const where =
    state.kind === "missing"
      ? "No statement of work is attached yet."
      : state.signed
        ? "The client has signed the statement of work. It is waiting on the account owner's countersignature."
        : "The statement of work is out for signature.";
  return (
    <div className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-raised)] px-3 py-2 text-xs text-ink">
      <p>
        <StatusPill tone="waiting">Waiting on the SOW</StatusPill>{" "}
        {audience === "builder"
          ? "Work on this contract starts once its statement of work is signed by the client and countersigned by Future Modern. Until then there is nothing to log or deliver, and nothing done now can be billed."
          : `Work on this contract waits on its statement of work. ${where} Time, milestones and invoices open once it is executed, or once a returning-client exception is recorded.`}
      </p>
      {audience === "admin" && contractHref && (
        <Link href={contractHref} className="mt-1 inline-block text-brand-magentaText hover:underline">
          Go to the statement of work
        </Link>
      )}
    </div>
  );
}
