/**
 * "Push the win to HubSpot again" on a contract whose SOW is executed
 * but whose deal HubSpot has not moved to closed won (PR 354 review).
 * Says what happened, so a second refusal shows rather than vanishing.
 * A client component only so the returned result can be shown.
 */
"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { retryHubspotDealWon, type SowActionResult } from "@/lib/sow-actions";

type FormState = SowActionResult | null;

async function action(_prev: FormState, formData: FormData): Promise<FormState> {
  return retryHubspotDealWon(formData);
}

export function HubspotWinRetryButton({ projectId }: { projectId: string }) {
  const [state, formAction, isPending] = useActionState(action, null);
  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name="projectId" value={projectId} />
      <Button
        type="submit"
        disabled={isPending}
        className="rounded-full border border-[var(--surface-border)] px-3 py-1 text-xs hover:border-brand-magenta hover:text-brand-magentaText disabled:opacity-50"
      >
        {isPending ? "Pushing…" : "Push the win to HubSpot again"}
      </Button>
      {state && (
        <p className="text-xs" style={{ color: state.ok ? "var(--fm-green-text)" : "var(--fm-red-text)" }}>
          {state.message}
        </p>
      )}
    </form>
  );
}
