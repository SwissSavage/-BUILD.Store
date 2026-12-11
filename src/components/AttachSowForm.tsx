/**
 * Attach a SOW that went out from Documenso to its contract (PR 3).
 *
 * Two places use it. On the contract page the contract is fixed and the
 * admin picks a document from the inbox or pastes its link. In the
 * inbox on /admin/agreements the document is fixed and the admin picks
 * the contract.
 *
 * A client component only because the action returns its outcome
 * (Next.js strips thrown server-action messages in production) and
 * reading a returned result needs useActionState. Every value arrives
 * as a prop, so this never reaches the database.
 */
"use client";

import { useActionState } from "react";
import { Button } from "@/components/Button";
import { attachSowDocument, type SowActionResult } from "@/lib/sow-actions";

type FormState = SowActionResult | null;

async function action(_prev: FormState, formData: FormData): Promise<FormState> {
  return attachSowDocument(formData);
}

const field =
  "rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-2 py-1.5 text-xs";

export function AttachSowForm(
  props:
    | {
        /** Contract page: the contract is fixed. */
        projectId: string;
        inbox: Array<{ documensoId: string; title: string | null }>;
        replacing: boolean;
      }
    | {
        /** Inbox row: the document is fixed. */
        documensoId: string;
        contracts: Array<{ id: string; title: string }>;
      },
) {
  const [state, formAction, isPending] = useActionState(action, null);
  const onContract = "projectId" in props;

  return (
    <form action={formAction} className="space-y-2">
      {onContract ? (
        <>
          <input type="hidden" name="projectId" value={props.projectId} />
          {props.inbox.length > 0 && (
            <label className="block text-xs text-ink-muted">
              From the inbox
              <select name="documensoId" defaultValue="" className={`mt-1 block w-full ${field}`}>
                <option value="">Not from the inbox</option>
                {props.inbox.map((d) => (
                  <option key={d.documensoId} value={d.documensoId}>
                    {d.title ?? "Untitled"} (Documenso {d.documensoId})
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="block text-xs text-ink-muted">
            {props.inbox.length > 0 ? "Or paste its Documenso link" : "Its Documenso link or number"}
            <input
              name="documensoRef"
              placeholder="https://…/documents/123"
              className={`mt-1 block w-full ${field}`}
            />
          </label>
        </>
      ) : (
        <>
          <input type="hidden" name="documensoId" value={props.documensoId} />
          <select name="projectId" defaultValue="" required className={`w-full ${field}`}>
            <option value="" disabled>
              Attach to contract…
            </option>
            {props.contracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </>
      )}
      <input
        name="changeNote"
        maxLength={500}
        placeholder={
          onContract && props.replacing
            ? "What changed from the current SOW"
            : "Note (optional)"
        }
        className={`block w-full ${field}`}
      />
      <Button
        type="submit"
        disabled={isPending}
        className="rounded-full border border-[var(--surface-border)] px-4 py-1.5 text-xs hover:border-brand-magenta hover:text-brand-magentaText disabled:opacity-50"
      >
        {isPending
          ? "Checking with Documenso…"
          : onContract && props.replacing
            ? "Attach a newer SOW"
            : "Attach SOW"}
      </Button>
      {state && (
        <p className="text-xs" style={{ color: state.ok ? "var(--fm-green-text)" : "var(--fm-red-text)" }}>
          {state.message}
        </p>
      )}
    </form>
  );
}
