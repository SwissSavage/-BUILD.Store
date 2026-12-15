"use client";
import { Button } from "@/components/Button";

/**
 * Change an engagement after it has been sent.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-14)
 *
 * The composer could create an engagement and the Builder could accept
 * it, and after that nothing could be changed except by having them
 * decline. The ceiling is deliberately left blank until the Builder
 * says how long the work takes, so the normal next step had no route.
 *
 * This screen is deliberately blunt about consequence, and says it
 * before you touch anything rather than after you save. On an accepted
 * engagement a change to what the Builder is paid, the hours cap or the
 * scope goes to them as an amendment; the work carries on under the
 * agreed terms until they accept it (contract flow PR 4).
 * ─────────────────────────────────────────────────────────────
 */

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import {
  updateEngagement,
  type UpdateEngagementResult,
} from "@/lib/engagement-actions";
import { EngagementReferencesField } from "@/components/EngagementReferencesField";
import { formatFileSize } from "@/lib/engagement-reference-limits";

export interface EditEngagementProps {
  projectId: string;
  title: string;
  scope: string;
  basis: "hourly" | "fixed";
  clientRate: string;
  /** What the Builder is paid in all, per hour when hourly. */
  payout: string;
  ceilingHours: string | null;
  state: "awaiting_talent" | "accepted";
  /** An amendment is already waiting on the Builder; the form shows it. */
  amendmentPending: boolean;
  clientDisplayName: string;
  existingFiles: { name: string; sizeBytes: number }[];
}

export function EditEngagementForm(props: EditEngagementProps) {
  const router = useRouter();
  const [basis, setBasis] = useState(props.basis);
  const [rate, setRate] = useState(props.clientRate);
  const [payout, setPayout] = useState(props.payout);
  const [override, setOverride] = useState(false);
  const [ceiling, setCeiling] = useState(props.ceilingHours ?? "");
  const [scope, setScope] = useState(props.scope);

  const [state, action, pending] = useActionState<
    UpdateEngagementResult | null,
    FormData
  >(async (prev, formData) => {
    const result = await updateEngagement(prev, formData);
    if (result.ok) router.refresh();
    return result;
  }, null);

  // Mirrors what the server treats as a term change, so the warning on
  // screen matches the consequence the save will actually have.
  // The client rate is one of them: the Builder sees it and accepts it
  // (docs/handoff-engagement-transparency.md, 2026-12-15).
  const termsTouched =
    basis !== props.basis ||
    Number(rate) !== Number(props.clientRate) ||
    Number(payout) !== Number(props.payout) ||
    ceiling.trim() !== (props.ceilingHours ?? "") ||
    scope.trim() !== props.scope.trim();

  const willGoBack = props.state === "accepted" && termsTouched;

  const field =
    "mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm placeholder:text-ink-faint focus:border-brand-magenta focus:outline-none disabled:opacity-60";
  const label = "text-[11px] uppercase tracking-wider text-ink-muted";

  return (
    <form action={action} className="space-y-6">
      <input type="hidden" name="projectId" value={props.projectId} />

      {state && !state.ok && (
        <div className="rounded-xl border border-red-500/60 bg-red-500/5 px-4 py-3 text-xs text-ink">
          {state.error}
        </div>
      )}
      {state && state.ok && (
        <div className="rounded-xl border border-[#13A06A]/50 bg-[#13A06A]/5 px-4 py-3 text-xs text-ink">
          {state.message}
        </div>
      )}

      {props.amendmentPending && (
        <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-raised)] px-4 py-3 text-xs text-ink">
          An amendment is waiting on the Builder, and this form shows it.
          Saving a change replaces it; putting the terms back to what was
          agreed withdraws it.
        </div>
      )}
      {willGoBack && (
        <div className="rounded-xl border border-[#D828A0]/50 bg-[#D828A0]/5 px-4 py-3 text-xs text-ink">
          This engagement is already accepted. Changing what the Builder is
          paid, the hours cap or the scope goes to them as an amendment.
          The work carries on under the agreed terms until they accept it,
          and if they decline, nothing changes. A new client rate goes with
          the amendment, so billing never pairs it with the old basis. The
          name and reference material change without that.
        </div>
      )}

      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-5">
        <p className={label}>{props.clientDisplayName}</p>
        <label className="mt-3 block">
          <span className={label}>Engagement name</span>
          <input
            name="title"
            defaultValue={props.title}
            className={field}
            disabled={pending}
          />
        </label>
        <label className="mt-3 block">
          <span className={label}>Scope</span>
          <textarea
            name="engagementScope"
            rows={4}
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className={field}
            disabled={pending}
          />
        </label>
      </section>

      <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-5">
        <p className={label}>Terms</p>
        <div className="mt-3 flex gap-4">
          {(["hourly", "fixed"] as const).map((b) => (
            <label key={b} className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name="engagementBasis"
                value={b}
                checked={basis === b}
                onChange={() => setBasis(b)}
                disabled={pending}
              />
              {b === "hourly" ? "Hourly" : "Fixed price"}
            </label>
          ))}
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className={label}>Client pays</span>
            <input
              name="engagementRate"
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              className={field}
              disabled={pending}
            />
            <span className="mt-1 block text-[10px] text-ink-faint">
              The Builder sees this. Changing it sends them amended terms.
            </span>
          </label>
          <label className="block">
            <span className={label}>
              Builder is paid{basis === "hourly" ? " (per hour)" : ""}
            </span>
            <input
              name="builderPayout"
              inputMode="decimal"
              value={payout}
              onChange={(e) => setPayout(e.target.value)}
              className={field}
              disabled={pending}
            />
            <span className="mt-1 block text-[10px] text-ink-faint">
              Stays as it is unless you change it here.
            </span>
          </label>
          {basis === "hourly" && (
            <label className="block">
              <span className={label}>Not to exceed (hours)</span>
              <input
                name="engagementCeilingHours"
                inputMode="decimal"
                value={ceiling}
                onChange={(e) => setCeiling(e.target.value)}
                placeholder="Blank means no cap"
                className={field}
                disabled={pending}
              />
              {/* The reason this screen exists. An accepted hourly
                  engagement with no cap is the exact gap the ceiling
                  was introduced to close. */}
              {!props.ceilingHours && (
                <span className="mt-1 block text-[10px] text-brand-magentaText">
                  Currently no cap of record. Whatever hours were agreed
                  verbally are not written down anywhere.
                </span>
              )}
            </label>
          )}
        </div>

        {/* The composer's rule: a client rate under the standard is
            allowed, deliberately, with a reason on the record. */}
        <label className="mt-4 flex items-center gap-2 text-xs text-ink-muted">
          <input
            type="checkbox"
            name="rateOverride"
            checked={override}
            onChange={(e) => setOverride(e.target.checked)}
            disabled={pending}
          />
          Charge under the standard rate
        </label>
        {override && (
          <input
            name="rateExceptionReason"
            placeholder="Why, in one line: grandfathered rate, prior arrangement, strategic"
            className={field}
            disabled={pending}
          />
        )}
      </section>

      {/* ── references ─────────────────────────────────────── */}
      {props.existingFiles.length > 0 && (
        <section className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-5">
          <p className={label}>Attached now</p>
          <ul className="mt-2 space-y-1">
            {props.existingFiles.map((f, i) => (
              <li
                key={`${f.name}:${i}`}
                className="flex items-center justify-between rounded-lg bg-[var(--surface-raised)] px-3 py-1.5 text-xs"
              >
                <span className="truncate">{f.name}</span>
                <span className="ml-3 shrink-0 text-ink-faint">
                  {formatFileSize(f.sizeBytes)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[10px] text-ink-faint">
            Attaching files below replaces this list. Leave the file picker
            alone to keep these as they are.
          </p>
        </section>
      )}

      <EngagementReferencesField disabled={pending} />

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={pending}
          className="fm-btn-primary rounded-full px-6 py-2.5 text-sm font-medium disabled:opacity-60"
        >
          {pending
            ? "Saving…"
            : willGoBack
              ? "Save and send the amendment"
              : "Save changes"}
        </Button>
        <span className="text-[11px] text-ink-faint">
          {willGoBack
            ? "The new terms apply once the Builder accepts them."
            : props.state === "accepted"
              ? "Nothing here changes what the Builder agreed to."
              : "The Builder has not responded yet, so this updates what they will see."}
        </span>
      </div>
    </form>
  );
}
