/**
 * "Check with Documenso again" on a SOW version (PR 352 review). Reads
 * the document and brings the version up to it, and says what it found,
 * including when Documenso could not be read. A client component only
 * so the returned result can be shown; every value is a prop.
 */
"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { refreshSowFromDocumenso, type SowActionResult } from "@/lib/sow-actions";

type FormState = SowActionResult | null;

async function action(_prev: FormState, formData: FormData): Promise<FormState> {
  return refreshSowFromDocumenso(formData);
}

export function SowRefreshButton({ versionId }: { versionId: string }) {
  const [state, formAction, isPending] = useActionState(action, null);
  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name="versionId" value={versionId} />
      <Button
        type="submit"
        disabled={isPending}
        className="rounded-full border border-[var(--surface-border)] px-3 py-1 text-xs hover:border-brand-magenta hover:text-brand-magentaText disabled:opacity-50"
      >
        {isPending ? "Checking…" : "Check with Documenso again"}
      </Button>
      {state && (
        <p className="text-xs" style={{ color: state.ok ? "var(--fm-green-text)" : "var(--fm-red-text)" }}>
          {state.message}
        </p>
      )}
    </form>
  );
}
