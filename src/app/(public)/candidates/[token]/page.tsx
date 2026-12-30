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
import { notFound } from "next/navigation";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobApplications, jobs } from "@/db/schema";
import { getAllUsers } from "@/lib/readers/users";
import { safely } from "@/lib/readers";
import { asMoney } from "@/lib/money-words";
import { publicName } from "@/lib/types";
import { CardEyebrow } from "@/components/Card";
import {
  QuoteFlipReveal,
  type QuoteFlipReveaCrewMember,
} from "@/components/QuoteFlipReveal";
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
  if (deck.status !== "draft" && !deck.viewedAt) {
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

  const crew: QuoteFlipReveaCrewMember[] = deck.candidates
    .map((c): QuoteFlipReveaCrewMember | null => {
      const user = roster.find((u) => u.id === c.userId);
      if (!user) return null;
      const snapshot = scoreById.get(user.id) ?? null;
      return {
        user: {
          id: user.id,
          firstName: user.firstName,
          lastName: user.lastName,
          handle: user.handle,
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
        // The back of the card already lists named links with a line
        // on each. A resume is exactly that, so it goes there rather
        // than becoming a second mechanism.
        workSamples: resumeNames.has(c.applicationId)
          ? [
              {
                label: "Resume",
                url: `/api/candidates/${encodeURIComponent(token)}/${encodeURIComponent(c.applicationId)}/resume`,
                context: resumeNames.get(c.applicationId) ?? "",
              },
            ]
          : undefined,
        quoteLine: {
          pricingHeadline: asMoney(c.rateHeadline),
          pricingUnit: c.rateUnit,
          timeline: c.availability,
        },
      };
    })
    .filter((c): c is QuoteFlipReveaCrewMember => c !== null);

  // Same width, same order and same closing as /quotes/[token]. Jamar:
  // "I need this layout to roughly match the way we built our
  // cooperative quotes." What is missing is missing on purpose: there
  // is no scope to approve and no total to add up, because a client
  // hires one of these people rather than all of them.
  return (
    <div className="mx-auto max-w-6xl px-6 py-12">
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

      <div className="mt-16">
        {/*
          A deck with people on it that resolved to no cards means the
          roster read failed, and safely() swallowed it. Rendering the
          empty state here would tell a client "nobody was proposed",
          which is both false and the worst thing this page could say.
        */}
        {deck.candidates.length > 0 && crew.length === 0 ? (
          <p className="text-sm text-ink-muted">
            We cannot load the cards at the moment. Nothing is wrong
            with your shortlist, this is on us. Refresh in a minute, or
            reply and we will send it another way.
          </p>
        ) : (
          <QuoteFlipReveal
            crew={crew}
            emptyPrompt="Select a card to read why they fit and where they have worked."
          />
        )}
      </div>

      {crew.length > 1 && (
        <section className="mt-20">
          <CardEyebrow>Side by side</CardEyebrow>
          <h2 className="mt-2 font-display text-3xl font-semibold">
            What each one costs
          </h2>
          <div className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {crew.map((member) => (
              <div
                key={member.user.id}
                className="rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-5 py-4"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-sm font-medium text-ink">
                    {publicName(member.user)}
                  </p>
                  <p className="font-display text-xl font-semibold tabular-nums text-ink">
                    {member.quoteLine.pricingHeadline}
                  </p>
                </div>
                {member.quoteLine.pricingUnit && (
                  <p className="mt-1 text-xs text-ink-muted">
                    {member.quoteLine.pricingUnit}
                  </p>
                )}
                {member.quoteLine.timeline && (
                  <p className="mt-3 text-sm text-ink-muted">
                    {member.quoteLine.timeline}
                  </p>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="mt-16 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-6 py-8">
        <CardEyebrow>Next step</CardEyebrow>
        <h2 className="mt-2 font-display text-3xl font-semibold">
          Tell us who you want to meet.
        </h2>
        <p className="mt-4 max-w-xl text-ink-muted">
          Every one of these is engaged through Future Modern. Reply with
          a name and we will set up the conversation.
        </p>
      </section>

      <p className="mt-16 text-center text-[10px] uppercase tracking-wider text-ink-faint">
        Future Modern Candidates · Confidential to {deck.clientDisplayName} ·
        Not a contract
      </p>
    </div>
  );
}
