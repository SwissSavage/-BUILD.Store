/**
 * The deck, as the client reads it.
 *
 * Token in the path, no sign-in, same as a cooperative quote at
 * /quotes/[token]. A client should not need an account to look at
 * three people and tell us which one they want to meet.
 *
 * Opening it stamps viewed_at once, so an admin can tell the
 * difference between "they have not looked" and "they looked and went
 * quiet". Those are different conversations.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import { FileText } from "lucide-react";
import { db } from "@/db/client";
import { candidatePresentations, jobApplications, jobs } from "@/db/schema";
import { getAllUsers } from "@/lib/readers/users";
import { safely } from "@/lib/readers";
import { deckDocuments } from "@/lib/deck-documents";
import { packetFileDetail } from "@/lib/deck-document-files";
import { asMoney } from "@/lib/money-words";
import { publicName } from "@/lib/types";
import { getCurrentUser } from "@/lib/auth-stub";
import { CandidateCardEditor } from "@/components/CandidateCardEditor";
import {
  CandidateDeckSurface,
  type DeckPerson,
} from "@/components/CandidateDeckSurface";
import { CardEyebrow } from "@/components/Card";
import { DeckPacketEditor } from "@/components/DeckPacketEditor";
import type { QuoteFlipReveaCrewMember } from "@/components/QuoteFlipReveal";
import { StructuredText } from "@/components/StructuredText";
import { deriveTradingCardTier } from "@/components/TradingCard";
import { championsCourtMembers } from "@/lib/mvp-score";
import { mvpScoreReader } from "@/lib/readers";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Your shortlist",
  robots: { index: false, follow: false },
};

export default async function ClientCandidateDeckPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  const [deck] = await db
    .select()
    .from(candidatePresentations)
    .where(eq(candidatePresentations.clientToken, token))
    .limit(1);
  // ── The link is live as soon as the deck exists (2026-12-29) ──
  //
  // This used to 404 on a draft, so that an unfinished deck could not
  // be shared by accident. Wrong trade. Jamar builds a deck in order
  // to present it, pasted the link, and got a 404 on his own work
  // with no explanation on the page he was standing on.
  //
  // Nothing is protected by the old behaviour anyway: an admin who
  // means to send a half-built deck can press the send button first
  // and share the same link a second later. All it did was punish the
  // person who used the link the obvious way.
  if (!deck) notFound();

  const isAdmin = (await getCurrentUser())?.isAdmin === true;
  const documents = await safely(() => deckDocuments(deck.id), []);
  const hasPacket = !!deck.packetNote || documents.length > 0;

  const [job] = await db
    .select({ title: jobs.title, location: jobs.location })
    .from(jobs)
    .where(eq(jobs.id, deck.jobId))
    .limit(1);

  // First open only. A second read from the same person should not
  // keep moving the timestamp, or "when did they see it" stops
  // meaning anything.
  // Only count an open once the deck has been sent. An admin reading
  // their own draft is not the client looking at it, and that is the
  // whole value of the timestamp.
  // Nor is an admin checking a sent one.
  if (!isAdmin && deck.status !== "draft" && !deck.viewedAt) {
    await safely(
      () =>
        db
          .update(candidatePresentations)
          .set({ status: "viewed", viewedAt: new Date().toISOString() })
          .where(
            and(
              eq(candidatePresentations.id, deck.id),
              isNull(candidatePresentations.viewedAt),
            ),
          ),
      undefined,
    );
  }

  // ── The same surface a cooperative quote uses (2026-12-30) ──
  //
  // First this rendered plain boxes. Then TalentHand, which is the
  // right cards in the wrong presentation: a carousel the client
  // scrolls, with no reveal and no reason to look twice. Jamar sent
  // the quote link back: "it needs to look like this."
  //
  // QuoteFlipReveal is what a client already gets on a cooperative
  // quote. Cards face down, turned one at a time, the priced-in block
  // and the reasoning on the back. A candidate deck is the same act
  // for a different kind of seat, so it is the same component rather
  // than a near-copy that drifts.
  //
  // ── A deck, not a list of boxes (2026-12-29) ──
  //
  // This rendered the people as plain cards with their numbers under
  // the name, which is a table with rounded corners. Jamar: "this is
  // not a deck. Where are the cards, where is the infrastructure.
  // We're recycling the same layout, not making something new."
  //
  // The infrastructure was already here. TalentHand deals the trading
  // cards a cooperative quote shows a client, with the tier, the
  // portrait and the priced-in line under it. A candidate deck is the
  // same object for a different kind of seat, so it uses the same
  // hand rather than a second thing that looks nearly like it.
  // The resume file is not linked from here (2026-12-30). It carries a
  // phone number, an email and a last name behind a link anyone can
  // forward. What the client reads is `background`: the same history,
  // with those taken out and an admin's eye over it.
  const [{ users: roster }, allScores] = await Promise.all([
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => mvpScoreReader.all(), []),
  ]);
  const scoreById = new Map(allScores.map((sc) => [sc.userId, sc]));
  const courtIds = new Set(championsCourtMembers(allScores, roster));

  const people: DeckPerson[] = deck.candidates
    .map((c): DeckPerson | null => {
      const user = roster.find((u) => u.id === c.userId);
      if (!user) return null;
      const snapshot = scoreById.get(user.id) ?? null;
      const card: QuoteFlipReveaCrewMember = {
        user: {
          id: user.id,
          firstName: user.firstName,
          // The card is a client component, so whatever goes in here is
          // readable in the page source. The initial is all it draws.
          lastName: user.lastName?.trim()[0] ?? "",
          handle: user.firstName?.trim() ? "" : user.handle,
          profileImageUrl: user.profileImageUrl,
          avatarPortraitUrl: user.avatarPortraitUrl,
          discipline: user.discipline,
          membershipTier: user.membershipTier,
          // publicName honours an artist's alias only when both are
          // present. Omitting them downgrades an artist silently.
          displayName: user.displayName,
          profileMode: user.profileMode,
        },
        tier: deriveTradingCardTier({
          ovr: snapshot ? snapshot.ovr : null,
          isProvisional: snapshot?.isProvisional ?? false,
          isInChampionsCourt: courtIds.has(user.id),
          membershipTier: user.membershipTier,
        }),
        relevance: c.rationale ?? "",
        strengths: c.strengths,
        weaknesses: c.weaknesses,
        background: c.background ? (
          <StructuredText text={c.background} />
        ) : undefined,
        // The same priced-in block a cooperative quote puts under the
        // portrait, so the client reads each person with their number
        // attached rather than hunting for it.
        quoteLine: {
          pricingHeadline: asMoney(c.rateHeadline),
          pricingUnit: c.rateUnit,
          timeline: c.availability,
        },
      };
      return { applicationId: c.applicationId, card };
    })
    .filter((p): p is DeckPerson => p !== null);

  // Who has a file to pull from. Admins only: the client is not told a
  // resume exists, let alone handed one.
  const withResume = new Set(
    !isAdmin || deck.candidates.length === 0
      ? []
      : (
          await safely(
            () =>
              db
                .select({ id: jobApplications.id })
                .from(jobApplications)
                .where(
                  and(
                    inArray(
                      jobApplications.id,
                      deck.candidates.map((c) => c.applicationId),
                    ),
                    isNotNull(jobApplications.resumeName),
                  ),
                ),
            [] as { id: string }[],
          )
        ).map((r) => r.id),
  );

  // Same width, same order and same closing as /quotes/[token]. Jamar:
  // "I need this layout to roughly match the way we built our
  // cooperative quotes." What is missing is missing on purpose: there
  // is no scope to approve and no total to add up, because a client
  // hires one of these people rather than all of them.
  return (
    <div className="mx-auto max-w-6xl px-6 py-12">
      {isAdmin && (
        <details className="mb-10 rounded-xl border border-brand-magenta/40 bg-brand-magenta/5 px-4 py-3">
          <summary className="cursor-pointer text-sm text-ink-muted">
            <strong className="text-brand-magentaText">Admin only.</strong>{" "}
            Proposal packet, resumes and card editing. The client never
            sees this box.
          </summary>
          <div className="mt-4 space-y-4">
            <div className="border-t border-[var(--surface-border)] pt-4">
              <p className="mb-3 text-sm font-medium text-ink">Proposal packet</p>
              <DeckPacketEditor
                presentationId={deck.id}
                clientToken={deck.clientToken}
                note={deck.packetNote}
                documents={documents}
              />
            </div>
            {deck.candidates.map((c) => {
              const person = roster.find((u) => u.id === c.userId);
              return (
                <div
                  key={c.applicationId}
                  className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--surface-border)] pt-4"
                >
                  <p className="text-sm font-medium text-ink">
                    {publicName(person)}
                    <span className="ml-2 text-xs font-normal text-ink-muted">
                      {c.background ? "Background on the card" : "No background on the card yet"}
                    </span>
                  </p>
                  <CandidateCardEditor
                    presentationId={deck.id}
                    candidate={c}
                    name={person?.firstName ?? "this person"}
                    hasResume={withResume.has(c.applicationId)}
                  />
                </div>
              );
            })}
            <Link
              href={`/admin/jobs/${encodeURIComponent(deck.jobId)}/deck/${encodeURIComponent(deck.id)}`}
              className="inline-block text-xs text-ink-muted underline hover:text-brand-magentaText"
            >
              Add or remove people, or mark it sent
            </Link>
          </div>
        </details>
      )}
      <CardEyebrow>Future Modern Candidates</CardEyebrow>
      <h1 className="mt-2 font-display text-4xl font-semibold leading-tight md:text-5xl">
        Your shortlist, {deck.clientDisplayName}
      </h1>
      <p className="mt-4 max-w-2xl text-lg text-ink-muted">
        {job?.title ?? "Open role"}
        {job?.location ? ` · ${job.location}` : ""}
      </p>
      {deck.intro && (
        <p className="mt-4 max-w-2xl text-base leading-relaxed">{deck.intro}</p>
      )}

      {hasPacket && (
        <section className="mt-12 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-6 py-8">
          <CardEyebrow>Your proposal</CardEyebrow>
          {deck.packetNote && (
            <StructuredText text={deck.packetNote} className="max-w-3xl" />
          )}
          {documents.length > 0 && (
            <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {documents.map((doc) => (
                <li key={doc.id}>
                  <a
                    href={`/api/candidates/${encodeURIComponent(deck.clientToken)}/documents/${encodeURIComponent(doc.id)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex h-full items-start gap-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface)] px-4 py-3 transition-colors hover:border-brand-magenta"
                  >
                    <FileText aria-hidden size={18} strokeWidth={1.75} className="mt-0.5 shrink-0 text-brand-magentaText" />
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-medium text-ink">
                        {doc.label}
                      </span>
                      <span className="mt-0.5 block text-xs text-ink-muted">
                        {packetFileDetail(doc.fileName, doc.sizeBytes)}
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/*
        A deck with people on it that resolved to no cards means the
        roster read failed, and safely() swallowed it. Rendering the
        empty state here would tell a client "nobody was proposed",
        which is both false and the worst thing this page could say.
      */}
      {people.length === 0 ? (
        <p className="mt-16 text-sm text-ink-muted">
          {deck.candidates.length > 0
            ? "We cannot load the cards at the moment. Nothing is wrong with your shortlist, this is on us. Refresh in a minute, or reply and we will send it another way."
            : "Nobody is on this shortlist yet. The same link will show them as soon as they are."}
        </p>
      ) : (
        <CandidateDeckSurface
          clientToken={deck.clientToken}
          people={people}
          response={deck.clientResponse}
          previewOnly={isAdmin}
        />
      )}

      <p className="mt-16 text-center text-[10px] uppercase tracking-wider text-ink-faint">
        Future Modern Candidates · Confidential to {deck.clientDisplayName} ·
        Not a contract
      </p>
    </div>
  );
}
