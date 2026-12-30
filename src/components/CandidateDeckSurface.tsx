"use client";

/**
 * The part of a candidate deck a client can act on.
 *
 * The jobs-side twin of QuoteInteractiveSurface: reveal, read, choose,
 * send. Two differences, both because hiring is not buying a crew:
 *
 *   - A client can pick more than one. "Who do you want to meet" has
 *     two answers more often than it has one.
 *   - Nothing locks. Sending again replaces the last answer, so nobody
 *     has to email to change their mind.
 *
 * Token possession is the credential, same as a quote.
 */
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Check } from "lucide-react";
import { Button } from "@/components/Button";
import { CardEyebrow } from "@/components/Card";
import {
  QuoteFlipReveal,
  type QuoteFlipReveaCrewMember,
} from "@/components/QuoteFlipReveal";
import { respondToCandidateDeck } from "@/lib/candidate-presentation-actions";
import { publicName, type CandidateDeckResponse } from "@/lib/types";

const field =
  "mt-1 w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm text-ink placeholder:text-ink-faint focus:border-brand-magenta focus:outline-none disabled:opacity-60";

export interface DeckPerson {
  applicationId: string;
  card: QuoteFlipReveaCrewMember;
}

export function CandidateDeckSurface({
  clientToken,
  people,
  response,
  previewOnly,
}: {
  clientToken: string;
  people: DeckPerson[];
  response: CandidateDeckResponse | null;
  /** An admin looking at the deck must not answer for the client. */
  previewOnly: boolean;
}) {
  const router = useRouter();
  const onDeck = new Set(people.map((p) => p.applicationId));
  const [picks, setPicks] = useState<string[]>(
    (response?.picks ?? []).filter((id) => onDeck.has(id)),
  );
  const [name, setName] = useState(response?.name ?? "");
  const [note, setNote] = useState(response?.note ?? "");
  const [sent, setSent] = useState(response !== null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const answerRef = useRef<HTMLElement>(null);

  const chosen = people.filter((p) => picks.includes(p.applicationId));
  const names = chosen.map((p) => publicName(p.card.user));
  const list =
    names.length < 3
      ? names.join(" and ")
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

  function toggle(id: string) {
    setError(null);
    setSent(false);
    setPicks((current) =>
      current.includes(id) ? current.filter((p) => p !== id) : [...current, id],
    );
  }

  function send() {
    if (pending || previewOnly) return;
    if (picks.length === 0) return setError("Pick at least one person first.");
    if (name.trim().length < 2) return setError("Add your name so we know who is asking.");
    setError(null);
    const formData = new FormData();
    formData.set("token", clientToken);
    formData.set("name", name.trim());
    formData.set("note", note.trim());
    picks.forEach((id) => formData.append("picks", id));
    startTransition(async () => {
      try {
        const result = await respondToCandidateDeck(formData);
        if (!result.ok) return setError(result.reason);
        setSent(true);
        router.refresh();
      } catch {
        setError("That did not go through. Try again in a moment.");
      }
    });
  }

  function pickButton(person: DeckPerson, className = "") {
    const picked = picks.includes(person.applicationId);
    const who = person.card.user.firstName || publicName(person.card.user);
    return (
      <Button
        type="button"
        variant={picked ? "secondary" : "primary"}
        size="large"
        aria-pressed={picked}
        onClick={() => toggle(person.applicationId)}
        disabled={pending}
        className={`rounded-full ${className}`}
      >
        {picked && <Check aria-hidden size={16} strokeWidth={2} />}
        {picked ? `${who} is on your list` : `I want to meet ${who}`}
      </Button>
    );
  }

  return (
    <>
      <div className="mt-16">
        <QuoteFlipReveal
          crew={people.map((p) => p.card)}
          emptyPrompt="Select a card to read why they fit and where they have worked."
          renderAction={(member) => {
            const person = people.find((p) => p.card.user.id === member.user.id);
            if (!person) return null;
            return (
              <div className="flex flex-wrap items-center gap-4">
                {pickButton(person)}
                {picks.length > 0 && !sent && (
                  <button
                    type="button"
                    onClick={() => answerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })}
                    className="text-sm text-brand-magentaText underline underline-offset-4"
                  >
                    Send your answer
                  </button>
                )}
              </div>
            );
          }}
        />
      </div>

      <section className="mt-20">
        <CardEyebrow>Side by side</CardEyebrow>
        <h2 className="mt-2 font-display text-3xl font-semibold">
          Who do you want to meet?
        </h2>
        <p className="mt-2 text-sm text-ink-muted">Pick as many as you like.</p>
        <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {people.map((person) => {
            const { quoteLine, user } = person.card;
            const picked = picks.includes(person.applicationId);
            return (
              <div
                key={person.applicationId}
                className={
                  "flex flex-col rounded-2xl border bg-[var(--surface-elevated)] px-5 py-4 transition-colors " +
                  (picked ? "border-brand-magenta" : "border-[var(--surface-border)]")
                }
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium text-ink">{publicName(user)}</p>
                  <p className="font-display text-xl font-semibold tabular-nums text-ink">
                    {quoteLine.pricingHeadline}
                  </p>
                </div>
                {quoteLine.pricingUnit && (
                  <p className="mt-1 text-xs text-ink-muted">{quoteLine.pricingUnit}</p>
                )}
                {quoteLine.timeline && (
                  <p className="mt-3 text-sm text-ink-muted">{quoteLine.timeline}</p>
                )}
                <div className="mt-auto pt-5">{pickButton(person, "w-full")}</div>
              </div>
            );
          })}
        </div>
      </section>

      <section
        ref={answerRef}
        aria-live="polite"
        className={
          "mt-16 rounded-2xl border px-6 py-8 " +
          (sent
            ? "border-brand-green/40 bg-brand-green/5"
            : "border-[var(--surface-border)] bg-[var(--surface-elevated)]")
        }
      >
        {sent ? (
          <>
            <CardEyebrow>We have your answer</CardEyebrow>
            <h2 className="mt-2 font-display text-3xl font-semibold">
              {list ? `You want to meet ${list}.` : "The shortlist has changed since you answered."}
            </h2>
            <p className="mt-4 max-w-xl text-ink-muted">
              {list
                ? "Future Modern will set up the conversation and come back to you with times. Changed your mind? Send a new answer and it replaces this one."
                : "Pick again above and we will take it from there."}
            </p>
            <Button type="button" variant="secondary" size="large" className="mt-6 rounded-full" onClick={() => setSent(false)}>
              Change my answer
            </Button>
          </>
        ) : (
          <>
            <CardEyebrow>Your answer</CardEyebrow>
            <h2 className="mt-2 font-display text-3xl font-semibold">
              {list ? `Meet ${list}` : "Pick someone above to start"}
            </h2>
            <div className="mt-6 grid max-w-3xl gap-4 md:grid-cols-2">
              <label className="block text-[11px] uppercase tracking-wider text-ink-muted">
                Your name
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={120}
                  autoComplete="name"
                  disabled={pending}
                  className={field}
                />
              </label>
              <label className="block text-[11px] uppercase tracking-wider text-ink-muted md:col-span-2">
                Anything we should know (optional)
                <textarea
                  value={note}
                  onChange={(event) => setNote(event.target.value)}
                  rows={3}
                  maxLength={2000}
                  placeholder="Times that suit you, or what you want to ask them."
                  disabled={pending}
                  className={field}
                />
              </label>
            </div>
            <Button
              type="button"
              variant="primary"
              size="large"
              onClick={send}
              disabled={pending || previewOnly || picks.length === 0}
              className="mt-6 rounded-full px-6"
            >
              {pending ? "Sending…" : "Send to Future Modern"}
            </Button>
            {previewOnly && (
              <p className="mt-3 text-sm text-ink-muted">
                You are signed in as an admin, so sending is off. Only the
                client can answer. Open the link in a private window to
                try it.
              </p>
            )}
            {error && (
              <p role="alert" className="mt-3 text-sm" style={{ color: "var(--fm-red-text)" }}>
                {error}
              </p>
            )}
          </>
        )}
      </section>
    </>
  );
}
