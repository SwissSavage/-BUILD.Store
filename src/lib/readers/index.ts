/**
 * Domain readers — every surface reads live Postgres through here.
 *
 * ─────────────────────────────────────────────────────────────
 * NO MOCK FALLBACK, BY DESIGN (2026-08-28)
 *
 * The sandbox era is over. These readers query Postgres and nothing
 * else. If a table is empty, pages render empty — which is the honest
 * answer, and infinitely better than the previous behavior of quietly
 * substituting July seed fixtures for real member data.
 *
 * Pages that need to survive an unreachable database wrap calls in
 * `safely()` from ./factory and render an empty state.
 * ─────────────────────────────────────────────────────────────
 *
 * Domains here get a reader even when the workflow behind them isn't
 * exercised yet (EPK, canonization, vouchers). That's deliberate:
 * beta will exercise them, and having the read path already real
 * means the first person to try it sees their own data rather than
 * somebody's seed fixture.
 */
import { and, desc, eq, gt, inArray, isNull, lt, not, sql } from "drizzle-orm";
import {
  agreements,
  artistEpks,
  adminReviews,
  engagementRoles,
  engagementReviewSlots,
  buildVouchers,
  calendarAvailability,
  calendarBlocks,
  calendarMeetings,
  chatMessages,
  chatThreads,
  cohortSpotlights,
  cooperativeReceipts,
  cooperativeQuotes,
  clientProposals,
  communityMessages,
  customerFeedback,
  feedbackEntries,
  futureModernistRecognitions,
  mvpCompliancePenalties,
  inboundSubmissions,
  invoices,
  jobApplications,
  jobs,
  meetingMinutes,
  memberCanonizations,
  membershipApplications,
  whitelistPurchases,
  whitelistTiers,
  consultationRequests,
  auditLogEntries,
  inviteLinks,
  walkthroughSteps,
  triangulatedComposites,
  mvpScores,
  orders,
  partnerReferrals,
  peerReviews,
  portfolioItems,
  projectMilestones,
  prospectiveContributions,
  quoteSheets,
  reservePoolLedger,
  revenueSplits,
  sellerApplications,
  storeCategories,
  servicePartners,
  ecosystemPartners,
  productAffiliates,
  products,
  mediaAssets,
  attributionEntries,
  tokenTransactions,
} from "@/db/schema";
// milestoneCountsByProject aggregates in SQL rather than through the
// reader factory, so it needs the client directly.
import { db } from "@/db/client";
import { makeReader } from "./factory";
import type {
  AdminReview,
  Agreement,
  ArtistEpk,
  AttributionEntry,
  BuildVoucher,
  ChatMessage,
  ChatThread,
  CohortSpotlight,
  CooperativeReceipt,
  CooperativeQuote,
  ClientProposal,
  CustomerFeedback,
  FeedbackEntry,
  FutureModernistRecognition,
  MvpCompliancePenalty,
  InboundSubmission,
  Invoice,
  MeetingMinute,
  MemberCanonization,
  MembershipApplication,
  WhitelistPurchase,
  WhitelistTier,
  ConsultationRequest,
  AuditLogEntry,
  InviteLink,
  WalkthroughStep,
  TriangulatedComposite,
  MvpScore,
  Order,
  PartnerReferral,
  PeerReview,
  PortfolioItem,
  ProjectMilestone,
  ProspectiveContribution,
  QuoteSheet,
  ReservePoolLedgerEntry,
  RevenueSplit,
  SellerApplication,
  StoreCategory,
  Product,
  MediaAsset,
  TokenTransaction,
} from "@/lib/types";

export { safely } from "./factory";

// ──────────────────────────────────────────────────────────────
//  Portfolio
// ──────────────────────────────────────────────────────────────

export const portfolioReader = makeReader<PortfolioItem>(portfolioItems, {
  orderBy: portfolioItems.createdAt,
  idColumn: portfolioItems.id,
});

/** One member's portfolio, including unpublished drafts. */
export function getPortfolioForUser(userId: string): Promise<PortfolioItem[]> {
  return portfolioReader.where(eq(portfolioItems.userId, userId));
}

/** Published work only — public profiles and the showcase. */
export function getPublishedPortfolio(): Promise<PortfolioItem[]> {
  return portfolioReader.where(not(isNull(portfolioItems.publishedAt)));
}

// ──────────────────────────────────────────────────────────────
//  Peer reviews + MVP scores
// ──────────────────────────────────────────────────────────────

export const peerReviewReader = makeReader<PeerReview>(peerReviews, {
  orderBy: peerReviews.createdAt,
  idColumn: peerReviews.id,
});

/**
 * Reviews written about someone. Feeds their MVP aggregate.
 *
 * VOIDED REVIEWS ARE EXCLUDED HERE, and this is deliberately the only
 * place that filter lives. Both `aggregateRating` (the public star
 * rating) and `recomputeMvpScore` (OVR, standing band, card tier,
 * promotion eligibility) call this function. Filtering in one of them
 * and not the other would mean a member's displayed rating and their
 * actual standing were computed from different sets of reviews, which
 * is the reader/writer split this codebase keeps getting bitten by,
 * wearing a different hat.
 *
 * If you need voided rows, use `getAllReviewsOf` and be explicit.
 */
export function getReviewsOf(revieweeId: string): Promise<PeerReview[]> {
  return peerReviewReader.where(
    and(eq(peerReviews.revieweeId, revieweeId), isNull(peerReviews.voidedAt))!,
  );
}

/**
 * Every review about someone, voided ones included. Admin triage only.
 * A void that cannot be seen cannot be reversed or audited.
 */
export function getAllReviewsOf(revieweeId: string): Promise<PeerReview[]> {
  return peerReviewReader.where(eq(peerReviews.revieweeId, revieweeId));
}

/** Reviews someone has written. Used to nag for outstanding ones. */
export function getReviewsBy(reviewerId: string): Promise<PeerReview[]> {
  return peerReviewReader.where(
    and(eq(peerReviews.reviewerId, reviewerId), isNull(peerReviews.voidedAt))!,
  );
}

/**
 * Live reviews attached to one engagement.
 *
 * MONEY READS THIS. `evaluateBonusGate` decides whether talent gets
 * paid the bonus or the cooperative reclaims it, and the reserve
 * release reads the same rows. A voided review counting toward a bonus
 * gate would mean an admin voided a review, watched the rating change,
 * and had money move on it anyway.
 */
export function getReviewsForProject(projectId: string): Promise<PeerReview[]> {
  return peerReviewReader.where(
    and(eq(peerReviews.contextId, projectId), isNull(peerReviews.voidedAt))!,
  );
}

/**
 * Reviews on one engagement, voided included.
 *
 * For "has this person answered", never for a score or a gate: those
 * read getReviewsForProject above.
 */
export function getReviewsForProjectWithVoided(
  projectId: string,
): Promise<PeerReview[]> {
  return peerReviewReader.where(eq(peerReviews.contextId, projectId));
}

/** Every live review in the system. */
export function getLivePeerReviews(): Promise<PeerReview[]> {
  return peerReviewReader.where(isNull(peerReviews.voidedAt));
}

/** Every review in the system, voided included. Admin triage board. */
export function getAllPeerReviews(): Promise<PeerReview[]> {
  return peerReviewReader.all();
}

export const mvpScoreReader = makeReader<MvpScore>(mvpScores, {
  orderBy: mvpScores.ovr,
  idColumn: mvpScores.userId,
});

/** One member's current MVP score, or null if never computed. */
export function getMvpScore(userId: string): Promise<MvpScore | null> {
  return mvpScoreReader.one(eq(mvpScores.userId, userId));
}

// ──────────────────────────────────────────────────────────────
//  Milestones / project tracker
// ──────────────────────────────────────────────────────────────

export const milestoneReader = makeReader<ProjectMilestone>(projectMilestones, {
  orderBy: projectMilestones.sequence,
  direction: "asc",
  idColumn: projectMilestones.id,
});

/** Ordered milestones for the client-facing tracker. */
export function getMilestonesForProject(
  projectId: string,
): Promise<ProjectMilestone[]> {
  return milestoneReader.where(eq(projectMilestones.projectId, projectId));
}

/** Milestones a member owns across every project. */
export function getMilestonesForOwner(
  userId: string,
): Promise<ProjectMilestone[]> {
  return milestoneReader.where(eq(projectMilestones.ownerUserId, userId));
}

/**
 * Completed and total milestone counts, keyed by project.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY COUNTS AND NOT ROWS (2026-10-28)
 *
 * The public contracts board renders a progress bar on every placed
 * card. Calling getMilestonesForProject once per card is a query per
 * row on a page with no upper bound on rows, and it would pull every
 * title, description and owner id across the network to render two
 * integers on a page where none of that may be shown.
 *
 * Aggregating in SQL keeps it to one round trip and means the public
 * surface never holds the detail in memory in the first place. A page
 * that cannot leak what it never loaded.
 *
 * Projects with no milestones are absent from the map rather than
 * present with zeroes, so a caller that forgets to check gets
 * undefined rather than a bar sitting at 0%.
 * ─────────────────────────────────────────────────────────────
 */
export async function milestoneCountsByProject(
  projectIds: string[],
): Promise<Map<string, { completed: number; total: number }>> {
  const out = new Map<string, { completed: number; total: number }>();
  const ids = Array.from(new Set(projectIds.filter(Boolean)));
  if (ids.length === 0) return out;

  const rows = await db
    .select({
      projectId: projectMilestones.projectId,
      total: sql<number>`count(*)::int`,
      completed: sql<number>`count(*) filter (where ${projectMilestones.status} = 'completed')::int`,
    })
    .from(projectMilestones)
    .where(inArray(projectMilestones.projectId, ids))
    .groupBy(projectMilestones.projectId);

  for (const r of rows) {
    out.set(r.projectId, { completed: r.completed, total: r.total });
  }
  return out;
}

// ──────────────────────────────────────────────────────────────
//  EPK
// ──────────────────────────────────────────────────────────────

export const epkReader = makeReader<ArtistEpk>(artistEpks, {
  idColumn: artistEpks.userId,
});

export function getEpk(userId: string): Promise<ArtistEpk | null> {
  return epkReader.one(eq(artistEpks.userId, userId));
}

/** Published EPKs — what /u/[handle] flips to in EPK mode. */
export function getPublishedEpks(): Promise<ArtistEpk[]> {
  return epkReader.where(eq(artistEpks.status, "published"));
}

/** Submitted-but-unpublished EPKs — the admin curation queue. */
export function getPendingEpks(): Promise<ArtistEpk[]> {
  return epkReader.where(eq(artistEpks.status, "submitted"));
}

// ──────────────────────────────────────────────────────────────
//  Agreements
// ──────────────────────────────────────────────────────────────

export const agreementReader = makeReader<Agreement>(agreements, {
  orderBy: agreements.createdAt,
  idColumn: agreements.id,
});

export function getAgreementsForUser(userId: string): Promise<Agreement[]> {
  return agreementReader.where(eq(agreements.userId, userId));
}

/**
 * Envelopes that have gone out and not come back: the outstanding
 * queue on /admin/agreements, newest first. A row is outstanding until
 * it has a signedAt, which the Documenso webhook sets on every row of
 * an envelope when the document completes. Kept here rather than
 * inline in the page so the webhook's integration test reads the queue
 * the page shows.
 */
export function outstandingAgreements(all: Agreement[]): Agreement[] {
  return all
    .filter((a) => !a.signedAt)
    .sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
}

// ──────────────────────────────────────────────────────────────
//  Direct messages / chat
// ──────────────────────────────────────────────────────────────

export const chatThreadReader = makeReader<ChatThread>(chatThreads, {
  orderBy: chatThreads.lastMessageAt,
  idColumn: chatThreads.id,
});

export const chatMessageReader = makeReader<ChatMessage>(chatMessages, {
  orderBy: chatMessages.createdAt,
  direction: "asc",
  idColumn: chatMessages.id,
});

export function getMessagesForThread(
  threadId: string,
): Promise<ChatMessage[]> {
  return chatMessageReader.where(eq(chatMessages.threadId, threadId));
}

type CommunityMessageRow = typeof communityMessages.$inferSelect;
export const communityMessageReader = makeReader<CommunityMessageRow>(
  communityMessages,
  { orderBy: communityMessages.createdAt, idColumn: communityMessages.id },
);

// ──────────────────────────────────────────────────────────────
//  Money: invoices, splits, attribution, orders, tokens, reserve
// ──────────────────────────────────────────────────────────────

export const invoiceReader = makeReader<Invoice>(invoices, {
  orderBy: invoices.createdAt,
  idColumn: invoices.id,
});

export const splitReader = makeReader<RevenueSplit>(revenueSplits, {
  orderBy: revenueSplits.decidedAt,
  idColumn: revenueSplits.id,
});

/** Splits owed to one member. Powers /profile/payouts. */
export function getSplitsForRecipient(
  userId: string,
): Promise<RevenueSplit[]> {
  return splitReader.where(eq(revenueSplits.recipientId, userId));
}

/** Splits still awaiting dispatch — the payments admin queue. */
/**
 * The manual-send queue: splits a human still has to act on.
 *
 * `awaiting_manual` added 2026-11-03. Record-mode methods land there
 * rather than `queued`, because queued implies something will pick it
 * up and for Found nothing will. Without it here, every Found payout
 * would have been invisible on /admin/payments — settled, owed, and
 * with nowhere to confirm it.
 *
 * `allocated` is deliberately absent: house pools are terminal and
 * there is no send to make.
 */
export function getPendingSplits(): Promise<RevenueSplit[]> {
  return splitReader.where(
    inArray(revenueSplits.payoutStatus, [
      "pending",
      "queued",
      "awaiting_manual",
    ]),
  );
}

export const attributionReader = makeReader<AttributionEntry>(
  attributionEntries,
  { orderBy: attributionEntries.loggedAt, idColumn: attributionEntries.id },
);

export function getAttributionForUser(
  userId: string,
): Promise<AttributionEntry[]> {
  return attributionReader.where(eq(attributionEntries.userId, userId));
}

export const orderReader = makeReader<Order>(orders, {
  orderBy: orders.placedAt,
  idColumn: orders.id,
});

export const tokenReader = makeReader<TokenTransaction>(tokenTransactions, {
  orderBy: tokenTransactions.createdAt,
  idColumn: tokenTransactions.id,
});

export function getTokensForUser(userId: string): Promise<TokenTransaction[]> {
  return tokenReader.where(eq(tokenTransactions.userId, userId));
}

export const reserveReader = makeReader<ReservePoolLedgerEntry>(reservePoolLedger, {
  orderBy: reservePoolLedger.createdAt,
  idColumn: reservePoolLedger.id,
});

export const quoteSheetReader = makeReader<QuoteSheet>(quoteSheets, {
  orderBy: quoteSheets.createdAt,
  idColumn: quoteSheets.id,
});

export function getQuotesForUser(userId: string): Promise<QuoteSheet[]> {
  return quoteSheetReader.where(eq(quoteSheets.userId, userId));
}

// ──────────────────────────────────────────────────────────────
//  Recognition
// ──────────────────────────────────────────────────────────────

export const canonizationReader = makeReader<MemberCanonization>(
  memberCanonizations,
  { orderBy: memberCanonizations.frozenAt, idColumn: memberCanonizations.id },
);

/** One member's canonizations. */
export function getCanonizationsForUser(
  userId: string,
): Promise<MemberCanonization[]> {
  return canonizationReader.where(eq(memberCanonizations.userId, userId));
}

export const spotlightReader = makeReader<CohortSpotlight>(cohortSpotlights, {
  orderBy: cohortSpotlights.publishedAt,
  idColumn: cohortSpotlights.id,
});

export const voucherReader = makeReader<BuildVoucher>(buildVouchers, {
  orderBy: buildVouchers.createdAt,
  idColumn: buildVouchers.id,
});

export function getVouchersForUser(userId: string): Promise<BuildVoucher[]> {
  return voucherReader.where(eq(buildVouchers.userId, userId));
}

/**
 * Every $BUILD voucher generated by one settlement, order or bonus.
 *
 * Added 2026-11-19. The contract ledger had no voucher read at all,
 * so the $BUILD half of a settlement was invisible on the contract's
 * own page: the only way to know whether the cascade ran was to query
 * the table by hand. Settlement issues these best-effort and logs
 * failures to the console, so "did it actually run" is a question
 * somebody has to be able to answer from the UI.
 */
export function getVouchersForSource(
  sourceRefId: string,
): Promise<BuildVoucher[]> {
  return voucherReader.where(eq(buildVouchers.sourceRefId, sourceRefId));
}

// ──────────────────────────────────────────────────────────────
//  Feedback + inbound
// ──────────────────────────────────────────────────────────────

export const customerFeedbackReader = makeReader<CustomerFeedback>(
  customerFeedback,
  { orderBy: customerFeedback.createdAt, idColumn: customerFeedback.id },
);

/** Admin-promoted testimonials, for public surfaces. */
export function getPublishedTestimonials(): Promise<CustomerFeedback[]> {
  return customerFeedbackReader.where(
    not(isNull(customerFeedback.publishedAt)),
  );
}

export const feedbackReader = makeReader<FeedbackEntry>(feedbackEntries, {
  orderBy: feedbackEntries.createdAt,
  idColumn: feedbackEntries.id,
});

export const inboundReader = makeReader<InboundSubmission>(
  inboundSubmissions,
  { orderBy: inboundSubmissions.createdAt, idColumn: inboundSubmissions.id },
);

/** Untriaged inbound — the queue light on /admin. */
export function getOpenInbound(): Promise<InboundSubmission[]> {
  return inboundReader.where(eq(inboundSubmissions.status, "new"));
}

type JobRow = typeof jobs.$inferSelect;
export const jobReader = makeReader<JobRow>(jobs, {
  orderBy: jobs.createdAt,
  idColumn: jobs.id,
});

/** Open roles only — what the public /jobs board lists. */
export function getOpenJobs(): Promise<JobRow[]> {
  return jobReader.where(eq(jobs.status, "open"));
}

type JobApplicationRow = typeof jobApplications.$inferSelect;
export const jobApplicationReader = makeReader<JobApplicationRow>(
  jobApplications,
  { orderBy: jobApplications.createdAt, idColumn: jobApplications.id },
);

export const prospectiveContributionReader =
  makeReader<ProspectiveContribution>(prospectiveContributions, {
    orderBy: prospectiveContributions.createdAt,
    idColumn: prospectiveContributions.id,
  });

export const partnerReferralReader = makeReader<PartnerReferral>(
  partnerReferrals,
  { orderBy: partnerReferrals.createdAt, idColumn: partnerReferrals.id },
);

// ──────────────────────────────────────────────────────────────
//  Calendar + minutes
// ──────────────────────────────────────────────────────────────

export const meetingReader = makeReader<CalendarMeetingRow>(calendarMeetings, {
  orderBy: calendarMeetings.startsAt,
  idColumn: calendarMeetings.id,
});
type CalendarMeetingRow = typeof calendarMeetings.$inferSelect;

export const minutesReader = makeReader<MeetingMinute>(meetingMinutes, {
  orderBy: meetingMinutes.capturedAt,
  idColumn: meetingMinutes.id,
});

/** Meetings a member is on, upcoming first. */
export function getMeetingsForUser(
  userId: string,
): Promise<CalendarMeetingRow[]> {
  return meetingReader.where(eq(calendarMeetings.organizerId, userId));
}

type CalendarAvailabilityRow = typeof calendarAvailability.$inferSelect;

export const availabilityReader = makeReader<CalendarAvailabilityRow>(
  calendarAvailability,
  { orderBy: calendarAvailability.dayOfWeek, direction: "asc", idColumn: calendarAvailability.id },
);

/** One member's declared weekly availability windows. */
export async function getAvailabilityForUser(
  userId: string,
): Promise<CalendarAvailabilityRow[]> {
  const rows = await availabilityReader.where(
    eq(calendarAvailability.userId, userId),
  );
  return rows.sort(
    (a, b) => a.dayOfWeek - b.dayOfWeek || a.startMinute - b.startMinute,
  );
}

/**
 * Cooperative meetings starting inside the window.
 *
 * Bounded in SQL rather than by pulling every meeting ever scheduled
 * and filtering in the page, because this list grows forever and the
 * page only ever wants the next fortnight.
 */
export async function getUpcomingMeetings(
  windowDays = 14,
): Promise<CalendarMeetingRow[]> {
  const now = new Date().toISOString();
  const horizon = new Date();
  horizon.setUTCDate(horizon.getUTCDate() + windowDays);
  const rows = await meetingReader.where(
    and(
      gt(calendarMeetings.startsAt, now),
      lt(calendarMeetings.startsAt, horizon.toISOString()),
    )!,
  );
  return rows.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

type CalendarBlockRow = typeof calendarBlocks.$inferSelect;

export const blockReader = makeReader<CalendarBlockRow>(calendarBlocks, {
  orderBy: calendarBlocks.startsAt,
  direction: "asc",
  idColumn: calendarBlocks.id,
});

/** One member's declared unavailable windows. */
export function getBlocksForUser(userId: string): Promise<CalendarBlockRow[]> {
  return blockReader.where(eq(calendarBlocks.userId, userId));
}

/**
 * Upcoming meetings a member is on.
 *
 * Organiser only for now, which matches what getMeetingsForUser
 * already did. Attendee lists live in a jsonb column, so "meetings I
 * am invited to" needs a containment query and is a separate change.
 */
export async function getUpcomingMeetingsForUser(
  userId: string,
  windowDays = 14,
): Promise<CalendarMeetingRow[]> {
  const now = new Date().toISOString();
  const horizon = new Date();
  horizon.setUTCDate(horizon.getUTCDate() + windowDays);
  const rows = await meetingReader.where(
    and(
      eq(calendarMeetings.organizerId, userId),
      gt(calendarMeetings.startsAt, now),
      lt(calendarMeetings.startsAt, horizon.toISOString()),
    )!,
  );
  return rows.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/** The minute filed against one meeting, if anyone captured it. */
export function getMinuteForMeeting(
  meetingId: string,
): Promise<MeetingMinute | null> {
  return minutesReader.one(eq(meetingMinutes.meetingId, meetingId));
}

/** Re-exported so callers can build their own predicates. */
export { and, desc, eq, gt, inArray, isNull, lt, not };

// ──────────────────────────────────────────────────────────────
//  Profile aggregates
// ──────────────────────────────────────────────────────────────

/**
 * Aggregate peer rating for one member, computed from live review rows.
 *
 * Drop-in replacement for the mock-data helper of the same name, now
 * async. Returns null when nobody has reviewed them, which the UI
 * renders as "no reviews yet" rather than an empty five-star row.
 *
 * `professionalism` was added to the rubric later than the rest, so
 * legacy rows carry null. Those are excluded from that average only,
 * and the count is exposed separately so the UI can say "based on N
 * of M reviews" honestly.
 */
export async function aggregateRating(userId: string): Promise<{
  mean: number;
  count: number;
  collaboration: number;
  craft: number;
  reliability: number;
  professionalism: number | null;
  professionalismCount: number;
} | null> {
  const rs = await getReviewsOf(userId);
  if (rs.length === 0) return null;

  const mean = (pick: (r: PeerReview) => number) =>
    rs.reduce((acc, r) => acc + Number(pick(r)), 0) / rs.length;

  const withProf = rs.filter((r) => r.professionalism != null);
  const professionalism =
    withProf.length > 0
      ? withProf.reduce((acc, r) => acc + Number(r.professionalism), 0) /
        withProf.length
      : null;

  return {
    mean: mean((r) => r.stars),
    count: rs.length,
    collaboration: mean((r) => r.collaboration),
    craft: mean((r) => r.craft),
    reliability: mean((r) => r.reliability),
    professionalism,
    professionalismCount: withProf.length,
  };
}

/**
 * Testimonials an admin has published and attributed to this member.
 * Unpublished feedback never surfaces here.
 */
export async function testimonialsForUser(
  userId: string,
): Promise<CustomerFeedback[]> {
  const rows = await customerFeedbackReader.where(
    and(
      eq(customerFeedback.publishedForUserId, userId),
      not(isNull(customerFeedback.publishedAt)),
    )!,
  );
  return rows.sort((a, b) =>
    (b.publishedAt ?? "").localeCompare(a.publishedAt ?? ""),
  );
}

/** One member's EPK regardless of status. Drop-in for epkForUser. */
export async function epkForUser(userId: string): Promise<ArtistEpk | null> {
  return getEpk(userId);
}

// ──────────────────────────────────────────────────────────────
//  Marketplace: seller applications, store categories, products,
//  media assets
// ──────────────────────────────────────────────────────────────

export const sellerApplicationReader = makeReader<SellerApplication>(
  sellerApplications,
  { orderBy: sellerApplications.createdAt, idColumn: sellerApplications.id },
);

/** Has this member been approved to sell on the marketplace? */
export async function isApprovedSeller(userId: string): Promise<boolean> {
  const rows = await sellerApplicationReader.where(
    and(
      eq(sellerApplications.userId, userId),
      eq(sellerApplications.status, "approved"),
    )!,
  );
  return rows.length > 0;
}

/**
 * Partner directories.
 *
 * These render on public marketing surfaces, so an entry appearing
 * here is a public claim that FM has a signed relationship with that
 * org. They read the live tables and nothing else — a seeded example
 * partner is a false statement about who the cooperative works with.
 */
type ServicePartnerRow = typeof servicePartners.$inferSelect;
export const servicePartnerReader = makeReader<ServicePartnerRow>(
  servicePartners,
  { idColumn: servicePartners.id },
);

type EcosystemPartnerRow = typeof ecosystemPartners.$inferSelect;
export const ecosystemPartnerReader = makeReader<EcosystemPartnerRow>(
  ecosystemPartners,
  { idColumn: ecosystemPartners.id },
);

type ProductAffiliateRow = typeof productAffiliates.$inferSelect;
export const productAffiliateReader = makeReader<ProductAffiliateRow>(
  productAffiliates,
  { idColumn: productAffiliates.id },
);

export const storeCategoryReader = makeReader<StoreCategory>(storeCategories, {
  idColumn: storeCategories.id,
});

export const productReader = makeReader<Product>(products, {
  orderBy: products.createdAt,
  idColumn: products.id,
});

/**
 * One seller's listings, every status included.
 *
 * Scoped in SQL rather than by filtering `productReader.all()` in the
 * page. A seller's own listing page should not be pulling the whole
 * store into memory to find their four rows, and a filter written in
 * a component is one refactor away from being dropped.
 */
export function getProductsForSeller(sellerId: string): Promise<Product[]> {
  return productReader.where(eq(products.sellerId, sellerId));
}

export const mediaAssetReader = makeReader<MediaAsset>(mediaAssets, {
  orderBy: mediaAssets.id,
  idColumn: mediaAssets.id,
});

/** Assets a member uploaded. */
export function getMediaForUser(userId: string): Promise<MediaAsset[]> {
  return mediaAssetReader.where(eq(mediaAssets.uploaderId, userId));
}

/** Published locker assets — what members browse at /locker. */
export function getPublishedMedia(): Promise<MediaAsset[]> {
  return mediaAssetReader.where(eq(mediaAssets.status, "published"));
}


// ──────────────────────────────────────────────────────────────
//  Recognition + penalties (activity feed inputs)
// ──────────────────────────────────────────────────────────────

export const recognitionReader = makeReader<FutureModernistRecognition>(
  futureModernistRecognitions,
  {
    orderBy: futureModernistRecognitions.selectedAt,
    idColumn: futureModernistRecognitions.id,
  },
);

/** One member's Future Modernist recognitions. */
export function getRecognitionsForUser(
  userId: string,
): Promise<FutureModernistRecognition[]> {
  return recognitionReader.where(
    eq(futureModernistRecognitions.userId, userId),
  );
}

export const penaltyReader = makeReader<MvpCompliancePenalty>(
  mvpCompliancePenalties,
  {
    orderBy: mvpCompliancePenalties.appliedAt,
    idColumn: mvpCompliancePenalties.id,
  },
);

/** Active + expired penalties for one member. */
export function getPenaltiesForUser(
  userId: string,
): Promise<MvpCompliancePenalty[]> {
  return penaltyReader.where(eq(mvpCompliancePenalties.userId, userId));
}

// ──────────────────────────────────────────────────────────────
//  Cooperative receipts + quotes (client magic-link surfaces)
// ──────────────────────────────────────────────────────────────

export const cooperativeReceiptReader = makeReader<CooperativeReceipt>(
  cooperativeReceipts,
  {
    orderBy: cooperativeReceipts.generatedAt,
    idColumn: cooperativeReceipts.id,
  },
);

/**
 * Look up a receipt by its client magic-link token.
 *
 * Token comparison happens in the WHERE clause rather than by loading
 * every receipt and scanning — a client should never cause the app to
 * read other clients' rows just to find their own.
 */
export function findCooperativeReceipt(
  token: string,
): Promise<CooperativeReceipt | null> {
  if (!token) return Promise.resolve(null);
  return cooperativeReceiptReader.one(
    eq(cooperativeReceipts.clientToken, token),
  );
}

export const cooperativeQuoteReader = makeReader<CooperativeQuote>(
  cooperativeQuotes,
  { orderBy: cooperativeQuotes.createdAt, idColumn: cooperativeQuotes.id },
);

/** Look up a cooperative quote by its client magic-link token. */
export function findCooperativeQuote(
  token: string,
): Promise<CooperativeQuote | null> {
  if (!token) return Promise.resolve(null);
  return cooperativeQuoteReader.one(eq(cooperativeQuotes.clientToken, token));
}

/**
 * Look up an invoice by its client magic-link token.
 *
 * Same posture as the receipt lookup: the token comparison is part of
 * the query, so a client opening their own invoice never causes a read
 * of anyone else's row.
 */
export function findInvoiceByToken(token: string): Promise<Invoice | null> {
  if (!token) return Promise.resolve(null);
  return invoiceReader.one(eq(invoices.clientToken, token));
}

export const clientProposalReader = makeReader<ClientProposal>(
  clientProposals,
  { orderBy: clientProposals.sentAt, idColumn: clientProposals.id },
);

/** Look up a client proposal by its magic-link token. */
export function findProposalByToken(
  token: string,
): Promise<ClientProposal | null> {
  if (!token) return Promise.resolve(null);
  return clientProposalReader.one(eq(clientProposals.token, token));
}

// ──────────────────────────────────────────────────────────────
//  Remaining admin-console tables
// ──────────────────────────────────────────────────────────────

export const membershipApplicationReader = makeReader<MembershipApplication>(
  membershipApplications,
  {
    orderBy: membershipApplications.createdAt,
    idColumn: membershipApplications.id,
  },
);

export const whitelistPurchaseReader = makeReader<WhitelistPurchase>(
  whitelistPurchases,
  { orderBy: whitelistPurchases.createdAt, idColumn: whitelistPurchases.id },
);

export const consultationRequestReader = makeReader<ConsultationRequest>(
  consultationRequests,
  {
    orderBy: consultationRequests.createdAt,
    idColumn: consultationRequests.id,
  },
);

export const auditLogReader = makeReader<AuditLogEntry>(auditLogEntries, {
  orderBy: auditLogEntries.createdAt,
  idColumn: auditLogEntries.id,
});

export const inviteLinkReader = makeReader<InviteLink>(inviteLinks, {
  orderBy: inviteLinks.createdAt,
  idColumn: inviteLinks.id,
});

export const walkthroughStepReader = makeReader<WalkthroughStep>(
  walkthroughSteps,
  {
    orderBy: walkthroughSteps.order,
    direction: "asc",
    idColumn: walkthroughSteps.id,
  },
);

export const triangulatedCompositeReader =
  makeReader<TriangulatedComposite>(triangulatedComposites, {
    idColumn: triangulatedComposites.id,
  });

export const whitelistTierReader = makeReader<WhitelistTier>(whitelistTiers, {
  idColumn: whitelistTiers.id,
});

/**
 * Admin / PM reviews. drizzle/0052.
 *
 * Two readers on purpose, because the two audiences must not share a
 * query. See src/lib/admin-review-score.ts on why.
 */
export const adminReviewReader = makeReader<AdminReview>(adminReviews, {
  orderBy: adminReviews.createdAt,
  idColumn: adminReviews.id,
});

/**
 * Every review about one admin. Feeds recomputeMvpScore, which folds
 * them into the same sub-ratings peer reviews feed — see
 * AXIS_SUB_RATING in lib/engagement-roles.ts.
 */
export function getAdminReviewsFor(
  subjectUserId: string,
): Promise<AdminReview[]> {
  return adminReviewReader.where(
    eq(adminReviews.subjectUserId, subjectUserId),
  );
}

/**
 * The attributed list for an admin surface, with the viewer's own
 * subject rows removed in the QUERY rather than after it.
 *
 * Enforced here rather than in a page because the moment it is a
 * template concern somebody writes a second template. An admin can
 * read everyone's reviews except the ones about themselves; their own
 * standing reaches them as a score like everybody else's.
 */
export function getAttributedAdminReviews(
  viewerUserId: string,
): Promise<AdminReview[]> {
  return adminReviewReader.where(
    not(eq(adminReviews.subjectUserId, viewerUserId)),
  );
}

/**
 * Who did what on an engagement. drizzle/0053.
 *
 * Returns a map of userId to their roles, because every caller wants
 * it that way: the review form asks "what did THIS person do", not
 * "list the roles".
 */
/**
 * Which slot each person's own rating counts in, where somebody said.
 *
 * Separate from getEngagementRoles on purpose: roles say what a person
 * is asked about, slots say what their answer counts as. See
 * lib/review-slots.
 *
 * Absent from the map means nobody assigned one, which is the normal
 * case — resolveSlot applies the natural reading instead.
 */
export async function getReviewSlots(
  projectId: string,
): Promise<Map<string, "peer" | "pm">> {
  const rows = await db
    .select({
      userId: engagementReviewSlots.userId,
      slot: engagementReviewSlots.slot,
    })
    .from(engagementReviewSlots)
    .where(eq(engagementReviewSlots.projectId, projectId));
  return new Map(rows.map((r) => [r.userId, r.slot]));
}

export async function getEngagementRoles(
  projectId: string,
): Promise<Map<string, string[]>> {
  const rows = await db
    .select({
      userId: engagementRoles.userId,
      role: engagementRoles.role,
    })
    .from(engagementRoles)
    .where(eq(engagementRoles.projectId, projectId));

  const out = new Map<string, string[]>();
  for (const r of rows) {
    out.set(r.userId, [...(out.get(r.userId) ?? []), r.role]);
  }
  return out;
}
