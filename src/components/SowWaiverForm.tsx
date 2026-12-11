/**
 * Records the returning-client exception on a contract (contract flow
 * PR 5): work may start before the SOW is signed, with a reason. A
 * client component only so the action's answer can be shown.
 */
"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { grantSowWaiver, type SowActionResult } from "@/lib/sow-actions";

type FormState = SowActionResult | null;

async function action(_prev: FormState, formData: FormData): Promise<FormState> {
  return grantSowWaiver(formData);
}

export function SowWaiverForm({
  projectId,
  suggestedReason,
}: {
  projectId: string;
  suggestedReason?: string;
}) {
  const [state, formAction, isPending] = useActionState(action, null);
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="projectId" value={projectId} />
      <label className="block">
        <span className="text-ink-muted">Why this client may start before the SOW is signed</span>
        <textarea
          name="reason"
          required
          minLength={10}
          rows={2}
          defaultValue={suggestedReason}
          className="mt-1 w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
        />
      </label>
      <Button
        type="submit"
        disabled={isPending}
        className="rounded-full border border-[var(--surface-border)] px-3 py-1 text-xs hover:border-brand-magenta hover:text-brand-magentaText disabled:opacity-50"
      >
        {isPending ? "Recording…" : "Let work start before the SOW"}
      </Button>
      {state && (
        <p className="text-xs" style={{ color: state.ok ? "var(--fm-green-text)" : "var(--fm-red-text)" }}>
          {state.message}
        </p>
      )}
    </form>
  );
}
