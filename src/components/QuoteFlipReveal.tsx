"use client";
import { Button } from "@/components/Button";

/**
 * Client quote reveal: cards flip in their original grid, then remain there
 * while the client selects one by clicking its revealed face. Keeping this
 * surface mounted avoids the old deal-in replacement and its layout shift.
 */

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { publicName } from "@/lib/types";
import { quoteCardName } from "@/lib/quote-card-name";
import { CardBack } from "@/components/CardBack";
import { TradingCard3D } from "@/components/TradingCard3D";
import type { TalentHandDecision } from "@/components/TalentHand";
import type { TradingCardTier } from "@/components/TradingCard";
import type { User } from "@/lib/types";

export interface QuoteFlipReveaCrewMember {
  user: Pick<
    User,
    | "id"
    | "firstName"
    | "lastName"
    | "handle"
    | "profileImageUrl"
    | "avatarPortraitUrl"
    | "discipline"
    | "membershipTier"
    // publicName needs both to honour an artist's alias. Without them
    // it silently falls back to the first-name convention, which is
    // right for everyone else and wrong for an artist.
    | "displayName"
    | "profileMode"
  >;
  tier: TradingCardTier;
  relevance: string;
  /** The trade-off, stated. Carries most of the weight of the sheet. */
  strengths?: string;
  weaknesses?: string;
  /** Named links with a line on what the person did, not bare URLs. */
  workSamples?: { label: string; url?: string; context: string }[];
  /**
   * Work history, already rendered. A node rather than text because
   * Brief carries the rich-text editor with it, and a client component
   * importing it would ship that editor to every quote.
   */
  background?: ReactNode;
  quoteLine: {
    pricingHeadline: string;
    pricingUnit: string;
    timeline: string;
  };
}

interface QuoteFlipRevealProps {
  crew: QuoteFlipReveaCrewMember[];
  onDecision?: (userId: string, decision: TalentHandDecision) => void;
  /** What the client reads under the cards before choosing one. */
  emptyPrompt?: string;
  /** What a client can do about the person they are reading. */
  renderAction?: (member: QuoteFlipReveaCrewMember) => ReactNode;
}

/**
 * Columns follow the number of cards (2026-12-30).
 *
 * This was five columns on any wide screen, so three people sat in
 * three fifths of the row. On the candidate deck's narrow page that
 * made each card 125 pixels wide, with the name breaking a letter or
 * two at a time. Classes are written out whole so Tailwind keeps them.
 */
function gridColumns(count: number): string {
  if (count <= 2) return "mx-auto max-w-3xl sm:grid-cols-2";
  if (count === 3) return "sm:grid-cols-2 lg:grid-cols-3";
  if (count === 4) return "sm:grid-cols-2 lg:grid-cols-4";
  return "sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5";
}

function membershipLabel(member: QuoteFlipReveaCrewMember) {
  const membership = member.user.membershipTier === "member" ? "Member" : "Partner";
  return member.user.discipline ? `${membership} · ${member.user.discipline}` : membership;
}

const TIER_LABEL_CLASS: Record<TradingCardTier, string> = {
  standard: "text-white/70",
  member: "text-brand-magentaText",
  probation: "text-ink-muted",
  good_standing: "text-brand-green",
  promotion_eligible: "text-brand-blue",
  future_modernist: "text-brand-magentaText",
  champion: "text-[#D4AF37]",
};

export function QuoteFlipReveal({
  crew,
  onDecision,
  emptyPrompt = "Select a builder card to read their proposal and availability.",
  renderAction,
}: QuoteFlipRevealProps) {
  const [flippedIds, setFlippedIds] = useState<Set<string>>(new Set());
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    setActiveIndex((index) => Math.min(index, Math.max(0, crew.length - 1)));
  }, [crew.length]);

  if (crew.length === 0) {
    return <p className="text-sm text-ink-muted">No builders proposed on this quote yet.</p>;
  }

  const allFlipped = flippedIds.size === crew.length;
  const remaining = crew.length - flippedIds.size;
  const selected = crew.find((member) => member.user.id === selectedUserId) ?? null;

  function flipOne(userId: string) {
    setFlippedIds((previous) => new Set(previous).add(userId));
  }

  function selectBuilder(userId: string) {
    const deselecting = selectedUserId === userId;
    setSelectedUserId(deselecting ? null : userId);
    onDecision?.(userId, deselecting ? "skip" : "choose");
  }

  function handleCardClick(userId: string) {
    if (!flippedIds.has(userId)) {
      flipOne(userId);
      return;
    }
    if (allFlipped) selectBuilder(userId);
  }

  function flipAll() {
    setFlippedIds(new Set(crew.map((member) => member.user.id)));
  }

  function renderCard(member: QuoteFlipReveaCrewMember, index: number) {
    const isFlipped = flippedIds.has(member.user.id);
    const isSelected = selectedUserId === member.user.id;
    // No last names on a client-facing surface, ever. The
    // first-name convention is what stops a client routing around
    // the cooperative to reach talent directly, and a quote is the
    // most client-facing page there is.
    const name = publicName(member.user);

    return (
      <Button
        key={member.user.id}
        type="button"
        onClick={() => handleCardClick(member.user.id)}
        aria-label={
          !isFlipped
            ? `Reveal card ${index + 1} of ${crew.length}`
            : isSelected
              ? `${name} selected. Click to clear selection.`
              : `Select ${name} and read their proposal.`
        }
        aria-pressed={isFlipped ? isSelected : undefined}
        className={
          "fm-card-flipper fm-quote-card-option block w-full cursor-pointer border-0 bg-transparent p-0 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-magenta focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--surface)]" +
          (isFlipped ? " fm-card-flipper--revealed" : "") +
          (isSelected ? " fm-quote-card-option--selected" : "")
        }
        style={{ "--flip-index": index } as React.CSSProperties}
      >
        <div className="fm-card-flipper-inner aspect-[3/4]">
          <div className="fm-card-face fm-card-face--back">
            <CardBack tier={member.tier} />
          </div>
          <div className="fm-card-face fm-card-face--front">
            <TradingCard3D user={member.user} tier={member.tier}>
              <div className="mt-auto min-w-0">
                <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2">
                  <p title={name} className="min-w-0 break-words text-left font-display text-lg font-semibold leading-tight text-white">
                    {/* Shortened only where five cards share a row. With
                        room for the whole first name, "Brooke…" just
                        reads as a mistake. */}
                    {crew.length > 3 ? quoteCardName(member.user) : name}
                  </p>
                  <p className="max-w-24 break-words text-right font-display text-base font-semibold leading-tight text-white">
                    {member.quoteLine.pricingHeadline}
                  </p>
                </div>
                <p className={`mt-1 line-clamp-3 break-words text-left text-[10px] font-medium uppercase tracking-wider ${TIER_LABEL_CLASS[member.tier]}`}>
                  {membershipLabel(member)}
                </p>
                <p className="mt-1 break-words text-left text-[9px] uppercase tracking-wider text-white/65">{member.quoteLine.pricingUnit}</p>
              </div>
            </TradingCard3D>
          </div>
        </div>
      </Button>
    );
  }

  return (
    <section>
      <div className="mx-auto max-w-[280px] sm:hidden">
        {renderCard(crew[activeIndex], activeIndex)}
        {crew.length > 1 && (
          <nav className="mt-4 flex items-center justify-between gap-3" aria-label="Proposed builder navigation">
            <Button
              type="button"
              onClick={() => setActiveIndex((index) => Math.max(0, index - 1))}
              disabled={activeIndex === 0}
              className="inline-flex size-11 items-center justify-center rounded-full border border-[var(--surface-border)] text-ink-muted transition-colors hover:border-brand-magenta hover:text-brand-magentaText disabled:cursor-not-allowed disabled:opacity-35"
              aria-label="Previous proposed builder"
            >
              <ChevronLeft aria-hidden="true" size={18} strokeWidth={1.75} />
            </Button>
            <div className="flex items-center gap-2" aria-label={`Proposed builder ${activeIndex + 1} of ${crew.length}`}>
              {crew.map((member, index) => (
                <Button
                  key={member.user.id}
                  type="button"
                  onClick={() => setActiveIndex(index)}
                  className={
                    "size-2.5 rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-magenta " +
                    (index === activeIndex
                      ? "bg-brand-magenta"
                      : "bg-[var(--surface-border)] hover:bg-ink-faint")
                  }
                  aria-label={`Show ${publicName(member.user)}`}
                  aria-current={index === activeIndex ? "true" : undefined}
                />
              ))}
            </div>
            <Button
              type="button"
              onClick={() => setActiveIndex((index) => Math.min(crew.length - 1, index + 1))}
              disabled={activeIndex === crew.length - 1}
              className="inline-flex size-11 items-center justify-center rounded-full border border-[var(--surface-border)] text-ink-muted transition-colors hover:border-brand-magenta hover:text-brand-magentaText disabled:cursor-not-allowed disabled:opacity-35"
              aria-label="Next proposed builder"
            >
              <ChevronRight aria-hidden="true" size={18} strokeWidth={1.75} />
            </Button>
          </nav>
        )}
      </div>

      <div className={"hidden gap-6 sm:grid " + gridColumns(crew.length)}>
        {crew.map(renderCard)}
      </div>

      {!allFlipped && (
        <div className="mt-8 flex flex-col items-center gap-2">
          <Button type="button" onClick={flipAll} className="fm-btn-primary inline-flex items-center justify-center rounded-full px-8 py-3 font-medium shadow-lg shadow-brand-magenta/20 transition-colors">
            {flippedIds.size === 0 ? "Reveal all →" : `Reveal remaining (${remaining}) →`}
          </Button>
          <p className="text-[11px] uppercase tracking-[0.15em] text-ink-faint">Or reveal each card one at a time</p>
        </div>
      )}

      {allFlipped && (
        <section className="mt-8 border-t border-[var(--surface-border)] pt-6" aria-live="polite">
          {selected ? (
            <>
              {/* Strengths, weaknesses and work samples lead. The
                  long pitch used to be the whole of this panel, and a
                  client comparing four people does not read four
                  blurbs: they want the trade-offs stated and enough to
                  decide. Anyone they want to meet, they meet on a
                  call. The pitch is still here, one click down. */}
              <p className="text-xs uppercase tracking-wider text-brand-magentaText">
                Why {selected.user.firstName} fits
              </p>
              {selected.relevance && (
                <p className="mt-3 max-w-3xl text-base leading-relaxed text-ink">
                  {selected.relevance}
                </p>
              )}

              {/* Above the detail, because a background can run long and
                  the answer should not be at the bottom of it. */}
              {renderAction && <div className="mt-5">{renderAction(selected)}</div>}

              {(selected.strengths || selected.weaknesses) && (
                <div className="mt-6 grid max-w-3xl gap-4 md:grid-cols-2">
                  {selected.strengths && (
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                        Strengths
                      </p>
                      <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink">
                        {selected.strengths}
                      </p>
                    </div>
                  )}
                  {selected.weaknesses && (
                    <div>
                      <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                        Trade-offs
                      </p>
                      <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink-muted">
                        {selected.weaknesses}
                      </p>
                    </div>
                  )}
                </div>
              )}

              {selected.background && (
                <div className="mt-8 max-w-3xl rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-6 py-5">
                  <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                    Background
                  </p>
                  {selected.background}
                </div>
              )}

              {(selected.workSamples?.length ?? 0) > 0 && (
                <div className="mt-6 max-w-3xl">
                  <p className="text-[11px] uppercase tracking-wider text-ink-muted">
                    Work samples
                  </p>
                  <ul className="mt-2 space-y-2">
                    {selected.workSamples?.map((sample) => (
                      <li key={sample.label} className="text-sm leading-relaxed">
                        {sample.url ? (
                          <a
                            href={sample.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-brand-magentaText hover:underline"
                          >
                            {sample.label}
                          </a>
                        ) : (
                          <span className="text-ink">{sample.label}</span>
                        )}
                        {sample.context && (
                          <span className="text-ink-muted"> · {sample.context}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="mt-6 text-sm text-ink-faint">{selected.quoteLine.timeline}</p>
            </>
          ) : (
            <p className="text-sm text-ink-muted">{emptyPrompt}</p>
          )}
        </section>
      )}
    </section>
  );
}
