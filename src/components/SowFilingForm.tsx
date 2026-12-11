/**
 * Files an executed SOW that is not in the agreements registry (PR 360
 * review): a retry on the contract page, with a choice of signer when
 * more than one person outside the cooperative signed, and the
 * registry's sweep. Client components only so the answer can be shown.
 */
"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import {
  fileAllUnfiledSows,
  fileSowAgreement,
  type SowActionResult,
} from "@/lib/sow-actions";

type FormState = SowActionResult | null;

const BUTTON =
  "rounded-full border border-[var(--surface-border)] px-3 py-1 text-xs hover:border-brand-magenta hover:text-brand-magentaText disabled:opacity-50";

function Answer({ state }: { state: FormState }) {
  if (!state) return null;
  return (
    <p className="text-xs" style={{ color: state.ok ? "var(--fm-green-text)" : "var(--fm-red-text)" }}>
      {state.message}
    </p>
  );
}

async function fileOne(_prev: FormState, formData: FormData): Promise<FormState> {
  return fileSowAgreement(formData);
}

export function SowFilingForm({
  projectId,
  versionId,
  candidates,
}: {
  projectId: string;
  versionId: string;
  /** Set when an admin has to say who signed for the client. */
  candidates?: Array<{ email: string; name: string | null }>;
}) {
  const [state, formAction, isPending] = useActionState(fileOne, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="versionId" value={versionId} />
      {candidates && candidates.length > 0 && (
        <label className="flex items-center gap-2">
          <span className="text-ink-muted">Signed for the client</span>
          <select
            name="signerEmail"
            required
            defaultValue=""
            className="rounded-md border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1 text-xs"
          >
            <option value="" disabled>
              Pick a signer
            </option>
            {candidates.map((c) => (
              <option key={c.email} value={c.email}>
                {c.name && c.name !== c.email ? `${c.name} (${c.email})` : c.email}
              </option>
            ))}
          </select>
        </label>
      )}
      <Button type="submit" disabled={isPending} className={BUTTON}>
        {isPending ? "Filing…" : "File it now"}
      </Button>
      <Answer state={state} />
    </form>
  );
}

async function fileAll(_prev: FormState, formData: FormData): Promise<FormState> {
  return fileAllUnfiledSows(formData);
}

export function SowSweepForm({ count }: { count: number }) {
  const [state, formAction, isPending] = useActionState(fileAll, null);
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <Button type="submit" disabled={isPending} className={BUTTON}>
        {isPending ? "Filing…" : `File ${count === 1 ? "it" : `all ${count}`}`}
      </Button>
      <Answer state={state} />
    </form>
  );
}
