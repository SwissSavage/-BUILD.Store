"use client";

/**
 * One card on a candidate deck, editable.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-30)
 *
 * A card could be added or taken off but not changed, and the only
 * thing behind it was the applicant's own PDF, phone number included.
 * Jamar wanted to "go in and pull out contact info from their resumes
 * and depersonalize them, or simply convert the info from their resume
 * into what the client sees when they click on their card."
 *
 * So the resume is read into the Background box with the contact
 * details already out. Nothing reaches the client until an admin has
 * looked at it here and pressed save.
 * ─────────────────────────────────────────────────────────────
 */
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/Button";
import {
  readResumeForCard,
  updateCandidateOnPresentation,
} from "@/lib/candidate-presentation-actions";
import type { PresentedCandidate } from "@/lib/types";

const input =
  "mt-1 w-full rounded-md border border-[var(--surface-border)] bg-[var(--surface-inset)] px-3 py-2 text-sm text-ink focus:border-brand-magenta focus:outline-none";
const label = "block text-[11px] uppercase tracking-wider text-ink-muted";

export function CandidateCardEditor({
  presentationId,
  candidate,
  name,
  hasResume,
}: {
  presentationId: string;
  candidate: PresentedCandidate;
  name: string;
  hasResume: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [background, setBackground] = useState(candidate.background ?? "");
  const [note, setNote] = useState<{ bad: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();

  function pull() {
    if (
      background.trim() &&
      !window.confirm("Replace what is in the Background box with a fresh read of the resume?")
    ) {
      return;
    }
    setNote(null);
    startTransition(async () => {
      try {
        const result = await readResumeForCard(presentationId, candidate.applicationId);
        if (!result.ok) {
          setNote({ bad: true, text: result.reason });
          return;
        }
        setBackground(result.text);
        setNote({
          bad: false,
          text: `${
            result.removed.length > 0
              ? `Taken out: ${result.removed.join(", ")}.`
              : "No contact details found to take out."
          } Read it through before you save. The client sees nothing until then.`,
        });
      } catch {
        setNote({ bad: true, text: "The resume could not be read. Try again." });
      }
    });
  }

  function save(formData: FormData) {
    setNote(null);
    startTransition(async () => {
      try {
        const result = await updateCandidateOnPresentation(formData);
        if (!result.ok) {
          setNote({ bad: true, text: result.reason });
          return;
        }
        setNote({
          bad: false,
          text:
            result.removed.length > 0
              ? `Saved. Also taken out on the way in: ${result.removed.join(", ")}.`
              : "Saved. The client's link shows it now.",
        });
        router.refresh();
      } catch {
        setNote({ bad: true, text: "That did not save. Try again." });
      }
    });
  }

  const original = hasResume && (
    <a
      href={`/api/admin/job-applications/${encodeURIComponent(candidate.applicationId)}/resume`}
      className="text-xs text-ink-muted underline hover:text-brand-magentaText"
    >
      Original resume
    </a>
  );

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="secondary" size="compact" onClick={() => setOpen(true)}>
          Edit card
        </Button>
        {original}
      </div>
    );
  }

  return (
    <form
      // onSubmit rather than action: React resets an action form when it
      // settles, which would empty these boxes after a failed save.
      onSubmit={(event) => {
        event.preventDefault();
        save(new FormData(event.currentTarget));
      }}
      className="w-full space-y-4 border-t border-[var(--surface-border)] pt-4"
    >
      <input type="hidden" name="presentationId" value={presentationId} />
      <input type="hidden" name="applicationId" value={candidate.applicationId} />

      <div className="grid gap-3 sm:grid-cols-3">
        <label className={label}>
          Client-facing rate
          <input name="rateHeadline" required defaultValue={candidate.rateHeadline} className={input} />
        </label>
        <label className={label}>
          What the rate is
          <input name="rateUnit" defaultValue={candidate.rateUnit} placeholder="base, plus commission" className={input} />
        </label>
        <label className={label}>
          Availability
          <input name="availability" defaultValue={candidate.availability} placeholder="two weeks' notice" className={input} />
        </label>
      </div>

      <label className={label}>
        Why {name} fits
        <textarea name="rationale" rows={3} defaultValue={candidate.rationale ?? ""} className={input} />
      </label>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Strengths
          <textarea name="strengths" rows={3} defaultValue={candidate.strengths ?? ""} className={input} />
        </label>
        <label className={label}>
          Trade-offs
          <textarea name="weaknesses" rows={3} defaultValue={candidate.weaknesses ?? ""} className={input} />
        </label>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={`background-${candidate.applicationId}`} className={label}>
            Background
          </label>
          {hasResume && (
            <div className="flex flex-wrap items-center gap-3">
              {original}
              <Button type="button" variant="secondary" size="compact" onClick={pull} disabled={pending}>
                Pull from resume
              </Button>
            </div>
          )}
        </div>
        <textarea
          id={`background-${candidate.applicationId}`}
          name="background"
          rows={16}
          value={background}
          onChange={(event) => setBackground(event.target.value)}
          className={`${input} font-mono text-xs leading-relaxed`}
        />
        <p className="mt-1 text-[11px] text-ink-faint">
          Start a line with ## for a heading or - for a bullet. Phone
          numbers, emails, links, street addresses and the full name
          come out again when you save. Past employers can stay.
        </p>
      </div>

      {note && (
        <p
          role={note.bad ? "alert" : "status"}
          className="text-sm"
          style={{ color: note.bad ? "var(--fm-red-text)" : "var(--fm-green-text)" }}
        >
          {note.bad ? "Not done: " : ""}
          {note.text}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" variant="primary" size="compact" disabled={pending}>
          {pending ? "Working…" : "Save card"}
        </Button>
        <Button type="button" variant="ghost" size="compact" onClick={() => setOpen(false)} disabled={pending}>
          Close
        </Button>
      </div>
    </form>
  );
}
