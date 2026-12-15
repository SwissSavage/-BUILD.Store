"use client";
import { Button } from "@/components/Button";

/**
 * The Builder's one screen.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-08)
 *
 * This is the whole of the Builder's side of the direct motion, and it
 * exists because the alternative was FM committing their hours, at a
 * rate they had not confirmed, to a ceiling they had never seen.
 *
 * It asks for nothing. No form to fill in, no rate to negotiate in a
 * text field, no counter-offer flow. Read the terms, Accept, or Decline
 * and say what is wrong. A counter-offer is a conversation, and the
 * admin who typed the terms is one message away.
 *
 * WHY DECLINE ASKS FOR A REASON AND ACCEPT DOES NOT
 *
 * An acceptance needs no explanation. A decline is the only signal
 * that the terms were wrong, and without it the admin knows the deal
 * stalled and nothing about why. Usually it is the ceiling, which on
 * this first real engagement nobody could have known in advance.
 * ─────────────────────────────────────────────────────────────
 */

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import {
  decideEngagementTerms,
  type EngagementDecisionResult,
} from "@/lib/engagement-actions";
import { formatFileSize } from "@/lib/engagement-reference-limits";

export interface EngagementReviewProps {
  projectId: string;
  title: string;
  clientDisplayName: string;
  scope: string;
  basis: "hourly" | "fixed";
  /**
   * Guaranteed on acceptable delivery. Their own asking rate. Never
   * the client rate.
   */
  payout: string;
  /**
   * Earnable on top, when there is a negotiated lift above their ask.
   * Null on a fixed price, which has no derived margin.
   *
   * Shown because the alternative is showing one number and letting
   * them infer the rest. Before this the whole payout was presented as
   * guaranteed, which made a later reconciliation read as a cut rather
   * than as the part they earned.
   */
  bonus?: string | null;
  /**
   * What the client pays: per hour when hourly, the total when fixed.
   * A term the Builder sees and accepts since 2026-12-15
   * (docs/handoff-engagement-transparency.md). Null where none was
   * recorded.
   */
  clientRate?: string | null;
  ceilingHours: string | null;
  links: { label: string; url: string }[];
  files: { name: string; sizeBytes: number }[];
  sentAt: string | null;
  /**
   * The engagement_terms version on screen. Posted with the decision,
   * which is refused if the terms changed while the page was open.
   */
  termsVersion: number;
  /**
   * Set when these are amended terms on an engagement the Builder
   * already accepted: what changed, in their words.
   */
  amendment?: { changes: string[] } | null;
}

export function EngagementReviewCard(props: EngagementReviewProps) {
  const router = useRouter();
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");

  const [state, action, pending] = useActionState<
    EngagementDecisionResult | null,
    FormData
  >(async (prev, formData) => {
    const result = await decideEngagementTerms(prev, formData);
    if (result.ok) router.refresh();
    return result;
  }, null);

  const label = "text-[11px] uppercase tracking-wider text-ink-muted";

  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="projectId" value={props.projectId} />
      <input type="hidden" name="termsVersion" value={props.termsVersion} />

      {state && !state.ok && (
        <div className="rounded-xl border border-red-500/60 bg-red-500/5 px-4 py-3 text-xs text-ink">
          {state.error}
        </div>
      )}

      {props.amendment && (
        <div className="rounded-xl border border-[#D828A0]/50 bg-[#D828A0]/5 px-4 py-3 text-sm text-ink">
          <strong>Amended terms.</strong> Changed: {props.amendment.changes.join(", ")}.
          You keep working on the terms you already accepted until you
          accept these. Declining keeps those as they are.
        </div>
      )}

      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-6">
        <p className={label}>{props.clientDisplayName}</p>
        <h1 className="mt-1 text-2xl font-semibold">{props.title}</h1>
        <p className="mt-3 whitespace-pre-line text-sm text-ink-muted">
          {props.scope}
        </p>
      </div>

      {/* ── terms ──────────────────────────────────────────── */}
      <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-6">
        <p className={label}>Your terms</p>
        <div className="mt-3 flex flex-wrap gap-x-10 gap-y-4">
          <div>
            <p className="text-2xl font-semibold">
              ${props.payout}
              {props.basis === "hourly" && (
                <span className="text-sm font-normal text-ink-muted">/hr</span>
              )}
            </p>
            <p className="mt-0.5 text-[11px] text-ink-faint">
              {Number(props.bonus ?? 0) > 0
                ? "Guaranteed on acceptable delivery"
                : props.basis === "hourly"
                  ? "Paid to you, hourly"
                  : "Paid to you, fixed"}
            </p>
          </div>
          {Number(props.bonus ?? 0) > 0 && (
            <div>
              <p className="text-2xl font-semibold">
                +${props.bonus}
                {props.basis === "hourly" && (
                  <span className="text-sm font-normal text-ink-muted">
                    /hr
                  </span>
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-faint">
                Earned on the work, up to $
                {(
                  Number(props.payout) + Number(props.bonus ?? 0)
                ).toLocaleString()}
                {props.basis === "hourly" ? "/hr" : ""} in total
              </p>
            </div>
          )}
          {props.clientRate != null && Number(props.clientRate) > 0 && (
            <div>
              <p className="text-2xl font-semibold">
                ${Number(props.clientRate).toLocaleString()}
                {props.basis === "hourly" && (
                  <span className="text-sm font-normal text-ink-muted">/hr</span>
                )}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-faint">What the client pays</p>
            </div>
          )}
          {props.basis === "hourly" && (
            <div>
              <p className="text-2xl font-semibold">
                {props.ceilingHours ?? "Open"}
              </p>
              <p className="mt-0.5 text-[11px] text-ink-faint">
                {props.ceilingHours
                  ? "Hours not to exceed. Bill what you use."
                  : "No cap set. Decline and name one if you want it fixed."}
              </p>
            </div>
          )}
        </div>
        {props.basis === "hourly" && props.ceilingHours && (
          <p className="mt-4 text-[11px] text-ink-faint">
            A cap, not an estimate. Come in under it and you bill what you
            used. Tell us before you approach it.
          </p>
        )}
      </div>

      {/* ── references ─────────────────────────────────────── */}
      {(props.links.length > 0 || props.files.length > 0) && (
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-6">
          <p className={label}>What you are working from</p>
          <ul className="mt-3 space-y-1.5">
            {props.links.map((l) => (
              <li key={l.url}>
                <a
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer nofollow"
                  className="text-sm text-brand-magentaText hover:underline"
                >
                  {l.label}
                </a>
                <span className="ml-2 text-[10px] text-ink-faint">
                  live document
                </span>
              </li>
            ))}
            {props.files.map((f, i) => (
              <li key={`${f.name}:${i}`}>
                <a
                  href={`/api/engagements/${props.projectId}/attachments/${i}`}
                  className="text-sm text-brand-magentaText hover:underline"
                >
                  {f.name}
                </a>
                <span className="ml-2 text-[10px] text-ink-faint">
                  {formatFileSize(f.sizeBytes)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── decision ───────────────────────────────────────── */}
      {!declining ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            name="decision"
            value="accept"
            disabled={pending}
            className="fm-btn-primary rounded-full px-6 py-2.5 text-sm font-medium disabled:opacity-60"
          >
            {pending
              ? "Accepting…"
              : props.amendment
                ? "Accept the amended terms"
                : "Accept these terms"}
          </Button>
          <Button
            type="button"
            onClick={() => setDeclining(true)}
            disabled={pending}
            className="rounded-full border border-[var(--surface-border)] px-6 py-2.5 text-sm text-ink-muted hover:text-ink disabled:opacity-60"
          >
            Something is wrong
          </Button>
          <span className="text-[11px] text-ink-faint">
            {props.amendment
              ? "Accepting puts these terms in force."
              : "Accepting confirms you will do this work. It starts once the client signs the statement of work."}
          </span>
        </div>
      ) : (
        <div className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface)] p-6">
          <p className={label}>What needs to change</p>
          <textarea
            name="declineReason"
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="The rate, the hours, the timing, the scope. A sentence is enough."
            className="mt-2 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm placeholder:text-ink-faint focus:border-brand-magenta focus:outline-none"
            disabled={pending}
          />
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              type="submit"
              name="decision"
              value="decline"
              disabled={pending || reason.trim().length < 3}
              className="rounded-full border border-red-500/60 px-6 py-2.5 text-sm text-ink disabled:opacity-50"
            >
              {pending
                ? "Sending…"
                : props.amendment
                  ? "Keep my current terms"
                  : "Send this back"}
            </Button>
            <Button
              type="button"
              onClick={() => setDeclining(false)}
              disabled={pending}
              className="text-[11px] text-ink-faint hover:text-ink"
            >
              Never mind
            </Button>
            <span className="text-[11px] text-ink-faint">
              Goes to whoever composed it. Nothing is said to the client.
            </span>
          </div>
        </div>
      )}
    </form>
  );
}
