"use client";

/**
 * Who these terms are for: shown to an admin only when the terms
 * waiting on the engagement name nobody (attributeEngagementTerms).
 *
 * Those terms are locked until somebody says, on the record, which
 * Builder they were offered to. The roster used to answer that by
 * itself, and could hand an offer to whoever replaced the person it
 * was made to, so it no longer does.
 */
import { useActionState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/Button";
import {
  attributeEngagementTerms,
  type AttributeEngagementTermsResult,
} from "@/lib/engagement-actions";

export interface AttributeTermsFormProps {
  projectId: string;
  termsId: string;
  termsVersion: number;
  /** Everyone on the engagement now. Only they could decide the terms. */
  roster: { id: string; name: string }[];
}

export function AttributeTermsForm(props: AttributeTermsFormProps) {
  const router = useRouter();
  const [state, action, pending] = useActionState<
    AttributeEngagementTermsResult | null,
    FormData
  >(async (prev, formData) => {
    const result = await attributeEngagementTerms(prev, formData);
    if (result.ok) router.refresh();
    return result;
  }, null);

  const field =
    "mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm placeholder:text-ink-faint focus:border-brand-magenta focus:outline-none disabled:opacity-60";
  const label = "text-[11px] uppercase tracking-wider text-ink-muted";

  return (
    <form
      action={action}
      className="space-y-4 rounded-xl border border-amber-500/60 bg-amber-500/5 px-4 py-4 text-sm"
    >
      <input type="hidden" name="projectId" value={props.projectId} />
      <input type="hidden" name="termsId" value={props.termsId} />
      <div>
        <h2 className="font-display text-lg font-semibold">Who these terms are for</h2>
        <p className="mt-1 text-xs text-ink">
          Version {props.termsVersion} of these terms does not name the Builder it was
          offered to, and nothing on record says. Until you do, nobody can accept or
          decline it, and the terms cannot be edited. Being on the engagement now is not
          the same as being the person it was offered to: if that person has left,
          compose new terms for whoever is doing the work instead.
        </p>
      </div>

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

      <label className="block">
        <span className={label}>Offered to</span>
        <select name="talentUserId" required disabled={pending} className={field} defaultValue="">
          <option value="" disabled>
            Pick the Builder
          </option>
          {props.roster.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className={label}>How you know</span>
        <input
          name="reason"
          required
          minLength={10}
          disabled={pending}
          className={field}
          placeholder="Who you checked with, or where it is written down"
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          disabled={pending}
          className="fm-btn-primary rounded-full px-6 py-2.5 text-sm font-medium disabled:opacity-60"
        >
          {pending ? "Recording…" : "Record who they are for"}
        </Button>
        <span className="text-[11px] text-ink-faint">
          Goes on the audit log with your reason. The Builder is told the terms are waiting.
        </span>
      </div>
    </form>
  );
}
