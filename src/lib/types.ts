/**
 * Canonical domain types for $BUILD.Store.
 *
 * Shapes intentionally mirror the Drizzle schema in the legacy Replit
 * backend (`buildstore-backend-Replit-replit-agent/shared/schema.ts`)
 * so that when a real developer swaps mock data for a Postgres/Drizzle
 * layer, component-level types do not change.
 *
 * Industry nomenclature is fixed: STEM / Creative Media / Professional Services.
 */

export type Industry = "stem" | "creative-media" | "professional-services";

export const INDUSTRY_LABELS: Record<Industry, string> = {
  stem: "STEM",
  "creative-media": "Creative Media",
  "professional-services": "Professional Services",
};

export type MembershipTier = "viewer" | "partner" | "member";

export const TIER_LABELS: Record<MembershipTier, string> = {
  viewer: "Viewer",
  partner: "Partner",
  member: "Member",
};

/**
 * Public display name. First-name only on any surface an outsider could reach
 * — the cooperative policy is to prevent circumvention (direct contact that
 * bypasses the platform). Full names are retained on the User record for
 * admin/legal/internal purposes only.
 *
 * Artists are the exception: an artist's alias replaces the name outright
 * on every public surface. See the note on the alias branch below.
 */
export function publicName(
  u:
    | (Pick<User, "firstName" | "lastName"> & {
        displayName?: string | null;
        handle?: string | null;
        profileMode?: string | null;
      })
    | null
    | undefined,
): string {
  // The alias, for artists only.
  //
  // An artist works under a name that is not their legal one, and on
  // every public surface that name IS the name: the EPK, the card, the
  // credit. For everyone else the first-name-plus-initial convention
  // holds, because a contributor choosing their own free-text label is
  // a different thing with different consequences, and Jamar scoped
  // the alias to artists deliberately.
  //
  // Stored in displayName, which is where it already lived. Honouring
  // it only in EPK mode is what makes it an alias rather than a
  // nickname field. A value set by a non-artist stays on the row and
  // starts counting again if they are ever flipped to artist.
  const chosen = u?.displayName?.trim();
  if (chosen && u?.profileMode === "epk") return chosen;

  const first = u?.firstName?.trim();
  if (first) {
    const last = u?.lastName?.trim();
    return last ? `${first} ${last[0]}.` : first;
  }

  // No first name. Fall back to the handle, which the member chose and
  // which is unique, before anything generic.
  //
  // This used to return the literal "Member", which rendered as a name
  // on the homepage rail: two cards read "Member" in the name slot
  // with "Partner" as the label underneath, so the card contradicted
  // itself and neither line identified anybody.
  const handle = u?.handle?.trim();
  if (handle) return `@${handle}`;

  return "Unnamed";
}

/**
 * Public display name with duplicate disambiguation (task #31).
 *
 * Superseded in practice as of 2026-08-31: `publicName` now always
 * carries the last initial, so this returns the same string in every
 * case. Kept because call sites pass a population pool and removing
 * it is a wider edit than it's worth right now — but there is no
 * longer a behavioural difference between the two.
 */
export function publicNameDisambiguated(
  u: Pick<User, "firstName" | "lastName"> | null | undefined,
  population: Array<Pick<User, "firstName">>,
): string {
  if (!u?.firstName?.trim()) return "Member";
  const first = u.firstName.trim();
  const collisions = population.filter(
    (p) => p.firstName?.trim().toLowerCase() === first.toLowerCase(),
  ).length;
  void collisions;
  const last = u.lastName?.trim();
  return last ? `${first} ${last[0]}.` : first;
}

/**
 * Full name, used only in admin surfaces and on the signed-in user's own
 * dashboard/profile. Never leak this to public pages.
 */
export function adminName(
  u: Pick<User, "firstName" | "lastName" | "handle"> | null | undefined,
): string {
  if (!u) return "Unknown";
  const full = `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim();
  if (full) return full;

  // Fall back to the handle, which users.handle guarantees: it is NOT
  // NULL and unique, generated from the email at account creation.
  //
  // publicName() was given this fallback and adminName() was not, so
  // the same account read "@ogokyurek" in the invoice composer and
  // "Unknown" on the attribution page. Unknown is what you call an id
  // that resolves to nothing, and reading it on a contributor about to
  // be paid 85% of a contract sends you looking for a dead user id
  // rather than a blank name field.
  //
  // Magic-link signup supplies no name at all, so an account with
  // empty name fields is the normal case rather than an anomaly. See
  // the name-population work for closing that at the source.
  const handle = u.handle?.trim();
  if (handle) return `@${handle}`;

  return "Unknown";
}

export interface User {
  id: string;
  email: string;
  /**
   * URL-safe slug used in public routes like `/u/[handle]`. Must be unique.
   * By policy we derive the default handle from the first name (lowercased,
   * deduped with a suffix if needed) so nothing identifying leaks into URLs.
   */
  handle: string;
  /**
   * Artist alias. It overrides the first-name plus last-initial
   * convention only while the member is in EPK (artist) mode.
   */
  displayName?: string | null;
  firstName: string | null;
  lastName: string | null;
  profileImageUrl: string | null;
  membershipTier: MembershipTier;
  /**
   * Primary pillar — the one the member most identifies with. Drives which
   * RFPs and jobs land on the dashboard by default.
   */
  primaryIndustry: Industry | null;
  /**
   * Additional pillars a member contributes to. A sales-leaning consultant
   * might sit in Professional Services primary + Creative Media secondary,
   * for example. Empty array = single-pillar member.
   */
  secondaryIndustries: Industry[];
  /**
   * Tier-2 data participation opt-in. False by default.
   *
   * When true, the member has agreed to the cooperative's Data Use
   * Policy authorizing aggregated, anonymized labor-value research and
   * inputs to collective-bargaining tooling. Tier-1 operational data
   * use (internal pricing, matching, calibration) is governed by the
   * baseline registration T&C and does not depend on this flag.
   *
   * Toggleable from /profile at any time. Opt-out stops new collection
   * for Tier-2 purposes; already-published anonymized aggregates are
   * non-revocable in effect by design and remain published.
   *
   * REPLACE WITH: a `users.data_participation` Drizzle column with an
   * audit trail of opt-in / opt-out events for governance.
   */
  dataParticipation: boolean;
  skills: string[];
  /**
   * Primary discipline — what the member self-identifies as in one line
   * ("Rapper, Producer", "Brand Designer", "RevOps Specialist"). Surfaced
   * on every profile as a tag below the name. Free text rather than enum
   * for v1; admin can curate as a follow-up if disciplines proliferate.
   */
  discipline: string | null;
  /**
   * Controls how `/u/[handle]` renders for this user.
   *   - "contributor" (default): cooperative-contributor profile (portfolio,
   *     peer rating, testimonials). Used for everyone unless flipped.
   *   - "epk": Electronic Press Kit shell, designed for artists. Public
   *     viewers see hero + featured work + press + track record + booking
   *     CTA. Members still see the cooperative depth below the EPK shell.
   *
   * Flipping to "epk" is admin-gated and only meaningful when an
   * `ArtistEpk` row exists for the user. See [`ArtistEpk`].
   */
  profileMode: "contributor" | "epk";
  bio: string | null;
  /**
   * Short one-liner (~80 chars) surfaced on player cards + public
   * profile hero. Distinct from `bio` (long-form). Renders on
   * `/projects/[id]/quotes` bid cards and the public Person card.
   * First-name / alias only surfaces still apply.
   */
  tagline: string | null;
  portfolioUrl: string | null;
  buildTokenBalance: string; // string to match Drizzle numeric(18,8)
  isAdmin: boolean;
  /**
   * Talent semantic tags. Populated automatically by the onboarding
   * keyword-scrubber (`lib/talent-match.ts`) from resume / portfolio
   * text + skills + bio, then surfaced to admins for curation. Drives
   * the agentic match scorer that powers `/admin/inbound`'s
   * "Suggested talent" column so the cooperative can route
   * opportunities even when the inbound submitter uses different
   * vocabulary than the talent did at onboarding.
   *
   * Production swap moves this into a `talent_tags` join table with
   * (userId, tag, source, confidence, addedAt). Sandbox keeps a flat
   * string[] for simplicity.
   */
  talentTags: string[];
  /**
   * Background-removed portrait for trading-card use. Full-body or 3/4
   * body shot, subject isolated, transparent background. Surfaces on
   * `/u/[handle]` hero and the MvpCard render the portrait against the
   * FM brand backdrop instead of the photographer's environment.
   *
   * Distinct from `profileImageUrl` (standard avatar, can be any
   * crop / background). Falls back to the Avatar component (profile
   * image or initials) when null.
   *
   * Production swap pipeline: photographer captures the source image
   * to the agreed brief; admin uploads to object storage; bg-removal
   * pipeline (remove.bg or self-hosted U-2-Net) produces the
   * transparent-bg variant; URL persists here.
   */
  avatarPortraitUrl: string | null;
  /**
   * Discovery gate independent of membership tier. When true (default),
   * Member-tier profiles surface in `/portfolio`, member directories,
   * homepage rails, and search indexes per the locked visibility matrix.
   * When false, the profile is excluded from discovery surfaces and
   * search engine indexing — direct-link URL still resolves but no
   * platform-side promotion happens. Used for defensive postures (e.g.,
   * a Member in unresolved legal dispute keeps their structural standing
   * but their profile info doesn't circulate).
   */
  profilePublic: boolean;
  /**
   * Account suspension state. When suspendedAt is non-null the account
   * is locked — session invalidation happens on next auth check,
   * mutations bounce, public profile hides. Reactivation clears the
   * field with a `user.reactivated` audit entry. Suspension mechanism
   * is scope-independent (auth stub blocks sign-in on suspendedAt !==
   * null so production and sandbox behave identically). Retention:
   * suspension state and reason retained per business-records policy
   * even after account erasure.
   */
  suspendedAt: string | null;
  suspensionReason: string | null;
  walletAddress: string | null; // ERC-6551 token-bound account address
  /**
   * User's externally-controlled EOA (MetaMask / Coinbase Wallet /
   * WalletConnect / etc.) that they connected to claim ownership of
   * their TBA. Null until the user runs the connect flow.
   *
   * Production swap:
   *   - Connect flow signs a SIWE message; backend verifies and writes
   *     this field.
   *   - On disconnect we clear the field but never the TBA address.
   *   - Multiple external wallets per user is a Phase 2 extension; for
   *     now we keep a single primary.
   */
  connectedWalletAddress: string | null;
  /** Wallet provider label captured at connect time. Display-only. */
  connectedWalletProvider: string | null;
  /** ISO timestamp the user last successfully connected a wallet. */
  walletConnectedAt: string | null;
  /**
   * Stripe Connect Express account ID (`acct_*`). Null until the contributor
   * completes Stripe-hosted onboarding via /profile/payouts. We never store
   * bank credentials directly — Stripe holds the banking relationship; we
   * only retain the tokenized account reference.
   */
  stripeAccountId: string | null;
  /**
   * True when Stripe has confirmed the Express account is fully onboarded
   * (KYC complete, payouts enabled). Mirrors Stripe's `details_submitted` +
   * `payouts_enabled` flags. Synced via webhook.
   */
  stripePayoutsEnabled: boolean;
  /**
   * Task #27 — Documenso account perk state. Partner + Member get a
   * free Documenso account on sign.afuturemodern.com. Manual claim
   * until OIDC (task #7) auto-provisions on first sign-in.
   */
  documensoInvitedAt?: string | null;
  documensoAccountLinkedAt?: string | null;
  documensoUserId?: string | null;
  /**
   * Setup coach dismissal, drizzle/0048. Null means never dismissed.
   * Only the dismissal lives here: which steps the coach shows is
   * derived from firstName, tagline, the photo fields, discipline and
   * skills, so no stored flag can claim a field is filled when it is
   * not. See src/lib/setup-coach.ts.
   */
  setupCoachDismissedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * All pillars a user is active in, primary first. Convenience for match filters.
 */
export function userPillars(
  u: Pick<User, "primaryIndustry" | "secondaryIndustries"> | null | undefined,
): Industry[] {
  if (!u) return [];
  const all: Industry[] = [];
  if (u.primaryIndustry) all.push(u.primaryIndustry);
  for (const s of u.secondaryIndustries) {
    if (!all.includes(s)) all.push(s);
  }
  return all;
}

/**
 * Posture (locked 2026-04-27): the DM rail is a one-way send privilege.
 * Cooperative members and admins can compose direct messages to anyone
 * (including viewers, prospects, and partners). Recipients of any tier
 * can read what's sent to them and acknowledge it from /notifications,
 * but only members + admins can initiate. Non-members never get a
 * compose surface — keeps the cooperative voice gated to vetted senders
 * and stops the DM rail from becoming a backchannel for outsiders.
 *
 * Production swap: keep the same predicate; `User` shape stays stable.
 */
export function canSendDirectMessage(
  u: Pick<User, "membershipTier" | "isAdmin"> | null | undefined,
): boolean {
  if (!u) return false;
  return u.isAdmin || u.membershipTier === "member";
}

/**
 * True if the user is active in `industry` as either primary or secondary.
 * Use this for RFP/job matching instead of direct equality on a single field.
 */
export function userHasPillar(
  u: Pick<User, "primaryIndustry" | "secondaryIndustries"> | null | undefined,
  industry: Industry | null | undefined,
): boolean {
  if (!u || !industry) return false;
  if (u.primaryIndustry === industry) return true;
  return u.secondaryIndustries.includes(industry);
}

/**
 * HubSpot deal stage mirror. Synced via webhook from HubSpot's `deal.stage`
 * property. Contributors see it on their dashboard so they know where the
 * client is in the funnel without seeing PII. Drives no logic on our side —
 * it's purely a status indicator.
 */
export type HubspotStage =
  | "discovery"
  | "proposal_sent"
  | "negotiation"
  | "closed_won"
  | "closed_lost";

export const HUBSPOT_STAGE_LABELS: Record<HubspotStage, string> = {
  discovery: "Discovery",
  proposal_sent: "Proposal sent",
  negotiation: "Negotiation",
  closed_won: "Closed-won",
  closed_lost: "Closed-lost",
};

export interface Project {
  /** Trash bin — set when an admin deletes, cleared on restore. */
  deletedAt?: string | null;
  deletedByUserId?: string | null;
  deleteReason?: string | null;
  id: string;
  title: string;
  description: string;
  /** Optional editorial image shown above the project or contract brief. */
  featuredImageUrl?: string | null;
  industry: Industry;
  skillsRequired: string[];
  budget: string; // numeric(12,2)
  status: "open" | "awarded" | "in_progress" | "completed" | "cancelled";
  /**
   * Hidden from public, indexable surfaces. drizzle/0069.
   *
   * Publication, not permission: signed-in members see a stealth
   * project exactly as before. Optional so rows read before the
   * column existed still satisfy the type; publiclyListable treats
   * undefined as not stealth, which matches the column default.
   */
  stealth?: boolean;
  clientId: string;
  /** The client as a record. Null while the backfill settles. */
  clientRefId: string | null;
  assignedMemberIds: string[];
  /**
   * Which surface owns this record:
   *   - "contract" → one-off external client work. Lives on /contracts.
   *   - "internal" → cooperative contributions / help wanted on our own
   *     initiatives. Lives on /projects.
   */
  kind: "contract" | "internal";
  isRfp: boolean;
  /**
   * When an external-client RFP was vetted by an admin and opened for member
   * bidding. Null = still in the admin intake queue. Internal co-op projects
   * (`kind="internal"`) are always implicitly approved — admins create them.
   */
  rfpApprovedAt: string | null;
  /**
   * Internal notes from the admin vetting pass — redaction reasons, routing
   * decisions, who to notify. Never shown to the client or contributors.
   */
  rfpAdminNote: string | null;
  /**
   * Direct engagement terms and handshake.
   *
   * Null on every project that came through an RFP or is internal.
   * These existed on the Drizzle schema from the day the direct motion
   * shipped but never made it onto this hand-written type, so every
   * surface that wanted to tell a placed engagement apart from an RFP
   * contract could not see the field that says so.
   */
  engagementBasis: "hourly" | "fixed" | null;
  /**
   * What the client pays, a rate or a total. Shown to everyone on the
   * engagement (docs/handoff-engagement-transparency.md). A Builder
   * still never sets it: it comes off the engagement, not a form.
   */
  engagementRate: string | null;
  /** Not-to-exceed. Null means no cap agreed. */
  engagementCeilingHours: string | null;
  engagementScope: string | null;
  /** Null unless composed through the direct motion. */
  engagementState: "awaiting_talent" | "accepted" | "declined" | null;
  engagementSentAt: string | null;
  engagementDecidedAt: string | null;
  engagementDeclineReason: string | null;
  engagementLinks: { label: string; url: string }[];
  engagementAttachments: {
    name: string;
    mimeType: string;
    sizeBytes: number;
    base64: string;
  }[];
  /**
   * Mirror of the HubSpot deal stage. Null for internal projects (no deal).
   * Updated by the webhook handler at /api/hooks/hubspot/stage.
   */
  hubspotStage: HubspotStage | null;
  /**
   * HubSpot deal ID — kept for the webhook to find the row. Never shown to
   * contributors (could leak account-level info if combined with other data).
   */
  hubspotDealId: string | null;
  /**
   * When HubSpot accepted the move to closed won (PR 354 review). Null
   * with a closed_won stage means the push is still owed. Optional only
   * so the old fixtures compile; the projects table always has it.
   */
  hubspotWonSyncedAt?: string | null;
  /** Why the last push to HubSpot failed, until one succeeds. */
  hubspotSyncError?: string | null;
  /**
   * The returning-client exception to decision 4 (contract flow PR 5):
   * when set, work may start before the SOW is executed. Optional only
   * so the old fixtures compile; the projects table always has them.
   */
  sowWaivedAt?: string | null;
  sowWaivedByUserId?: string | null;
  sowWaiverReason?: string | null;
  /**
   * Closed-contract revenue — the cash actually collected from the client.
   * Drives the 85/15 split engine when populated. Null while the contract
   * is open or before payment lands.
   */
  collectedRevenue: string | null;
  collectedAt: string | null;
  /**
   * Admins on this contract — users who share the 80%-of-commission admin
   * pool when the contract settles. This is "Admin" in the spreadsheet
   * sense (referrers, deal owners, anyone growing the business on this
   * deal), NOT platform admin permission. A contract can have any number
   * of admins; the admin pool is split evenly by default and overridable
   * at settlement.
   *
   * NOTE: a user can be both a contract admin AND a contributor (e.g. Rob
   * on the GTM contract contract — he introduced the deal and also did delivery
   * work). The two pools are independent.
   */
  adminUserIds: string[];
  /**
   * Compensation structure — base + performance ceiling (locked 2026-06-29).
   *
   * Talent comp on external client engagements is structured as guaranteed
   * floor + earned ceiling, not flat above-asking. See `future-modern.md`
   * "Compensation structure" section for the full principle.
   *
   * `talentBaseAmount` — guaranteed floor (low end of talent's asking range
   *    or below, with consent). Released on standard milestone schedule.
   *    Stored as USD string to match Drizzle numeric(12,2). Null = not yet
   *    structured under base+bonus (legacy engagements predate the locked
   *    structure).
   *
   * `talentBonusAmount` — earnable ceiling (delta to upper-end-of-asking +
   *    any above-asking earnings, within the 85% talent allocation against
   *    engagement revenue). Released at engagement close IF the bonus gate
   *    clears. Stored as USD string. Null = no bonus tier on this contract.
   *
   * `bonusGate` — settlement-time gate config. Sandbox default is null,
   *    which the split engine treats as the canonical gate from memory:
   *    client rating ≥ 4 primary, PM 0.6 + peer 0.4 composite fallback at
   *    30 days, default-release on internal-procedural-failure.
   */
  talentBaseAmount: string | null;
  talentBonusAmount: string | null;
  /** Dead since drizzle/0055. Nothing reads it. See the note below. */
  bonusGate: unknown | null;
  /**
   * PM engagement rating captured by the account-owning admin at
   * settlement time. 1-5 scale, admin-only visibility. Feeds the
   * composite fallback when client rating is absent. Null until
   * captured.
   */
  pmEngagementRating: number | null;
  /**
   * Bonus-release decision status. Null = contract has no comp structure
   * (legacy / internal). "pending" = structure set, decision pending at
   * settlement. "released" = bonus paid to talent. "reclaimed" = bonus
   * moved to engagement recovery pool.
   */
  bonusDecision: BonusDecisionStatus | null;
  /** The reconciliation record. drizzle/0055. */
  bonusEarnedAmount: string | null;
  bonusUncommittedAmount: string | null;
  /** Blended rating in half-steps. Null when no signal arrived. */
  bonusBlendHalfSteps: string | null;
  bonusBlendInputs: { client: number[]; peer: number[]; pm: number[] } | null;
  /** Which way a shortfall went. drizzle/0058. A direction, not an action. */
  dispositionKind: "stop" | "rebate" | "replace" | null;
  dispositionReason: string | null;
  dispositionByUserId: string | null;
  dispositionAt: string | null;
  /** Who waived settlement gating and why. See reviewGate. */
  bonusGateWaiver: {
    kind: "fixed_rate" | "grandfather";
    byUserId: string;
    reason: string;
    at: string;
  } | null;
  /** ISO timestamp the bonus decision was recorded. */
  bonusDecidedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type BonusDecisionStatus =
  | "pending"
  /** Threshold-era outcomes. Rows settled before the scale. */
  | "released"
  | "reclaimed"
  /** Resolved on the scale, where the answer is an amount. drizzle/0055. */
  | "reconciled";

/**
 * The bonus-release gate config is gone. drizzle/0055, 2026-11-24.
 *
 * BonusReleaseGate held clientRatingThreshold 4, silenceWindowDays 30,
 * pmWeight 0.6, peerWeight 0.4, compositeThreshold 4, all attributed to
 * a `future-modern.md` that is not in this repository and therefore
 * never checkable against anything.
 *
 * The threshold is replaced by a scale, and the weights by assigned
 * slots at 0.4 client / 0.4 peer / 0.2 PM. See lib/bonus-reconciliation.
 * projects.bonusGate stays as a column for rows settled under the old
 * rule; nothing reads it.
 */

/**
 * Engagement Recovery Pool — destination ledger for reclaimed bonus when
 * the gate fails. Scoped to a single project. Drawable to pay corrective
 * hires for the same client engagement that disappointed. Residue at
 * engagement close folds back to treasury.
 *
 * Per locked memory: "we billed the upper end, this person didn't earn
 * their pay, so they got the minimum and we used the extra to hire someone
 * else." This ledger captures that extra.
 */
export interface EngagementRecoveryPool {
  id: string;
  projectId: string;
  /** USD reclaimed from unearned bonus. Numeric(12,2) shape. */
  balanceUsd: string;
  /** USD already drawn against the pool for corrective hires. */
  drawnUsd: string;
  /** Pool lifecycle. `open` = engagement still active; `closed` = residue
   *  folded back to treasury, no more draws permitted. */
  status: "open" | "closed";
  createdAt: string;
  closedAt: string | null;
}

// ──────────────────────────────────────────────────────────────────────
//  Contract Reserve Pool + triangulated composite (Tier 27)
// ──────────────────────────────────────────────────────────────────────

/**
 * Canonical triangulation weights (locked 2026-07-30). Not tunable per
 * contract — see build-vision.md governance section for the rationale.
 * When client signal is absent, weights redistribute pro-rata across
 * the remaining two signals (0.50 / 0.50).
 */
export const TRIANGULATION_WEIGHTS = {
  admin: 0.40,
  peer: 0.40,
  client: 0.20,
} as const;

/**
 * Peer-coverage bonus routing threshold. When a contributor's
 * composite falls below release, their unreleased bonus routes to
 * same-contract contributors whose composite cleared this bar
 * (rewards actual carrying behavior). Contributors below the
 * threshold don't earn peer-coverage; those at or above split it
 * proportional to their internal invoice share of the contributor
 * pool.
 */
export const PEER_COVERAGE_THRESHOLD = 4.5;

/**
 * Reason a debit was made against a contract's reserve pool. Powers
 * the ledger audit trail + admin visibility on where reserve funds
 * routed for each project.
 *
 *   - bonus_release:       original contributor's graduated bonus
 *                          (composite / 5) paid out at close.
 *   - replacement_payout:  replacement contractor invoice paid from
 *                          the reserve (mid-project swap when the
 *                          client requested a change).
 *   - client_rebate:       admin-approved refund to client sized by
 *                          triangulation math. Requires written
 *                          rationale in the ledger entry.
 *   - peer_coverage:       unreleased bonus from low-composite
 *                          contributor routed to same-contract
 *                          contributors above the coverage threshold.
 *   - recovery_pool:       residual after all other debits, routed
 *                          to the Engagement Recovery Pool at close.
 */
export type ReserveDebitReason =
  | "bonus_release"
  | "replacement_payout"
  | "client_rebate"
  | "peer_coverage"
  | "recovery_pool";

export const RESERVE_DEBIT_REASON_LABELS: Record<ReserveDebitReason, string> = {
  bonus_release: "Bonus release",
  replacement_payout: "Replacement contractor payout",
  client_rebate: "Client rebate",
  peer_coverage: "Peer-coverage bonus",
  recovery_pool: "Routed to Engagement Recovery Pool",
};

/**
 * Reason a credit was made against a contract's reserve pool.
 *
 *   - invoice_collection:  SUM(top_end − low_end) across contributors
 *                          on the deal, credited when the external
 *                          invoice is marked paid.
 *   - unearned_base:       removed contributor's unearned base
 *                          returned to reserve (expands the pool the
 *                          replacement gets paid from).
 *   - manual_adjustment:   admin-created credit (rare — for audit
 *                          rectification or historical backfill).
 */
export type ReserveCreditReason =
  | "invoice_collection"
  | "unearned_base"
  | "manual_adjustment";

export const RESERVE_CREDIT_REASON_LABELS: Record<ReserveCreditReason, string> = {
  invoice_collection: "Invoice collection (top − bottom delta)",
  unearned_base: "Unearned base returned (contributor removed)",
  manual_adjustment: "Manual adjustment",
};

/**
 * A single credit or debit against a contract's reserve pool.
 * Append-only ledger — corrections happen via offsetting entries,
 * never edits. Sum of entries = current pool balance for that
 * project.
 *
 * $BUILD parity: the same reason enums apply to $BUILD reserve
 * movements (see Tier 28 formula for the 6.087× network fees rate).
 * Tier 27 implements the CASH side; $BUILD-side reserve is a
 * follow-on that reuses the same ledger shape.
 */
export interface ReservePoolLedgerEntry {
  id: string;
  projectId: string;
  /**
   * Positive USD amount for credits, negative USD amount for debits.
   * Stored as string to match Drizzle numeric(12,2) serialization.
   */
  amount: string;
  /** Discriminates credit vs debit reason. */
  direction: "credit" | "debit";
  creditReason: ReserveCreditReason | null;
  debitReason: ReserveDebitReason | null;
  /**
   * Recipient for debit entries (user id for bonus/replacement/
   * peer_coverage; "client" sentinel for client_rebate; null for
   * recovery_pool routing). Null for credits.
   */
  recipientId: string | null;
  /**
   * Actor who made this entry. Null = system-initiated (e.g., an
   * automatic invoice-collection credit).
   */
  actorUserId: string | null;
  /**
   * Written rationale — required for client_rebate debits (per the
   * anti-abuse policy). Optional for other reasons but recommended.
   */
  rationale: string | null;
  /** Hourly invoice_collection credits: the paid invoice (0066). */
  sourceInvoiceId?: string | null;
  createdAt: string;
}

/**
 * A contributor's triangulated composite for a specific contract at
 * close time. Snapshotted so the historical decision doesn't shift
 * if the underlying ratings change later. Feeds both the graduated
 * bonus release AND the contributor's rolling MVP OVR (dual output
 * from one input — see build-vision.md one-way flow section).
 */
export interface TriangulatedComposite {
  id: string;
  projectId: string;
  contributorUserId: string;
  /** Raw ratings (0–5) that fed the composite. Nullable if the
   *  specific signal wasn't available. */
  adminRating: number | null;
  peerRating: number | null;
  clientRating: number | null;
  /**
   * Effective weights applied. Usually canonical (0.40/0.40/0.20)
   * but redistributes pro-rata when a signal is absent (0.50/0.50
   * when no client, etc.). Snapshotted so the math is auditable
   * later.
   */
  effectiveWeights: {
    admin: number;
    peer: number;
    client: number;
  };
  /** Weighted composite score (0–5). */
  weightedComposite: number;
  /** bonus_released_pct = weightedComposite / 5 (0–1). Determines
   *  how much of the contributor's bonus portion pays out at close. */
  bonusReleaseFraction: number;
  computedAt: string;
}

/**
 * One row in the attribution ledger for a given contract. Records WHO did
 * WHAT, so compensation can be computed (or recomputed) at any time without
 * relying on memory. Append-only — corrections happen via offsetting entries,
 * never edits, so the historical record stays intact.
 *
 * Roles map to which payout pool the entry belongs to:
 *   - introducer    → ADMIN pool (referral commission). Suggests adding the
 *                     user to `Project.adminUserIds`.
 *   - contributor   → CONTRIBUTOR pool. Did substantive delivery work.
 *   - delivery_lead → CONTRIBUTOR pool. Owned coordination + final QA.
 *   - advisor       → ADMIN pool. Provided guidance/review/deal-side help
 *                     without owning a piece of the deliverable.
 *
 * `weight` is a 0–1 suggestion the revenue split engine uses as a starting
 * point for the contributor pool; the admin can adjust the actual share at
 * settlement. Admin-pool roles document the relationship but the actual
 * admin payout list is `Project.adminUserIds` (the spreadsheet's "Admin"
 * column), which the settle page seeds from these entries as a default.
 */
export type AttributionRole =
  | "introducer"
  | "contributor"
  | "delivery_lead"
  | "advisor";

export const ATTRIBUTION_ROLE_LABELS: Record<AttributionRole, string> = {
  introducer: "Introducer",
  contributor: "Contributor",
  delivery_lead: "Delivery lead",
  advisor: "Advisor",
};

/**
 * Which payout pool a given attribution role feeds. Contributor-pool roles
 * (delivery_lead, contributor) drive the 85% slice. Admin-pool roles
 * (introducer, advisor) suggest who should be on the contract's admin list
 * for the 80%-of-commission admin slice.
 */
export function rolePool(role: AttributionRole): "contributor" | "admin" {
  if (role === "delivery_lead" || role === "contributor") return "contributor";
  return "admin"; // introducer, advisor
}

export interface AttributionEntry {
  id: string;
  contractId: string;
  userId: string;
  role: AttributionRole;
  weight: number; // 0–1 default share suggestion
  notes: string | null;
  loggedBy: string; // admin userId who recorded the entry
  loggedAt: string;
}

/**
 * Result of running the 85 / 15 split engine on a closed contract.
 *
 * Three pools, mirroring the spreadsheet's settled-engagements model:
 *   - "contributor" → 85% of revenue. Goes to the people who delivered the
 *     work (seeded from attribution ledger entries with role
 *     `delivery_lead` / `contributor`).
 *   - "admin"       → 80% of the 15% commission (= 12% of revenue). Goes
 *     to the deal's admins — referrers, deal owners, anyone growing the
 *     business on this contract. Sourced from `Project.adminUserIds`.
 *     Even split by default, overridable. N admins supported.
 *   - "reserve"     → 20% of the 15% commission (= 3% of revenue). Auto-
 *     routed 50/50 between Treasury and the Liquidity Pool — the LP
 *     deposit is what manufactures token value (not market price), so it
 *     is structurally non-negotiable.
 *
 * Payout state is tracked per row so a failure on one recipient doesn't
 * block the others — Stripe Connect transfers are issued one at a time.
 */
export type SplitPool = "contributor" | "admin" | "reserve";

/**
 * Four of these mean one thing each. See task #113.
 *
 * `failed` used to mean two opposite things: a transfer that broke,
 * and a transfer never attempted because the recipient is not paid
 * that way at all. Splitting them out is the point of this union.
 */
export type PayoutStatus =
  | "pending"
  | "queued"
  /**
   * House pools. Terminal at settlement: no transfer exists, because
   * house_treasury and house_liquidity_pool are sentinels rather than
   * people. Treasury funds business expenses, but that outflow is an
   * expense ledger reconciled from the bank, not settlement's job.
   */
  | "allocated"
  /**
   * A person on a record-mode method. The money has not been confirmed
   * sent, and the app will not attempt to send it: Found has no API,
   * so a human moves it and records the evidence afterwards.
   */
  | "awaiting_manual"
  | "sent"
  /** A routing method that actually tried and actually failed. */
  | "failed";

export const PAYOUT_STATUS_LABELS: Record<PayoutStatus, string> = {
  pending: "Pending decision",
  queued: "Queued for transfer",
  allocated: "Allocated",
  awaiting_manual: "Awaiting manual send",
  sent: "Sent",
  failed: "Failed",
};

/**
 * What kind of financial event produced this split row. Universal
 * discriminator so `revenue_splits` acts as ONE ledger for every
 * inflow that eventually needs to be paid out or accumulated into
 * a structural pool (Treasury / LP / admin).
 *
 *  - contract_settlement: contract close, 85/12/1.5/1.5 against
 *                         collected revenue. `sourceId` = project id.
 *  - order_settlement:    marketplace order fulfilled + split
 *                         dispatched. `sourceId` = order id.
 *  - bonus_release:       reserved bonus pool released after the
 *                         triangulated composite lands (see Contract
 *                         Reserve Pool primitive). Same 85/12/1.5/1.5
 *                         shape applied to the bonus amount only.
 *                         `sourceId` = project id.
 *  - donation:            whitelist donation completion. Splits
 *                         50/50 Treasury/LP with NO contributor or
 *                         admin cut (war-chest policy). `sourceId` =
 *                         whitelist_purchase id.
 */
export type RevenueSplitSourceKind =
  | "contract_settlement"
  | "order_settlement"
  | "bonus_release"
  | "donation";

export const REVENUE_SPLIT_SOURCE_KIND_LABELS: Record<
  RevenueSplitSourceKind,
  string
> = {
  contract_settlement: "Contract settlement",
  order_settlement: "Order settlement",
  bonus_release: "Bonus release",
  donation: "Donation",
};

export interface RevenueSplit {
  id: string;
  /**
   * DEPRECATED as a required FK — kept nullable for back-compat with
   * older settlement rows. New callers should populate `sourceKind` +
   * `sourceId` instead. When `sourceKind === "contract_settlement"`
   * or `"bonus_release"`, this mirrors `sourceId` for legibility.
   */
  contractId: string | null;
  /** What kind of event produced this row. */
  sourceKind: RevenueSplitSourceKind;
  /**
   * Opaque source identifier. Not a hard FK because different kinds
   * point to different tables (project / order / whitelist_purchase).
   * The `sourceKind` discriminates which table to resolve against.
   */
  sourceId: string;
  recipientId: string;
  pool: SplitPool;
  /** Percentage of the pool this row receives. Stored as a string to mirror Drizzle numeric. */
  sharePct: string;
  /** Computed dollar amount at settlement time (pool size * sharePct / 100). */
  amount: string;
  /** True when the engine wrote this row automatically (e.g. the 20%-of-15% house reserve). */
  auto: boolean;
  decidedBy: string | null;
  decidedAt: string | null;
  payoutStatus: PayoutStatus;
  /**
   * The REAL date the money moved, which is routinely before anyone
   * opened the app: Found has no API, so a payout is recorded after
   * the fact and frequently days later.
   */
  payoutSentAt: string | null;
  /** Stripe Connect transfer ID once the payout is dispatched. */
  stripeTransferId: string | null;
  /**
   * Which method this payout goes out on, chosen per participant at
   * settle rather than read off the recipient's profile. See #113:
   * payout_methods is a registry members do not maintain, and a
   * registry nobody fills in cannot decide where money goes.
   */
  payoutMethodId: string | null;
  /** Bank confirmation, check number, or the rail's own reference. */
  payoutReference: string | null;
  /**
   * What it cost to send, as a numeric string. Borne by whoever
   * requires the method; recorded regardless because it is a
   * deductible expense. Null means there was no fee, which is a
   * different claim from "0.00".
   */
  payoutFee: string | null;
  /**
   * Who paid the fee. The deduction follows the payer, so an amount
   * without this is a number rather than a record. Null when there
   * was no fee.
   */
  payoutFeeBorneBy: "recipient" | "treasury" | null;
  /**
   * The real payout record, for methods the app did not execute.
   * Evidence in proportion to ignorance.
   */
  payoutDocumentName: string | null;
  payoutDocumentSize: number | null;
  notes: string | null;
}

/**
 * Magic-link proposal record. When an admin approves a QuoteSheet for a
 * client, we generate a signed token and send the client a link to a
 * read-only proposal view at /proposals/[token]. Tracking views lets us
 * surface engagement to the contributor without exposing PII.
 *
 * In production, `token` is a short-lived signed JWT or random ID with an
 * indexed lookup. In sandbox, it's just a random string.
 */
export interface ClientProposal {
  id: string;
  quoteSheetId: string;
  contractId: string;
  token: string;
  /** When the email actually went out (or "send simulated" in sandbox). */
  sentAt: string;
  /** Most recent view by the client. Null = unopened. */
  lastViewedAt: string | null;
  viewCount: number;
  expiresAt: string;
}

/**
 * A full-time (or part-time) employment posting. Distinct from a Project/Contract
 * — a Job is an ongoing role, not a scoped deliverable.
 */
export interface Job {
  id: string;
  title: string;
  description: string;
  industry: Industry;
  skillsRequired: string[];
  /** Compensation range, e.g. "$120k–$150k + equity" */
  compensation: string;
  /** "Remote", city name, or hybrid descriptor. */
  location: string;
  employmentType: "full-time" | "part-time" | "contract-to-hire";
  /** Who's hiring — Future Modern, a partner, or a portfolio client. */
  postedBy: string;
  /** Friendly label for `postedBy` (what members see on the card). */
  postedByLabel: string;
  status: "open" | "filled" | "closed";
  /** Optional editorial image for the board card and detail header. */
  featuredImageUrl?: string | null;
  createdAt: string;
}

/**
 * A work sample in a member's portfolio. Two layers live on the same record:
 *
 *   1. The RAW submission the member uploaded (`title`, `description`,
 *      `projectUrl`, etc.) — this is what the member sees when they edit
 *      their portfolio, and what admins see in the review queue.
 *
 *   2. The PUBLISHED overlay that admins control (`publishedAt`,
 *      `publishedTitle`, `publishedDescription`, `hideProjectUrl`) — this is
 *      what renders on public surfaces like `/u/[handle]` and `/portfolio`.
 *      Overlay fields default to null, meaning "use the raw value verbatim";
 *      admins override them to scrub personal branding, client names, or
 *      direct-contact vectors without destroying the member's original text.
 *
 * An item is only visible on public surfaces once `publishedAt` is set.
 * Rejections capture admin feedback without publishing.
 */
export interface PortfolioItem {
  id: string;
  userId: string;

  // Raw submission (what the member typed)
  title: string;
  description: string | null;
  imageUrl: string | null;
  projectUrl: string | null;
  industry: Industry;
  technologies: string[];
  /** Additional pillars. Mirrors users.secondaryIndustries. */
  secondaryIndustries: string[];
  /** Who else is credited on this work, and for what. drizzle/0052. */
  credits: { userId: string; role: string }[];
  featured: boolean;
  createdAt: string;

  // Admin publishing layer
  publishedAt: string | null;
  publishedTitle: string | null;
  publishedDescription: string | null;
  /**
   * When true, the external `projectUrl` is NOT rendered on public surfaces —
   * primary anti-circumvention lever. Members can still keep the URL on file
   * (useful for admins and attribution), but clients can't bypass the platform.
   */
  hideProjectUrl: boolean;
  rejectedAt: string | null;
  rejectionNote: string | null;
}

/**
 * Returns the version of a portfolio item that should render on public
 * surfaces. Returns null if the item has not been published.
 */
export function publicPortfolioView(item: PortfolioItem): {
  id: string;
  userId: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  projectUrl: string | null;
  industry: Industry;
  technologies: string[];
  featured: boolean;
  publishedAt: string;
} | null {
  if (!item.publishedAt) return null;
  return {
    id: item.id,
    userId: item.userId,
    title: item.publishedTitle ?? item.title,
    description: item.publishedDescription ?? item.description,
    imageUrl: item.imageUrl,
    projectUrl: item.hideProjectUrl ? null : item.projectUrl,
    industry: item.industry,
    technologies: item.technologies,
    featured: item.featured,
    publishedAt: item.publishedAt,
  };
}

/**
 * A single line in a quote sheet — a sample of the contributor's work plus a
 * caption explaining why it's relevant to the RFP. Mirrors the columns in
 * URL Media's "service provider proposal" template.
 */
export interface QuoteSheetSample {
  url: string;
  caption: string;
}

/**
 * A contributor's structured response to an RFP.
 *
 * The member only submits the objective part (price, timeline, work samples,
 * plus an internal note to admin). Narrative positioning — strengths and
 * weaknesses — is admin-authored during review; the admin frames the
 * contributor for the client consistently across sheets rather than relying
 * on each member to undersell or overclaim themselves.
 *
 * Admin may also override `price`/`timeline` (via `approvedPrice` /
 * `approvedTimeline`) to scrub any direct-contact info the member included
 * inline. `null` overlay values mean "send the raw value." PII scrubbing is
 * never a rejection reason — admins just remove it in place.
 *
 * A sheet is only shown to the client once `approvedAt` is set.
 */
export interface QuoteSheet {
  id: string;
  projectId: string; // FK to Project (the RFP)
  userId: string; // FK to User (the contributor)

  // Member-submitted
  price: string; // free-form, allows "TBD", ranges, "$25,000 fixed"
  timeline: string; // free-form, e.g. "8 weeks" or "6–10 weeks"
  workSamples: QuoteSheetSample[];
  /**
   * Internal note from member to admin — context the client should NOT see
   * (e.g. "I know the lead from a past gig at, can fast-track intro").
   */
  memberNote: string | null;
  createdAt: string;

  // Admin review layer
  approvedAt: string | null;
  /** PII-scrubbed overrides for member-submitted fields. Null = send raw. */
  approvedPrice: string | null;
  approvedTimeline: string | null;
  /**
   * Admin-authored positioning narratives. Optional — if an admin approves a
   * sheet without filling these, the client simply sees no strengths/
   * weaknesses block. Members never write here.
   */
  strengths: string | null;
  weaknesses: string | null;
  rejectedAt: string | null;
  rejectionNote: string | null;
}

/**
 * Returns the version of a quote sheet that should be sent to the client.
 * Returns null if the sheet has not been admin-approved.
 */
export function clientQuoteView(sheet: QuoteSheet): {
  id: string;
  projectId: string;
  userId: string;
  price: string;
  timeline: string;
  strengths: string | null;
  weaknesses: string | null;
  workSamples: QuoteSheetSample[];
  approvedAt: string;
} | null {
  if (!sheet.approvedAt) return null;
  return {
    id: sheet.id,
    projectId: sheet.projectId,
    userId: sheet.userId,
    price: sheet.approvedPrice ?? sheet.price,
    timeline: sheet.approvedTimeline ?? sheet.timeline,
    strengths: sheet.strengths,
    weaknesses: sheet.weaknesses,
    workSamples: sheet.workSamples,
    approvedAt: sheet.approvedAt,
  };
}

export interface MembershipApplication {
  id: string;
  userId: string;
  requestedTier: Exclude<MembershipTier, "viewer">;
  currentTier: MembershipTier;
  status: "pending" | "approved" | "rejected";
  applicationData: Record<string, unknown>;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

/**
 * Compensation-stage classification for a token transaction. Surfaces
 * the conditioning of the comp structure on the talent's own wallet:
 *
 *   base            : Released as base portion (guaranteed floor).
 *   bonus_released  : Released as performance bonus (gate cleared).
 *   bonus_withheld  : Bonus was reclaimed when gate failed; entry shows
 *                    notional amount and the reason so conditioning is
 *                    visible to talent (transparency over silent
 *                    withholding).
 *   null            : Pre-comp-structure transaction OR transaction kind
 *                    where base/bonus doesn't apply (referrals,
 *                    governance, admin grants).
 */
export type TokenTransactionCompStage =
  | "base"
  | "bonus_released"
  | "bonus_withheld";

export const COMP_STAGE_LABELS: Record<TokenTransactionCompStage, string> = {
  base: "Base",
  bonus_released: "Bonus released",
  bonus_withheld: "Bonus withheld",
};

export interface TokenTransaction {
  id: string;
  userId: string;
  amount: string; // numeric(18,8)
  type:
    | "project_completion"
    | "referral"
    | "collaboration"
    | "governance"
    | "admin_grant";
  projectId: string | null;
  description: string | null;
  transactionHash: string | null;
  /**
   * Conditioning visibility — when set, the wallet UI surfaces the
   * comp-stage so talent sees base vs bonus distinctly. Null for
   * legacy / non-engagement transactions.
   */
  compStage: TokenTransactionCompStage | null;
  /** Admin-supplied reason when compStage === "bonus_withheld". */
  withholdReason: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/*  External partners                                                  */
/*                                                                     */
/*  Three distinct partnership tiers, each rendered as its own section */
/*  on /partners. Source of truth is `mock-data/partners.ts` until a   */
/*  Payload collection lands.                                          */
/* ------------------------------------------------------------------ */

export interface ServicePartner {
  id: string;
  name: string;
  /** What they bring to FM engagements. */
  capabilities: string[];
  /**
   * Bare partner site (internal reference only — NOT rendered on the
   * public partners page). Public links go through `affiliateUrl` so
   * the cooperative captures attribution.
   */
  websiteUrl: string | null;
  /**
   * FM-controlled affiliate / referral / tracked URL. Rendered on the
   * public partners page when set. Drop a UTM-tagged or ref-coded link
   * here to get attribution credit on the click-through.
   */
  affiliateUrl: string | null;
  /** Which FM pillar this partner most aligns with. STEM / Creative Media / Professional Services. */
  pillarHint: Industry | null;
  /** Has FM and this org actually shipped together. */
  shippedTogether: boolean;
}

export interface EcosystemPartner {
  id: string;
  name: string;
  /** One-line role in the FM ecosystem. */
  role: string;
  /** Internal reference — not rendered. See `affiliateUrl`. */
  websiteUrl: string | null;
  /** FM-controlled affiliate link. Rendered when set. */
  affiliateUrl: string | null;
}

export interface ProductAffiliate {
  id: string;
  name: string;
  /** Internal reference — not rendered. See `affiliateUrl`. */
  websiteUrl: string | null;
  /** FM-controlled affiliate link. Rendered when set. */
  affiliateUrl: string | null;
}

/**
 * Referral attribution ledger for the /partners page relationships.
 *
 * When a cooperative member (or admin) refers an external lead to
 * a SaaS Partner or Product Affiliate, this ledger tracks the
 * referral through its lifecycle: pending → converted (with
 * dollars) or declined (with reason). The referrer earns their
 * kick when a partner-generated deal closes; that credit flows
 * into the split engine as a contract_intake referral (see
 * previewConsultationConversionSplit in contract-splits.ts).
 *
 * Provides two things:
 *   1. Revenue attribution — the coop knows which partner
 *      relationships actually produced revenue, so partnership
 *      decisions can be data-driven not vibe-driven.
 *   2. Referrer credit — the member who made the intro gets
 *      structural credit (referral kick + $BUILD voucher) when
 *      the deal closes.
 */
export type PartnerReferralKind = "saas_partner" | "product_affiliate";

export const PARTNER_REFERRAL_KIND_LABELS: Record<PartnerReferralKind, string> = {
  saas_partner: "SaaS Partner",
  product_affiliate: "Product Affiliate",
};

export type PartnerReferralStatus =
  | "pending"
  | "converted"
  | "declined"
  | "expired";

export const PARTNER_REFERRAL_STATUS_LABELS: Record<
  PartnerReferralStatus,
  string
> = {
  pending: "Pending — waiting on partner outcome",
  converted: "Converted — deal closed, revshare due",
  declined: "Declined — lead didn't convert",
  expired: "Expired — followup window closed",
};

export interface PartnerReferral {
  id: string;
  /** ecosystemPartner.id or productAffiliate.id, depending on kind. */
  partnerId: string;
  partnerKind: PartnerReferralKind;
  /** FM member (or admin) who made the referral. */
  referrerUserId: string;
  /** External lead contact — the person referred TO the partner. */
  leadContactName: string;
  leadContactEmail: string;
  /** Optional company context on the lead. */
  leadCompany: string | null;
  /** Free-form context — what admin should know about the lead. */
  notes: string | null;
  status: PartnerReferralStatus;
  /** Dollar amount attributed to this conversion by the partner.
   *  Populated when status flips to "converted". Null otherwise. */
  convertedAmountUsd: string | null;
  /** Portion of the conversion that flows back to FM per the
   *  partner's revshare agreement. Populated with converted. */
  revshareEarnedUsd: string | null;
  convertedAt: string | null;
  /** Optional decline reason (partner-provided or admin-observed). */
  declineReason: string | null;
  declinedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

// ──────────────────────────────────────────────────────────────────────
//  AR / AP layer (Phase 1.5 revised — Mercury-default, Stripe opt-in)
// ──────────────────────────────────────────────────────────────────────

/**
 * Payment rails the platform tracks. Mercury is the default for ACH and
 * wires (we mark received once Mercury's UI confirms the funds landed);
 * `cc_stripe` is the opt-in path that triggers a processor-fee markup;
 * `check` and `other` are escape hatches for one-off engagements where the
 * client insists on a specific arrangement.
 */
export type PaymentMethod =
  | "ach_mercury"
  | "wire_mercury"
  | "cc_stripe"
  | "check"
  | "other";

/**
 * The instrument, not the institution (2026-11-03).
 *
 * These read "ACH (Mercury)" and "Wire (Mercury)" and so named a bank
 * on every invoice regardless of where the money was actually going.
 * Which account receives it is invoices.remit_account_id now, and that
 * is the field the client-facing page reads. A label that also names a
 * bank is the same one-field-two-meanings failure as
 * external_reference before 0041.
 *
 * Stripe stays named because it is the processor for a card payment,
 * not our bank.
 *
 * The enum VALUES still say ach_mercury and wire_mercury. Renaming
 * them means a migration plus a data rewrite on live rows, and the
 * label is what anybody actually reads, so that is deferred rather
 * than bundled into a copy fix.
 */
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  ach_mercury: "ACH",
  wire_mercury: "Wire",
  cc_stripe: "Credit card (Stripe)",
  check: "Check",
  other: "Other",
};

/**
 * Lifecycle for AR (an invoice). `issued` and `partially_received` exist
 * because real engagements often pay on milestones — we want to credit the
 * cooperative for what's landed without pretending the whole invoice is
 * paid. `void` covers cancellations after issue.
 */
export type InvoiceStatus =
  | "draft"
  | "issued"
  | "partially_received"
  | "received"
  | "void";

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: "Draft",
  issued: "Issued",
  partially_received: "Partially received",
  received: "Received",
  void: "Void",
};

export interface InvoiceLineItem {
  /** Stable ID so admin edits can target a specific row. */
  id: string;
  description: string;
  /** numeric(12,2) — kept as string to match Drizzle's numeric serialization. */
  amount: string;
  /**
   * True when the line is generated by the processing-fee calculator.
   * Used to lock the row in the UI (admins shouldn't edit it directly —
   * the calculator owns that math) and to surface it as the cause of the
   * markup to the client.
   */
  isProcessingFee?: boolean;

  /* ── Billed work ────────────────────────────────────────────────
   *
   * WHY (2026-10-27)
   *
   * An invoice line was a sentence and a number: "Ozy Design Services
   * $65/hr" typed by hand into a description, with the total typed
   * separately beside it. Nothing connected either to the rate the
   * client actually agreed to, nothing recorded how many hours were
   * behind the figure, and a reduced price left no trace that a
   * reduction had happened at all.
   *
   * Jamar: "keep the record uniform from end to end with a record of
   * any discounts that can be assessed or justified at a later date."
   *
   * So a line now carries its own arithmetic. `amount` stays the
   * authority for every existing reader and is computed from these
   * rather than typed, which keeps old invoices valid: a line with
   * none of these fields is a free-text line and still renders.
   * ───────────────────────────────────────────────────────────── */

  /** The Builder this line bills for. Null for a non-labour line. */
  builderUserId?: string | null;
  /**
   * The client-facing rate on the contract, copied onto the line when
   * it was written.
   *
   * Copied, not looked up. The contract can be amended later and this
   * invoice must keep saying what was true when it was issued, which
   * is the same reason a quote freezes its proposed builders.
   */
  contractRate?: string | null;
  /** What is actually being billed per unit. Defaults to contractRate. */
  unitPrice?: string | null;
  /** Hours, days, deliverables. */
  units?: string | null;
  unitLabel?: string | null;
  /** numeric(12,2). Taken off the line after unitPrice x units. */
  discount?: string | null;
  /**
   * Why the discount was given.
   *
   * Required whenever anything is taken off, because the entire point
   * of recording a discount is being able to justify it a year later,
   * and a number with no reason beside it cannot be justified or
   * assessed. A goodwill write-off and a correction of an overbill
   * look identical once they are both just a smaller total.
   */
  discountReason?: string | null;

  /* ── Hours recorded after payment ──────────────────────────────
   *
   * WHY (2026-12-13, docs/handoff-settlement-money.md, decision 3)
   *
   * A paid client line that names no Builder (a free-text line, the
   * "Contributor billing" line the generator writes, a retroactive
   * receipt) refuses the hourly margin, and a received invoice's lines
   * cannot be edited, so the refusal had no fix. Jamar: "a refusal is
   * a row an admin can see and fix", and "an edited line should be
   * visible as edited".
   *
   * So an admin can record, after payment, whose hours a line billed
   * or that it bills none. `amount` is never touched; only the fields
   * that say what the amount was for. These two say who did it and
   * when, and the ledger shows them.
   * ───────────────────────────────────────────────────────────── */

  /** When an admin recorded this line's hours (or none) after payment. */
  hoursAttributedAt?: string | null;
  /** Who did. */
  hoursAttributedBy?: string | null;
  /** True for a line that bills no hours (a fee, materials). Not counted as hours. */
  notHours?: boolean;
}

/**
 * What one Builder on a contract is billed to the client at.
 *
 * Declared here rather than beside contractRatesForProject, which
 * resolves it, because the invoice line form needs the shape and
 * check-client-boundary is right to refuse a "use client" file that
 * imports anything reaching src/db/client.ts — a type-only import is
 * invisible to a static scan, and the one time it is not type-only is
 * the time the build breaks on `pg` in the browser bundle.
 */
export interface ContractRate {
  userId: string;
  /** numeric(12,2) as a string, or null when the terms are negotiable. */
  rate: string | null;
  basis: "hourly" | "fixed" | "negotiable";
  /** What a unit means on this line, for the invoice form. */
  unitLabel: string;
  /** Where the number came from, so the form can say so. */
  source: "quote" | "engagement";
}

/**
 * The arithmetic of one billed line, in one place.
 *
 * Exported and used by both the admin form and the server action, so
 * the number on screen and the number written to the database cannot
 * disagree. Returns strings at numeric(12,2) precision.
 */
export function invoiceLineTotals(input: {
  unitPrice?: string | number | null;
  units?: string | number | null;
  discount?: string | number | null;
}): { gross: number; discount: number; final: number } {
  const num = (v: string | number | null | undefined) => {
    const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[$,\s]/g, ""));
    return Number.isFinite(n) ? n : 0;
  };
  const gross = Math.round(num(input.unitPrice) * num(input.units) * 100) / 100;
  // A discount cannot exceed the line. Clamping rather than erroring,
  // because this also runs on every keystroke in the form and a
  // half-typed number should not throw.
  const discount = Math.min(Math.max(num(input.discount), 0), gross);
  return { gross, discount, final: Math.round((gross - discount) * 100) / 100 };
}

/**
 * Direction of an Invoice/Receipt row. Discriminator that shapes
 * which fields are populated + who the payout gate reads for.
 *
 *  - talent_to_coop:     internal — a contributor bills the coop for
 *                        their work on a deal. Feeds the contributor
 *                        pool at settlement. Multiple per contract
 *                        (one per contributor, per billing cycle).
 *  - coop_to_client:     external — the coop bills the client for the
 *                        aggregated engagement. sourceInvoiceIds
 *                        references the internal invoices it rolls
 *                        up. This is the existing external-facing
 *                        invoice shape (Mercury / Stripe / etc).
 *  - marketplace_receipt: attached to a marketplace order — the
 *                        receipt IS the transaction record. No
 *                        separate invoice step (POS pattern).
 *  - retroactive_receipt: attached after the fact to close an audit
 *                        loop where the invoice process was skipped.
 *                        Rare-path rectification escape hatch.
 */
export type InvoiceDirection =
  | "talent_to_coop"
  | "coop_to_client"
  | "marketplace_receipt"
  | "retroactive_receipt";

export const INVOICE_DIRECTION_LABELS: Record<InvoiceDirection, string> = {
  talent_to_coop: "Talent → Coop (internal)",
  coop_to_client: "Coop → Client (external)",
  marketplace_receipt: "Marketplace receipt",
  retroactive_receipt: "Retroactive receipt",
};

export type InvoiceDocumentKind = "invoice" | "receipt";

export const INVOICE_DOCUMENT_KIND_LABELS: Record<InvoiceDocumentKind, string> = {
  invoice: "Invoice",
  receipt: "Receipt",
};

/**
 * Sentinel recipient id for internal invoices — talent invoicing
 * "the cooperative" as a whole. Distinguishable from user ids
 * because no user carries this string.
 */
export const COOP_RECIPIENT_ID = "coop_cooperative";

/**
 * Invoice/Receipt document. Single primitive covering four flows,
 * discriminated by `direction`. The payout engine reads this to
 * authorize settlements — no distribution fires without a linked
 * invoice or receipt.
 *
 * External flow (coop_to_client) — original shape:
 *   1. Admin issues the external invoice by aggregating approved
 *      internal invoices (sourceInvoiceIds). Total is grossed up
 *      from the internal sum by / 0.85 so the 15% network fee
 *      lands on top.
 *   2. Client pays. Payment flips status → `received`.
 *   3. Settlement engine fires the 85/12/1.5/1.5 split against the
 *      received amount.
 *
 * Internal flow (talent_to_coop):
 *   1. Contributor drafts against a project — line items, rate,
 *      hours or deliverable-based amount. status = "draft".
 *   2. Contributor submits → status = "issued". Coop admin reviews.
 *   3. Admin approves → status = "received". The amount now feeds
 *      the contributor pool at that project's settlement.
 *   4. Approved internal invoices become sourceInvoiceIds when the
 *      admin generates the external invoice.
 *
 * Receipt flows (marketplace_receipt, retroactive_receipt):
 *   - Born already at status = "received". They document a completed
 *     transaction rather than requesting one.
 *   - Marketplace: sourceRefId = order id. Auto-generated on order
 *     placement + payment.
 *   - Retroactive: sourceRefId = project id. Admin-created to close
 *     an audit gap when the invoice process was skipped.
 *
 * Field applicability by direction:
 *   - clientToken, paymentMethod, acceptsCard, mercuryReference,
 *     stripePaymentIntentId, processingFee — only populated on
 *     coop_to_client (external). Null for internal / receipts.
 *   - contractId — populated for talent_to_coop, coop_to_client, and
 *     retroactive_receipt. Null for marketplace_receipt.
 *   - sourceRefId — populated for marketplace_receipt (order id) and
 *     retroactive_receipt (project id when applicable). Null otherwise.
 *   - sourceInvoiceIds — only populated for coop_to_client (references
 *     the talent_to_coop invoices it aggregates).
 */
/**
 * Where the money actually moved, as opposed to paymentMethod, which
 * names the instrument. Mirrors the invoices.payment_rail enum.
 */
export type PaymentRail =
  | "mercury"
  | "found"
  | "check"
  | "zelle"
  | "stripe"
  | "other";

/** The rails, as a value, so a form post can be validated against it. */
export const PAYMENT_RAILS = [
  "mercury",
  "found",
  "check",
  "zelle",
  "stripe",
  "other",
] as const satisfies readonly PaymentRail[];

export interface Invoice {
  id: string;
  /** Discriminator — see InvoiceDirection docblock. */
  direction: InvoiceDirection;
  /** "invoice" or "receipt". Derived from direction but stored
   *  explicitly so filters + display can key off it without a
   *  discriminator switch. */
  documentKind: InvoiceDocumentKind;
  /** Contract/project id. Null for marketplace_receipt only. */
  contractId: string | null;
  /** Opaque source id for receipt flows (order id or project id
   *  when the invoice flow was skipped). Null otherwise. */
  sourceRefId: string | null;
  /** For coop_to_client external invoices: the talent_to_coop
   *  invoice ids this external rolls up. Null for other directions. */
  sourceInvoiceIds: string[] | null;
  /** Who issued this document. Talent user id for talent_to_coop;
   *  admin user id for coop_to_client / retroactive_receipt; the
   *  seller user id for marketplace_receipt. */
  issuerId: string;
  /** Who it's addressed to. COOP_RECIPIENT_ID for talent_to_coop;
   *  client synthetic id for coop_to_client (buyer or client
   *  contact); the buyer user id for marketplace_receipt. */
  recipientId: string;
  /** Friendly document number — e.g. "FM-2026-0042" for external,
   *  "FM-TALENT-2026-0042" for internal, "FM-RCPT-2026-0042" for
   *  receipts. Unique across all directions. */
  number: string;
  /** Magic-link token for coop_to_client client-facing view. Null
   *  for other directions (internal + receipts don't need a
   *  tokenized surface). */
  clientToken: string | null;
  status: InvoiceStatus;
  /** Default rail for external invoices. Null for other directions. */
  paymentMethod: PaymentMethod | null;
  /**
   * External flow only — admin has opted this invoice into CC
   * payment (drives the processing-fee gross-up). Null / false for
   * internal + receipts.
   */
  acceptsCard: boolean;
  lineItems: InvoiceLineItem[];
  /** numeric(12,2) — sum of non-processing-fee line items. */
  subtotal: string;
  /** numeric(12,2) — sum of processing-fee line items (0 unless acceptsCard). */
  processingFee: string;
  /** numeric(12,2) — subtotal + processingFee. */
  total: string;
  issuedAt: string | null; // null when status="draft"
  dueAt: string | null;
  paidAt: string | null;
  /** numeric(12,2) — total received so far across one or more payments. */
  paidAmount: string;
  /**
   * Legacy. Only written when the rail actually was Mercury and a real
   * reference was entered. Read externalReference instead: this column
   * used to be filled with a generated `merc_*` id whenever the admin
   * left the field blank, so historic values cannot be trusted.
   */
  mercuryReference: string | null;
  /**
   * Which rail the client paid on — found, mercury, check, zelle,
   * stripe, other. Named rather than assumed: the real invoices come
   * out of Found and the app had never heard of it.
   */
  paymentRail: PaymentRail | null;
  /**
   * The payment's own reference on that rail, or null. Nullable on
   * purpose: an unreferenced payment should look unreferenced rather
   * than carry an id that points at nothing.
   */
  externalReference: string | null;
  /**
   * The number on the document the client actually received. Found
   * issues it; `number` above is FM's own and is minted by this app.
   * Kept separate from externalReference, which is the PAYMENT
   * reference, so neither field has to carry two meanings.
   */
  /**
   * Which configured account this invoice is payable into. An id like
   * "found" or "mercury"; coordinates live in REMIT_ACCOUNTS, never
   * on this record.
   */
  remitAccountId: string | null;
  sourceDocumentNumber: string | null;
  /** Filename of the attached real invoice, or null if none. */
  sourceDocumentName: string | null;
  sourceDocumentSize: number | null;
  /** Stripe Payment Intent ID once funds land via CC. Null on Mercury. */
  stripePaymentIntentId: string | null;
  notes: string | null;
  /**
   * Documenso envelope id if this document was routed through Documenso
   * for signature capture. Retroactive receipts are the primary case;
   * external client invoices could layer on later. Null when no
   * signature workflow was ever started for this row.
   */
  documensoEnvelopeId: string | null;
  /**
   * Current signature-workflow state — null when no signature was ever
   * requested. See SignatureStatus for the state machine. Populated by
   * the send-for-signature action and advanced by the Documenso webhook.
   */
  signatureStatus: SignatureStatus | null;
  /** ISO timestamp when signatureStatus first flipped to "completed". */
  signatureCompletedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Returns the version of an Invoice safe to show on a client magic-link
 * view. Strips internal admin notes and Documenso envelope handles
 * (the signing link is dispatched by Documenso itself; the FM client
 * surface never surfaces the internal envelope id).
 */
export function clientInvoiceView(
  invoice: Invoice,
): Omit<
  Invoice,
  | "notes"
  | "documensoEnvelopeId"
  | "signatureStatus"
  | "signatureCompletedAt"
> {
  return {
    id: invoice.id,
    direction: invoice.direction,
    documentKind: invoice.documentKind,
    contractId: invoice.contractId,
    sourceRefId: invoice.sourceRefId,
    sourceInvoiceIds: invoice.sourceInvoiceIds,
    issuerId: invoice.issuerId,
    recipientId: invoice.recipientId,
    number: invoice.number,
    clientToken: invoice.clientToken,
    status: invoice.status,
    paymentMethod: invoice.paymentMethod,
    acceptsCard: invoice.acceptsCard,
    lineItems: invoice.lineItems,
    subtotal: invoice.subtotal,
    processingFee: invoice.processingFee,
    total: invoice.total,
    issuedAt: invoice.issuedAt,
    dueAt: invoice.dueAt,
    paidAt: invoice.paidAt,
    paidAmount: invoice.paidAmount,
    mercuryReference: invoice.mercuryReference,
    paymentRail: invoice.paymentRail,
    externalReference: invoice.externalReference,
    remitAccountId: invoice.remitAccountId,
    sourceDocumentNumber: invoice.sourceDocumentNumber,
    sourceDocumentName: invoice.sourceDocumentName,
    sourceDocumentSize: invoice.sourceDocumentSize,
    stripePaymentIntentId: invoice.stripePaymentIntentId,
    createdAt: invoice.createdAt,
    updatedAt: invoice.updatedAt,
  };
}

// ──────────────────────────────────────────────────────────────────────
//  Marketplace (Phase 2.1 sandbox preview)
//
//  Vetted contributors list products across five categories. Category
//  subdomains (men.build.store, saas.build.store, energy.build.store,
//  etc.) are all filtered views of the same products table. Checkout
//  will route through Stripe Connect with the 15% house cut as the
//  application fee when real services are wired — for now we render the
//  browse and seller-vetting surfaces against MOCK_PRODUCTS.
// ──────────────────────────────────────────────────────────────────────

export type MarketplaceCategory =
  | "goods"
  | "saas"
  | "energy"
  | "creative-services"
  | "clothing";

export const MARKETPLACE_CATEGORY_LABELS: Record<MarketplaceCategory, string> = {
  goods: "Goods",
  saas: "SaaS",
  energy: "Energy",
  "creative-services": "Creative services",
  clothing: "Clothing",
};

/** Maps each category to its planned subdomain for Phase 2.1. */
export const MARKETPLACE_SUBDOMAINS: Record<MarketplaceCategory, string> = {
  goods: "goods.build.store",
  saas: "saas.build.store",
  energy: "energy.build.store",
  "creative-services": "studio.build.store",
  clothing: "wear.build.store",
};

/* ------------------------------------------------------------------ */
/*  StoreCategory — user-facing browse taxonomy                        */
/*                                                                     */
/*  CMS-editable taxonomy distinct from `MarketplaceCategory` (which   */
/*  stays as internal routing metadata for subdomains).                */
/*                                                                     */
/*  Surfaces:                                                          */
/*    - Hover dropdown on the Store nav link (categories listed in     */
/*      `displayOrder`, only `isActive` shown).                        */
/*    - Filter chips on /store.                                        */
/*    - Per-category landing at /store?category=<slug>.                */
/*    - Admin CRUD at /admin/categories.                               */
/*                                                                     */
/*  Products carry `categorySlugs: string[]` so a single product can   */
/*  land under multiple browse categories (a guitar amp can sit in     */
/*  both "Hardware" and "Music"). Products keep their `category:       */
/*  MarketplaceCategory` for subdomain routing.                        */
/*                                                                     */
/*  REPLACE WITH: a Payload collection or a `store_categories` Drizzle */
/*  table when CMS lands. The shape on the wire stays the same — admin */
/*  CRUD migrates to Payload's admin UI, this app reads via the same   */
/*  helper functions.                                                  */
/* ------------------------------------------------------------------ */
export interface StoreCategory {
  id: string;
  /** URL-safe slug, e.g. "hardware". Used in /store?category=<slug>. */
  slug: string;
  /** Display name for the dropdown and chip, e.g. "Hardware". */
  name: string;
  /** Optional one-line description, surfaced on the per-category page. */
  description: string | null;
  /** Lower number renders earlier in the dropdown. */
  displayOrder: number;
  /** CMS toggle. Inactive categories don't render; their products still exist. */
  isActive: boolean;
  /**
   * Optional internal hint about which `MarketplaceCategory` (subdomain
   * vertical) this browse-category belongs to in production. Doesn't
   * filter products — products carry their own subdomain `category`.
   * Just helps admin reason about overlap.
   */
  vertical: MarketplaceCategory | null;
  createdAt: string;
  updatedAt: string;
}

export type ProductStatus =
  | "draft"
  | "pending_review"
  | "active"
  | "archived"
  | "rejected";

export const PRODUCT_STATUS_LABELS: Record<ProductStatus, string> = {
  draft: "Draft",
  pending_review: "Pending review",
  active: "Active",
  archived: "Archived",
  rejected: "Rejected",
};

export interface Product {
  id: string;
  sellerId: string; // User.id
  category: MarketplaceCategory;
  title: string;
  description: string;
  /** numeric(12,2) — stored as string to match Drizzle pattern. */
  price: string;
  currency: "USD";
  /** Null for services + pure-digital. Non-null for physical inventory. */
  inventoryCount: number | null;
  imageUrls: string[];
  tags: string[];
  /**
   * Browse-category slugs (StoreCategory.slug) the product appears under
   * on the user-facing store. Distinct from `category` (the internal
   * subdomain vertical). A product may belong to multiple browse
   * categories — e.g. a guitar amp under both "Hardware" and "Music".
   * Empty array = uncategorized; admin should fix.
   */
  categorySlugs: string[];
  status: ProductStatus;
  /** Admin note on rejection or pending review. Not shown to public. */
  adminNote: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Seller vetting application. Admin approves before the member can list
 * product in the requested categories. Stored separately from User so
 * the audit trail is append-only and so a member can apply for multiple
 * categories over time.
 */
export type SellerApplicationStatus = "pending" | "approved" | "rejected";

export const SELLER_APPLICATION_STATUS_LABELS: Record<
  SellerApplicationStatus,
  string
> = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
};

export interface SellerApplication {
  id: string;
  userId: string;
  requestedCategories: MarketplaceCategory[];
  pitch: string;
  status: SellerApplicationStatus;
  reviewedBy: string | null; // admin User.id
  reviewedAt: string | null;
  adminNote: string | null;
  createdAt: string;
}

// ──────────────────────────────────────────────────────────────────────
//  Whitelist (Phase 2.3 pre-launch sandbox)
//
//  Workers' cooperative posture: ACCESS IS NOT FOR SALE. Membership
//  and tier standing are exclusively earned (invitation, vetting,
//  contribution). The exclusivity is part of the value.
//
//  WhitelistTier rows in this module exist for two non-access purposes:
//
//   1. `isDonation: true`  → optional financial support of the
//      cooperative. Does NOT grant access, perks, or standing. 100% of
//      the donation routes to operating costs, the Liquidity Pool, and
//      the Treasury — no individual contributor share. We surface this
//      so people who want to back the work can, without compromising
//      the earned-access principle.
//
//   2. `isConsultation: true` → an external client booking a scoping
//      call for custom work. This is normal contract intake, not
//      access purchase.
//
//  Donations and consultations both run cash (Stripe) and crypto
//  (on-chain USDC) rails. The donation split bypasses the contributor
//  pool entirely — see whitelist-splits.ts.
// ──────────────────────────────────────────────────────────────────────

export type WhitelistRail = "cash" | "crypto";

export const WHITELIST_RAIL_LABELS: Record<WhitelistRail, string> = {
  cash: "Cash (USD · Stripe)",
  crypto: "Crypto (USDC · wallet)",
};

/**
 * Whitelist tier configuration. Two non-access shapes:
 *
 *   - `isDonation: true`     — optional financial support of the
 *     cooperative. Buyer gets a thank-you and a transparent breakdown
 *     of where the money lands. Does NOT grant access, perks, or
 *     standing. Donations bypass the contributor pool entirely.
 *
 *   - `isConsultation: true` — external client booking a scoping call
 *     for custom work. $0, routes to an intake form, becomes a normal
 *     contract intake.
 *
 * One row should set exactly one of these flags. Setting neither (or
 * both) is a config error — the page will render the row in the
 * donation lane with a warning in dev.
 */
export interface WhitelistTier {
  id: string;
  slug: string;
  name: string;
  blurb: string;
  /** numeric(12,2) — stored as string. $0 for consultation tiers. */
  priceUsd: string;
  /** Total seats available. Null = unlimited (donation/consultation). */
  seatCap: number | null;
  /** Donation count or consultation request count — admin increments. */
  seatsClaimed: number;
  /** Accent color on the card + CTA. */
  accent: string;
  /**
   * Donation tier — voluntary support, no access perks. The split
   * engine (whitelist-splits.ts) routes 100% to ops/LP/Treasury with
   * no individual contributor share.
   */
  isDonation: boolean;
  /** Consultation tier routes to a scoping intake instead of checkout. */
  isConsultation: boolean;
  /**
   * Human-readable lines rendered as bullets. For donations these
   * describe where the money goes (NOT perks granted).
   */
  perks: string[];
  /** Open for contributions right now? Admin can flip. */
  active: boolean;
}

export type WhitelistPurchaseStatus =
  | "initiated"
  | "paid"
  | "split_distributed"
  | "refunded"
  | "failed";

export const WHITELIST_PURCHASE_STATUS_LABELS: Record<
  WhitelistPurchaseStatus,
  string
> = {
  initiated: "Initiated",
  paid: "Paid",
  split_distributed: "Split distributed",
  refunded: "Refunded",
  failed: "Failed",
};

/**
 * A single whitelist purchase. When paid, the split engine writes the
 * same contributor/admin/reserve rows we use on contract settlement:
 *   - contributor pool (85%) — routes to the deal owner who closed it
 *     (referrer or sales lead).
 *   - admin pool (12%) — operating share for the cooperative.
 *   - reserve pool (3%) — 50/50 Treasury + Liquidity Pool (non-negotiable).
 *
 * Cash purchases use Stripe payment intents; crypto purchases use an
 * on-chain tx hash on a USDC payment to the cooperative treasury
 * wallet. Either way, the split automation is identical.
 */
export interface WhitelistPurchase {
  id: string;
  tierId: string; // WhitelistTier.id
  buyerId: string | null; // User.id once a member claims; null before signup
  buyerEmail: string;
  buyerName: string;
  rail: WhitelistRail;
  /**
   * numeric(12,2) — donor-intended amount (matches the tier price).
   * The donation split engine (60/20/20) runs against THIS, never
   * against `amountUsd + processingFee`. Crypto donors pay this
   * exactly; cash (Stripe) donors pay `amountUsd + processingFee` so
   * the cooperative still routes the full amount.
   */
  amountUsd: string;
  /**
   * numeric(12,2) — Stripe markup added on cash rail to keep the
   * donation whole after Stripe's 2.9% + $0.30. "0.00" for crypto.
   * See `lib/payments-fees.ts`.
   */
  processingFee: string;
  /** Stripe payment intent ID, null for crypto. */
  stripePaymentIntentId: string | null;
  /** On-chain tx hash (USDC transfer), null for cash. */
  cryptoTxHash: string | null;
  /** Deal owner / referrer — gets the 85% contributor split. */
  referrerId: string | null;
  status: WhitelistPurchaseStatus;
  createdAt: string;
  paidAt: string | null;
  splitDistributedAt: string | null;
}

/**
 * Consultation intake — "book a scoping call for a custom build."
 * Admin triages in the whitelist queue, routes qualifying requests to
 * a quote sheet or project kickoff.
 */
export type ConsultationStatus =
  | "new"
  | "scheduled"
  | "quoted"
  | "won"
  | "declined";

export const CONSULTATION_STATUS_LABELS: Record<ConsultationStatus, string> = {
  new: "New",
  scheduled: "Scheduled",
  quoted: "Quoted",
  won: "Won",
  declined: "Declined",
};

export interface ConsultationRequest {
  id: string;
  tierId: string;
  contactName: string;
  contactEmail: string;
  company: string | null;
  /**
   * Short-form buckets. Drives initial triage (who on the cooperative
   * side picks this up).
   */
  scopeBuckets: Industry[];
  briefing: string;
  /** Estimated budget range (free-text). Optional. */
  budgetHint: string | null;
  status: ConsultationStatus;
  assignedTo: string | null; // admin User.id
  adminNote: string | null;
  createdAt: string;
}

// ──────────────────────────────────────────────────────────────────────
//  Mux content locker (Phase 2.2)
//
//  Members upload long-form work — case-study videos, performance reels,
//  process recordings, audio drops — that the cooperative gates by tier.
//  In production a real upload flow signs into Mux and returns a
//  playback ID; in the sandbox we let admins paste a URL placeholder
//  and the moderation queue is a status workflow over MOCK_MEDIA_ASSETS.
//
//  REPLACE WITH: a `media_assets` Postgres table + Mux upload pipeline.
//  Shapes here mirror what we'd query out of the future Drizzle schema.
// ──────────────────────────────────────────────────────────────────────

export type MediaAssetKind = "video" | "audio";

export const MEDIA_ASSET_KIND_LABELS: Record<MediaAssetKind, string> = {
  video: "Video",
  audio: "Audio",
};

/**
 * Tier gating for the content locker. We surface assets to the lowest
 * tier listed and up — i.e. an asset gated to "partner" is visible to
 * partners, members, and admins, but not prospects or signed-out viewers.
 * "viewer" = public clip (lives on the showcase too).
 */
export type MediaTierGate = MembershipTier;

export type MediaAssetStatus =
  | "draft"
  | "pending_review"
  | "published"
  | "rejected"
  | "archived";

export const MEDIA_ASSET_STATUS_LABELS: Record<MediaAssetStatus, string> = {
  draft: "Draft",
  pending_review: "Pending review",
  published: "Published",
  rejected: "Rejected",
  archived: "Archived",
};

export interface MediaAsset {
  id: string;
  uploaderId: string; // User.id
  kind: MediaAssetKind;
  title: string;
  description: string;
  /** Industry pillar the asset belongs to — drives showcase routing. */
  industry: Industry;
  /**
   * Tier gate. Most beta assets are partner+ to give Members & Partners
   * something to talk about; we'll publish trailers to viewers later.
   */
  tierGate: MediaTierGate;
  /**
   * In production: Mux playback ID. In sandbox: an arbitrary URL the
   * uploader pasted (YouTube, Vimeo, Mux, etc.). The locker player
   * treats the field as a tagged URL and renders accordingly.
   */
  playbackUrl: string;
  /** Optional poster / thumbnail. */
  posterUrl: string | null;
  /** Free-form duration label, e.g. "12:04" or "2 hr 14 min". */
  duration: string | null;
  status: MediaAssetStatus;
  /** Admin moderation note — visible to uploader on rejection. */
  adminNote: string | null;
  reviewedBy: string | null; // admin User.id
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Returns true if a viewer at `tier` can see an asset gated to `gate`.
 * Used by the locker page to filter what each tier sees.
 */
export function canViewMediaAsset(
  viewerTier: MembershipTier,
  gate: MediaTierGate,
): boolean {
  const order: MembershipTier[] = ["viewer", "partner", "member"];
  return order.indexOf(viewerTier) >= order.indexOf(gate);
}

// ──────────────────────────────────────────────────────────────────────
//  Marketplace orders + fulfillment (Phase 2.1 cont.)
//
//  A buyer purchases a Product, the order moves through fulfillment,
//  and the 85/12/3 split runs against the order subtotal at delivery
//  confirmation. Sandbox-only — real Stripe Connect plumbing is
//  Chibu-blocked. Shapes mirror the future Drizzle schema so the
//  swap-in is a one-liner.
// ──────────────────────────────────────────────────────────────────────

export type OrderStatus =
  | "placed"
  | "paid"
  | "fulfilling"
  | "shipped"
  | "delivered"
  | "cancelled"
  | "refunded";

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  placed: "Placed",
  paid: "Paid",
  fulfilling: "Fulfilling",
  shipped: "Shipped",
  delivered: "Delivered",
  cancelled: "Cancelled",
  refunded: "Refunded",
};

/**
 * Which transitions are valid from a given status. The seller dashboard
 * reads this to decide which buttons to render — no jumping from
 * "placed" straight to "delivered" without going through paid/shipped.
 */
export const ORDER_NEXT_STATUSES: Record<OrderStatus, OrderStatus[]> = {
  placed: ["paid", "cancelled"],
  paid: ["fulfilling", "cancelled", "refunded"],
  fulfilling: ["shipped", "delivered", "cancelled"],
  shipped: ["delivered", "refunded"],
  delivered: ["refunded"],
  cancelled: [],
  refunded: [],
};

export interface OrderLineItem {
  productId: string;
  /** Snapshot title at order time so future product edits don't rewrite history. */
  titleSnapshot: string;
  /** numeric(12,2) — snapshot price. */
  unitPrice: string;
  quantity: number;
  /** numeric(12,2) — unitPrice * quantity. */
  lineTotal: string;
}

export interface Order {
  id: string;
  /** Friendly number — "BS-ORD-2026-0042". */
  number: string;
  buyerId: string | null; // User.id; null for guest checkout
  buyerEmail: string;
  buyerName: string;
  sellerId: string; // User.id of the seller (for now: single-seller orders)
  category: MarketplaceCategory;
  status: OrderStatus;
  items: OrderLineItem[];
  /** numeric(12,2) — sum of lineTotal. Splits run against this. */
  subtotal: string;
  /** numeric(12,2) — house cut (15% of subtotal in production). */
  houseFee: string;
  /**
   * numeric(12,2) — Stripe markup added to the buyer's bill so the
   * cooperative nets the full subtotal after Stripe takes its cut.
   * See `lib/payments-fees.ts`. Always present; "0.00" if a future
   * non-card rail is wired in.
   */
  processingFee: string;
  /** numeric(12,2) — what the buyer paid (subtotal + processingFee). */
  total: string;
  /** Stripe payment intent — null in sandbox. */
  stripePaymentIntentId: string | null;
  /** Mailing address as a single block (sandbox). */
  shippingAddress: string | null;
  trackingNumber: string | null;
  /** Internal note from seller / admin. Not shown to buyer. */
  internalNote: string | null;
  placedAt: string;
  paidAt: string | null;
  shippedAt: string | null;
  deliveredAt: string | null;
  /** Set when the split engine has run against this order. */
  splitDistributedAt: string | null;
  /**
   * Deal-owning admin(s) for this order — receives the admin-pool
   * split at settlement (12% of subtotal). Empty array falls back
   * to distributing evenly across all platform admins so no order
   * settles with nobody in the admin pool. Populate at fulfillment
   * time (or seed from the seller's onboarding admin).
   */
  adminUserIds: string[];
}

// ──────────────────────────────────────────────────────────────────────
//  Walkthrough + in-app feedback (Phase 2.3 beta-prep)
//
//  The walkthrough is a per-tier guided tour that helps a beta member
//  hit every surface they'd otherwise miss. Progress is tracked per
//  user so they can resume mid-tour. Each step ends with a contextual
//  feedback prompt that lands in the same FeedbackEntry table the
//  admin slices in /admin/feedback.
//
//  REPLACE WITH: a `walkthrough_progress` + `feedback_entries` Postgres
//  table in Phase 1. Shapes here mirror the future Drizzle schema.
// ──────────────────────────────────────────────────────────────────────

/**
 * One step in a tier's walkthrough. `surface` is the URL the step
 * sends the member to (or showcases inline); `pillar` is optional —
 * if set, the step is tagged for that pillar's lens (e.g. an artist-
 * specific portfolio tip vs. a STEM-specific RFP tip).
 */
export interface WalkthroughStep {
  id: string;
  /** Order within the tier's walkthrough. Lower = earlier. */
  order: number;
  /**
   * Walkthrough lane. Membership tiers (prospect/partner/member) gate
   * by the user's `membershipTier`. The `"admin"` lane is orthogonal —
   * surfaced to anyone with `isAdmin`, regardless of their tier — and
   * renders in its own "Admin tour" section under the tier walkthrough
   * so admins see both their tier path and the admin-only surfaces.
   */
  tier: Exclude<MembershipTier, "viewer"> | "admin";
  /** Optional pillar lens — null = shown to all pillars in this tier. */
  pillar: Industry | null;
  title: string;
  /** Short body shown in the step card before they click through. */
  blurb: string;
  /** Where to send the member when they click "Take me there". */
  surface: string;
  /** Friendly label for `surface` (what the button shows). */
  surfaceLabel: string;
  /** What they should look for / try on that surface. 1–3 bullets. */
  whatToTry: string[];
  /**
   * Optional feedback prompt — if set, the step renders an inline
   * mini feedback form after the "I tried it" CTA. If null, no
   * feedback is solicited (intro/outro steps).
   */
  feedbackPrompt: string | null;
}

/**
 * Per-user progress through the walkthrough. One row per (user, step).
 * `completedAt` null = not yet done. The walkthrough surface filters
 * by tier and renders steps in `order`, marking completed ones with a
 * checkmark and resuming at the first incomplete step.
 */
export interface WalkthroughProgress {
  id: string;
  userId: string;
  stepId: string;
  completedAt: string;
}

/**
 * Sentiment buckets for a feedback entry. Three buckets keeps the
 * triage cheap; admins can add a free-text note for nuance.
 */
export type FeedbackSentiment = "positive" | "confused" | "blocker";

export const FEEDBACK_SENTIMENT_LABELS: Record<FeedbackSentiment, string> = {
  positive: "Positive",
  confused: "Confused / wants more",
  blocker: "Blocker / broken",
};

/**
 * One submitted feedback entry. Captured from contextual prompts on
 * member surfaces or from walkthrough step completions. `surface` is
 * the URL the member was on when they submitted; `pillar` and `tier`
 * are denormalized from the user at submit time so historical slice-
 * and-dice keeps working even if the user changes pillars later.
 */
export type FeedbackStatus = "new" | "triaged" | "resolved";

export const FEEDBACK_STATUS_LABELS: Record<FeedbackStatus, string> = {
  new: "New",
  triaged: "Triaged",
  resolved: "Resolved",
};

export interface FeedbackEntry {
  id: string;
  userId: string;
  /** URL/route the member was on. Drives the surface filter in admin. */
  surface: string;
  /** Friendly label for the surface (e.g. "Wallet"). */
  surfaceLabel: string;
  /** Optional walkthrough step this came from. Null = ad-hoc prompt. */
  walkthroughStepId: string | null;
  sentiment: FeedbackSentiment;
  note: string;
  /** Denormalized from the user at submit time. */
  pillar: Industry | null;
  tier: MembershipTier;
  status: FeedbackStatus;
  /** Admin reply / triage note. */
  adminNote: string | null;
  triagedBy: string | null; // admin User.id
  triagedAt: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/*  Project applications                                               */
/* ------------------------------------------------------------------ */

/**
 * Where a member's application to join an internal project sits.
 *
 *   - "pending"   → submitted, waiting on admin review
 *   - "approved"  → admin accepted; the user has been added to
 *     `Project.assignedMemberIds` and can pick up the work
 *   - "rejected"  → admin declined (with optional adminNote)
 *   - "withdrawn" → the applicant pulled the request before a decision
 *
 * Internal projects use this lane (no client, no quote sheet — just
 * "I can take this on, here's why"). External CONTRACT projects keep
 * using QuoteSheet on /contracts because the client needs structured
 * pricing + a vetting pass.
 */
export type ProjectApplicationStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "withdrawn";

export const PROJECT_APPLICATION_STATUS_LABELS: Record<
  ProjectApplicationStatus,
  string
> = {
  // Column values stay pending/approved/rejected — these are the labels
  // only. A contractor proposes and a team gets assembled from who is
  // available, so "Approved" framed it as a petition granted, which is
  // backwards for how the cooperative actually staffs work.
  pending: "Awaiting selection",
  approved: "Selected",
  rejected: "Not this round",
  withdrawn: "Withdrawn",
};

/**
 * One member's application to contribute on an internal project.
 *
 * `proposedRole` is a free-text label the applicant picks (e.g. "lead
 * designer", "back-end pair", "voice direction") — not constrained to
 * the AttributionRole enum because internal contributions don't yet
 * need ledger-grade categorization.
 *
 * `pitch` is the substantive ask: what the member would contribute,
 * relevant past work, time they can commit. Surfaced verbatim to
 * admins on the review queue.
 *
 * `hoursPerWeek` is a soft commitment number used by admins for
 * capacity planning — not enforced.
 *
 * REPLACE WITH: `project_applications` Drizzle table. Approve action
 * runs in a transaction with the corresponding update to
 * `projects.assignedMemberIds`.
 */
export interface ProjectApplication {
  id: string;
  projectId: string;
  userId: string;
  proposedRole: string;
  pitch: string;
  /** Estimated weekly availability the applicant can commit. */
  hoursPerWeek: number;
  hoursPerWeekMax?: number | null;
  /** Proposed hourly rate for contract bids; internal applications omit it. */
  hourlyRate?: string | null;
  hourlyRateMax?: string | null;
  priceMode?: "hourly" | "fixed" | "negotiable" | null;
  fixedPriceMin?: string | null;
  fixedPriceMax?: string | null;
  /** Optional URL to relevant past work (overrides their Profile portfolio link). */
  portfolioLink: string | null;
  /**
   * Portfolio documents attached to the proposal. Admin and the owner
   * only, served through /api/proposals/[id]/attachments/[idx] — never
   * exposed on a public surface.
   */
  attachments?: Array<{
    name: string;
    mimeType: string;
    sizeBytes: number;
  }> | null;
  status: ProjectApplicationStatus;
  /** Admin who approved/rejected. Null while pending or after withdraw. */
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** Admin note shown to the applicant alongside the decision. */
  adminNote: string | null;
  /** When the applicant withdrew. Null unless status="withdrawn". */
  withdrawnAt: string | null;
  /** When this proposal was included in a client-facing quote. */
  clientPresentedAt?: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/*  Prospective contribution (Phase 2.8 sandbox, opened 2026-04-27)    */
/* ------------------------------------------------------------------ */

/**
 * Status lifecycle for an outside-the-cooperative contribution offer.
 *
 *   new        → just submitted, untouched
 *   contacted  → admin has reached out (email, intro call, etc.)
 *   converted  → resulted in a real engagement (member invite, project
 *                contributor add, contract bid pickup, etc.)
 *   dismissed  → not a fit; admin closes with a note
 */
export type ProspectiveContributionStatus =
  | "new"
  | "contacted"
  | "converted"
  | "dismissed";

export const PROSPECTIVE_CONTRIBUTION_STATUS_LABELS: Record<
  ProspectiveContributionStatus,
  string
> = {
  new: "New",
  contacted: "Contacted",
  converted: "Converted",
  dismissed: "Dismissed",
};

/**
 * An offer to contribute on an internal project from someone WITHOUT
 * a cooperative account. The /whitelist Path 3 ("contribute to a
 * project") CTA lands them on /projects (publicly readable), they pick
 * a specific open initiative, and submit this form on /projects/[id].
 *
 * Posture: this is a triage signal, not an automatic seat at the table.
 * Admin reviews each row and decides whether to (a) reach out, (b) treat
 * it as a path to membership/talent application, or (c) close it. The
 * "contribute to a project" path is real, but standing still has to be
 * earned the same way it is for everyone else — see /whitelist for the
 * full posture.
 *
 * No userId field by design — submitters are unauthenticated. If a
 * logged-in member happens to use this form, gate them out at the page
 * level and route them to the proper /projects/[id] apply form instead.
 *
 * REPLACE WITH: `prospective_contributions` Drizzle table. Convert
 * action runs in a transaction with either a `users` insert + invite
 * email, or a `project_applications` row create on behalf of the
 * person once they sign in.
 */
export interface ProspectiveContribution {
  id: string;
  projectId: string;
  contactName: string;
  contactEmail: string;
  /** Free-text role label, same shape as ProjectApplication.proposedRole. */
  proposedRole: string;
  pitch: string;
  /** Soft availability number, 0 if blank. */
  hoursPerWeek: number;
  portfolioLink: string | null;
  status: ProspectiveContributionStatus;
  /** Admin who acted on the row. Null while status="new". */
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** Admin note shown on the queue; never sent to the contributor automatically. */
  adminNote: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/*  Peer review + customer feedback (Phase 2.7 sandbox)                */
/* ------------------------------------------------------------------ */

/**
 * Peer review of one cooperative member by another, fired when a
 * project (internal or external contract) lands in `status: "completed"`
 * AND the team had >1 contributor. One-person projects skip this rail
 * entirely — there is no peer to review.
 *
 * Anonymity posture (locked 2026-04-25): reviewee sees stars + prose
 * but never the reviewer's identity. Admin sees attribution for
 * accountability/calibration. Public-to-members surfaces only show the
 * aggregate.
 *
 * The four star fields are a short questionnaire — overall plus three
 * dimensions builders care about (collaboration, craft, reliability).
 * Aggregate display rolls them up into a single mean star score so the
 * profile surface stays scannable.
 *
 * REPLACE WITH: `peer_reviews` Drizzle table. Unique index on
 * (contextKind, contextId, reviewerId, revieweeId) so a reviewer can't
 * double-rate the same teammate on the same engagement.
 */
export type ReviewContextKind = "contract" | "internal_project";

export interface PeerReview {
  id: string;
  contextKind: ReviewContextKind;
  /** Project.id for both contract and internal_project contexts. */
  contextId: string;
  reviewerId: string;
  revieweeId: string;
  /**
   * Overall, in integer half-steps 2..10 (7 is 3.5 stars) since
   * drizzle/0054. Display with formatStars / toStars.
   */
  stars: number;
  /** Sub-dimensions, all half-steps 2..10. */
  collaboration: number;
  craft: number;
  reliability: number;
  /**
   * Professionalism sub-rating (task #28). Half-step (2..10) peer-graded sentiment
   * for client-facing conduct. Nullable on legacy rows that predate
   * the rubric addition; new submissions always populate.
   */
  professionalism: number | null;
  /**
   * Communication sub-rating (Aug 2026). Half-step (2..10) peer-graded assessment
   * of how the reviewee kept the room informed — clarity, cadence,
   * proactive check-ins. Distinct from Collaboration (how they work
   * WITH people) — Communication scores how they SIGNAL.
   * Nullable on legacy rows.
   */
  communication: number | null;
  /**
   * axis -> what would have been better, for any axis scored below
   * the maximum. drizzle/0054. Null when every answer was top marks
   * or skipped.
   */
  axisReasons?: Record<string, string> | null;
  /** Free-text. Visible to reviewee + admin. */
  prose: string;
  createdAt: string;
  /**
   * Set when an admin voids the review. A voided review still exists
   * but counts for nothing: `getReviewsOf` filters it out, and that is
   * the reader behind both the public aggregate and the MVP recompute,
   * so the two cannot disagree about which reviews are live.
   *
   * Null on every review that has not been voided, which is nearly all
   * of them.
   */
  voidedAt: string | null;
  voidedBy: string | null;
  voidReason: string | null;
}

/**
 * Customer feedback on a completed engagement — external contract or
 * marketplace order. Admin-gated by default; admin can selectively pull
 * a quote and publish it as a testimonial on the contributor/seller's
 * public-to-members profile.
 *
 * Customer side: contracts get a magic-link surface (no auth — the
 * customer never had a /signin); marketplace orders use the existing
 * order detail page when the buyer has an account, magic-link otherwise.
 *
 * REPLACE WITH: `customer_feedback` Drizzle table. `published_quote`
 * lives there too so the testimonial source is traceable.
 */
export type CustomerFeedbackContextKind = "contract" | "marketplace_order";

/**
 * How the customer consents to being attributed if a quote is published
 * externally (testimonial on /u/[handle], Google Review starter, marketing
 * pull-quote, etc.). Default-deny: if the field is missing on a row,
 * admin UI must treat it as `internal_only`.
 */
export type AttributionConsent =
  | "name_and_org"
  | "org_only"
  | "anonymized"
  | "internal_only";

export const ATTRIBUTION_CONSENT_LABELS: Record<AttributionConsent, string> = {
  name_and_org: "Name + organization",
  org_only: "Organization only",
  anonymized: "Anonymized (\"a client\")",
  internal_only: "Internal only — do not publish",
};

/**
 * Customer's stated willingness to leave a public Google Review.
 * `yes_send_link` queues a follow-up email; admin verifies and personalizes
 * before the queued send fires.
 */
export type GoogleReviewOptIn = "yes_send_link" | "ask_me_later" | "no";

export const GOOGLE_REVIEW_OPTIN_LABELS: Record<GoogleReviewOptIn, string> = {
  yes_send_link: "Yes, send the link",
  ask_me_later: "Ask me again in a few weeks",
  no: "No",
};

/**
 * Tracks the state of the Google Review follow-up email for a feedback row
 * where the customer opted in. `pending_review` is the default after submit
 * — admin verifies before the send fires. `sent` flips when the email goes
 * out (or is queued for the production Postmark/Resend infra). `declined`
 * is the admin's escape hatch if the prose isn't quote-worthy after all.
 */
export type GoogleReviewFollowupStatus =
  | "pending_review"
  | "sent"
  | "declined";

export const GOOGLE_REVIEW_FOLLOWUP_LABELS: Record<
  GoogleReviewFollowupStatus,
  string
> = {
  pending_review: "Pending admin review",
  sent: "Follow-up sent",
  declined: "Declined by admin",
};

export interface CustomerFeedback {
  id: string;
  contextKind: CustomerFeedbackContextKind;
  /** Project.id (contract) or Order.id (marketplace_order). */
  contextId: string;
  customerName: string;
  customerEmail: string;
  /**
   * Overall, in integer half-steps 2..10 (7 is 3.5 stars) since
   * drizzle/0054, despite the name. Display with formatStars / toStars.
   */
  overallStars: number;
  /** Sub-dimensions, all half-steps 2..10. */
  metExpectations: number;
  communication: number;
  /** Honest "would you hire/buy again?" boolean. */
  wouldHireAgain: boolean;
  prose: string;
  /**
   * Optional contributor recognition. Customer names someone whose work
   * stood out so admin can land attribution on the right person when a
   * quote gets promoted. Free text — admin reconciles to a User row.
   */
  contributorShoutout: string | null;
  /**
   * Customer consent for external attribution. Default-deny: rows missing
   * this field must be treated as `internal_only` by admin UI.
   */
  attributionConsent: AttributionConsent | null;
  /**
   * Customer's stated willingness to leave a public Google Review.
   * Drives whether the follow-up rail surfaces a "send the link" button.
   */
  googleReviewOptIn: GoogleReviewOptIn | null;
  /**
   * State of the Google Review follow-up email for opted-in rows. Null
   * when the customer didn't opt in.
   */
  googleReviewFollowupStatus: GoogleReviewFollowupStatus | null;
  /** ISO timestamp the follow-up email actually went out. */
  googleReviewFollowupSentAt: string | null;
  /**
   * Admin gate: null until promoted. When set, the testimonial appears
   * on the relevant contributor / seller's public-to-members profile.
   */
  publishedAt: string | null;
  /**
   * The single quote admin chose to publish. May be a substring of
   * `prose` after PII scrub, never longer than the original.
   */
  publishedQuote: string | null;
  /**
   * Which contributor's profile gets the testimonial. For contracts
   * with multiple contributors, admin picks one or fans to all. Null
   * until published.
   */
  publishedForUserId: string | null;
  /**
   * Admin who captured this rating on the client's behalf during a
   * CX review call. Null when the client self-submitted via the
   * magic-link questionnaire (the preferred path). When set, the
   * `meetingMinuteId` field must also be set — admin cannot capture
   * a rating in a vacuum, structural evidence is required.
   */
  capturedByAdminUserId: string | null;
  /**
   * Human-readable context for the admin-capture: "captured during
   * Q3 review call 2026-08-04", "captured on quarterly touchpoint",
   * etc. Null for client self-submitted rows.
   */
  captureContext: string | null;
  /**
   * meeting_minutes row id that documents the CX call this rating
   * was captured on. Required for admin-captured rows; null for
   * self-submitted. Provides the evidence audit-log to distinguish
   * "admin proxied for real client statement" from "admin invented
   * a rating."
   */
  meetingMinuteId: string | null;
  /**
   * Confirmation state for admin-captured rows. When admin captures,
   * a magic-link email fires to the client asking them to confirm
   * or dispute the captured value. Null for self-submitted rows.
   */
  clientConfirmationStatus: "pending" | "confirmed" | "disputed" | null;
  /** Magic-link token for the client-facing confirmation view. */
  clientConfirmationToken: string | null;
  /** When the client confirmed or disputed. Null while pending. */
  clientConfirmedAt: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ */
/*  Artist EPK (Electronic Press Kit)                                 */
/* ------------------------------------------------------------------ */

/**
 * EPKs follow the same self-managed-then-curated pattern as memberships,
 * project applications, sellers, etc. Artist edits a draft → submits for
 * admin review → admin approves (and User.profileMode flips to "epk") OR
 * sends back with revision notes. Re-submission resets to "submitted".
 *
 * `published` is the only state that renders on `/u/[handle]` to public
 * viewers. `needs_revision` keeps the previously published EPK live (if
 * any) while the artist iterates on the next version — same posture as
 * marketplace product edits.
 */
export type ArtistEpkStatus =
  | "draft"
  | "submitted"
  | "published"
  | "needs_revision";

export const ARTIST_EPK_STATUS_LABELS: Record<ArtistEpkStatus, string> = {
  draft: "Draft",
  submitted: "Submitted for review",
  published: "Published",
  needs_revision: "Needs revision",
};

/**
 * A single embedded work — music release, music video, NFT drop, etc.
 * `embedUrl` is whatever the artist pastes; the renderer detects the
 * platform from the host (audius.co, catalog.works, market.zora.co,
 * youtube.com, bandcamp.com, glass.xyz) to pick an iframe + thumbnail
 * strategy. `contractAddress` is set for on-chain releases so the
 * cooperative-side surfaces can deep-link to chain explorers later.
 */
export interface FeaturedWorkEntry {
  id: string;
  title: string;
  embedUrl: string;
  /** Detected from host or selected explicitly when host is ambiguous. */
  platform:
    | "audius"
    | "catalog"
    | "zora"
    | "youtube"
    | "bandcamp"
    | "glass"
    | "soundcloud"
    | "spotify"
    | "vimeo"
    | "other";
  releaseDate: string | null;
  /** ERC-721/ERC-6551/etc. contract address when the release is on-chain. */
  contractAddress: string | null;
  /** Optional one-liner that surfaces under the title in the EPK card. */
  context: string | null;
}

/**
 * A press hit — pull quote + outlet + source URL. Hand-curated; admin
 * scrubs anything misattributed during the approval pass. Logos are
 * derived from outlet name when the renderer recognizes it (Needle Drop,
 * KQED, Complex, Coinbase, etc.); unknown outlets fall back to a text
 * tag rather than a missing image.
 */
export interface PressClip {
  id: string;
  outlet: string;
  quote: string;
  url: string;
  date: string | null;
}

/**
 * Onesheet-style platform metrics block. Each metric is captured with a
 * source-of-truth tag + a snapshot timestamp so admins can spot stale
 * numbers. Production swap pulls these from a daily metrics-refresh
 * worker (Spotify for Artists API, Audius public API, Apple Music for
 * Artists, social platform endpoints, on-chain indexers). Sandbox keeps
 * them artist-editable so we can seed real values from screenshots.
 */
export interface ArtistMetricSnapshot {
  /** Platform / data source for this metric. */
  platform:
    | "spotify"
    | "audius"
    | "apple_music"
    | "soundcloud"
    | "bandcamp"
    | "youtube"
    | "tiktok"
    | "instagram"
    | "twitter"
    | "twitch"
    | "discord"
    | "opensea"
    | "zora"
    | "catalog"
    | "sound_xyz"
    | "foundation"
    | "rarible"
    | "other";
  /** What the number represents. Free text; keep it Onesheet-short. */
  metric: string;
  /** Display value. Pre-formatted so commas / k / M shorthand stay. */
  value: string;
  /** ISO timestamp the snapshot was captured. */
  capturedAt: string;
}

/**
 * Web3 marketplace presence. Hand-curated until the production indexer
 * is in place. Used to deep-link from the EPK to the artist's
 * marketplace storefront so collectors hit live listings.
 */
export interface Web3MarketplaceProfile {
  platform:
    | "opensea"
    | "zora"
    | "catalog"
    | "sound_xyz"
    | "foundation"
    | "rarible"
    | "manifold"
    | "objkt"
    | "other";
  /** Profile / storefront URL on that marketplace. */
  url: string;
  /** Display handle on that marketplace (without leading @). */
  handle: string | null;
  /** ERC-721/1155 contract for a primary collection, when relevant. */
  contractAddress: string | null;
  /** Free-text role: collection, single editions, curator, etc. */
  context: string | null;
}

/**
 * Social handle row. Distinct from `ArtistMetricSnapshot` — this is the
 * profile pointer; the snapshot is the metric. Both can coexist (the
 * link plus the follower count).
 */
export interface ArtistSocialHandle {
  platform:
    | "instagram"
    | "twitter"
    | "tiktok"
    | "youtube"
    | "twitch"
    | "discord"
    | "audius"
    | "spotify"
    | "soundcloud"
    | "apple_music"
    | "bandcamp"
    | "linktree"
    | "personal_site"
    | "other";
  url: string;
  handle: string | null;
}

export interface ArtistEpk {
  /** One EPK per user. PK on userId. */
  userId: string;
  status: ArtistEpkStatus;
  /** Hero image displayed at the top of the EPK. Press-photo or cover art. */
  heroImageUrl: string | null;
  /** One-liner under the name. "Rapper · Producer · NYC", etc. */
  tagline: string | null;
  /** EPK card bio — short. Renders alongside featured work above the fold. */
  bioShort: string;
  /** Optional long-form bio for the deeper read. */
  bioLong: string | null;
  featuredWork: FeaturedWorkEntry[];
  press: PressClip[];
  /** Hand-written highlight bullets. ("HEEMS DRAKE OBAMA covered by The Needle Drop.") */
  trackRecord: string[];
  /**
   * Social + DSP profile handles. Links only. For follower counts and
   * monthly listeners, see `metrics`.
   */
  socialHandles: ArtistSocialHandle[];
  /**
   * Web3 marketplace profiles. Audius is treated as both a streaming
   * platform (handle + monthly listeners metric) and a music-NFT
   * marketplace (storefront), so it can appear in both lists.
   */
  web3Profiles: Web3MarketplaceProfile[];
  /**
   * Onesheet-style metrics block. Spotify monthly listeners, Audius
   * followers, OpenSea volume, TikTok followers, etc. Treated as a
   * snapshot — admins refresh as they go.
   */
  metrics: ArtistMetricSnapshot[];
  /**
   * One-line note shown to bookers / clients above the booking CTA so
   * they can pre-qualify themselves. ("Booking via Future Modern only,
   * no direct DMs.") Optional.
   */
  bookingNote: string | null;
  /** ISO timestamp the artist last submitted this EPK for review. */
  submittedAt: string | null;
  /** ISO timestamp admin most recently approved + published this EPK. */
  publishedAt: string | null;
  /** Admin note attached when sending the EPK back for revision. */
  adminRevisionNote: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/*  Notifications                                                      */
/* ------------------------------------------------------------------ */

/**
 * The kinds of events that surface in /notifications. Each maps to a
 * specific feedback rail (order, contract, invoice, etc.) so the UI
 * can render an icon + a deep link without a switch on the message.
 */
export type NotificationKind =
  | "order_status"
  | "order_tracking"
  | "split_distributed"
  | "contract_stage"
  | "invoice_received"
  | "rfp_status"
  | "membership_decision"
  | "seller_application"
  | "whitelist_decision"
  | "direct_message"
  | "landing_submission"
  | "community_message"
  | "project_application"
  | "project_application_decision"
  | "prospective_contribution"
  | "internal_initiative"
  | "member_initiative"
  | "partner_initiative"
  | "peer_review_requested"
  | "customer_feedback_received"
  | "customer_review_optin"
  | "testimonial_published"
  | "epk_submitted"
  | "epk_published"
  | "epk_revision_requested"
  | "milestone_due_soon"
  | "milestone_due_important"
  | "milestone_due_urgent"
  | "milestone_overdue"
  | "milestone_status_changed"
  | "milestone_blocked"
  | "project_weekly_rollup"
  | "agreement_renewal_sixty_days"
  | "agreement_renewal_thirty_days"
  | "agreement_renewal_seven_days"
  | "agreement_renewal_day_of"
  | "agreement_renewal_overdue"
  | "portfolio_fraud_flag"
  // Circumvention review. profile_disclosure_fix is an admin asking a
  // member to edit their own words; profile_hidden_pending_fix is what
  // the member is told when the profile comes out of discovery, either
  // because an admin did it or because the daily sweep found contact
  // details sitting in a live bio.
  | "profile_disclosure_fix"
  | "profile_hidden_pending_fix"
  | "rfp_quote_request"
  | "booking_request_received"
  | "booking_request_approved"
  | "booking_request_declined"
  | "booking_confirmed"
  | "quote_approved"
  | "quote_declined"
  // A client picked who they want to meet off a candidate deck.
  | "candidate_deck_answered"
  // Direct engagement handshake. A Builder is assigned rather than
  // applying, so nothing in the application vocabulary fits: this is
  // work already sold, waiting on them to agree to the terms. It had
  // been borrowing project_application_decision, which rendered as
  // "Project decision" and read like the outcome of something they
  // had applied for.
  | "engagement_terms_review"
  | "engagement_terms_accepted"
  | "engagement_terms_declined"
  // Documenso signature completion fanout — fires to (a) the signer and
  // (b) admins the moment an envelope reaches `completed` on the
  // webhook. Distinct from agreement_renewal_* which are anniversary
  // pings; this one is transactional at moment of signing.
  | "agreement_signature_completed"
  // Task #27 — Documenso member-account perk provisioned
  | "documenso_account_ready";

export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  order_status: "Order update",
  order_tracking: "Tracking added",
  split_distributed: "Split distributed",
  contract_stage: "Contract stage",
  invoice_received: "Invoice received",
  rfp_status: "RFP update",
  membership_decision: "Membership",
  seller_application: "Seller application",
  whitelist_decision: "Whitelist",
  direct_message: "Direct message",
  landing_submission: "Landing-page inquiry",
  community_message: "Community message",
  project_application: "Project application",
  project_application_decision: "Project decision",
  prospective_contribution: "Outside contributor",
  /**
   * An initiative proposed from inside — a member or an admin, not a
   * stranger offering work. It used to reuse prospective_contribution,
   * so Jamar proposing The Surveillance Files arrived in the admin
   * queue labelled "Outside contributor". Two different events sharing
   * one kind means one of them is described wrongly, and it was always
   * going to be this one.
   */
  internal_initiative: "Internal initiative",
  /**
   * Who proposed it, in the eyebrow. Jamar: "partner proposed should
   * say so and member proposed should say so."
   *
   * The tier is read at proposal time and frozen into the kind rather
   * than looked up when the notification renders. Somebody's tier
   * changes; what they were when they proposed does not.
   *
   * internal_initiative above stays as the fallback. /projects/new
   * gates on sign-in alone, so a viewer can propose, and a viewer is
   * neither of these. Better a generic label than a wrong one.
   */
  member_initiative: "Member proposed",
  partner_initiative: "Partner proposed",
  peer_review_requested: "Peer review",
  customer_feedback_received: "Customer feedback",
  customer_review_optin: "Google review opt-in",
  testimonial_published: "Testimonial",
  epk_submitted: "EPK submitted",
  epk_published: "EPK published",
  epk_revision_requested: "EPK revision requested",
  booking_request_received: "Booking request",
  booking_request_approved: "Booking approved",
  booking_request_declined: "Booking declined",
  booking_confirmed: "Booking confirmed",
  quote_approved: "Quote approved",
  quote_declined: "Quote declined",
  candidate_deck_answered: "Candidates picked",
  engagement_terms_review: "Contract to review",
  engagement_terms_accepted: "Terms accepted",
  engagement_terms_declined: "Terms sent back",
  milestone_due_soon: "Milestone due soon",
  milestone_due_important: "Milestone due — important",
  milestone_due_urgent: "Milestone due — today",
  milestone_overdue: "Milestone overdue",
  milestone_status_changed: "Milestone status",
  milestone_blocked: "Milestone blocked",
  project_weekly_rollup: "Weekly project rollup",
  agreement_renewal_sixty_days: "Agreement renewal — 60 days",
  agreement_renewal_thirty_days: "Agreement renewal — 30 days",
  agreement_renewal_seven_days: "Agreement renewal — next week",
  agreement_renewal_day_of: "Agreement renewal — today",
  agreement_renewal_overdue: "Agreement renewal overdue",
  portfolio_fraud_flag: "Portfolio duplicate flagged",
  rfp_quote_request: "Quote request from admin",
  agreement_signature_completed: "Agreement signed",
  documenso_account_ready: "Documenso account ready",
  profile_disclosure_fix: "Profile text needs an edit",
  profile_hidden_pending_fix: "Profile hidden pending a fix",
};

/**
 * Kinds that also go out by email (#323).
 *
 * ─────────────────────────────────────────────────────────────
 * THE TEST FOR BEING ON THIS LIST
 *
 * Two conditions, both required: the notification is about the
 * member's OWN work, and it is waiting on them to do something or
 * tells them a decision they cannot find out any other way. A member
 * who never opens the app this week should still not miss it.
 *
 * Everything else stays in-app. "Your thing was published", "someone
 * posted in community", "a milestone moved" — all real, none urgent
 * enough to earn an inbox.
 *
 * ─────────────────────────────────────────────────────────────
 * DELIBERATE OMISSIONS
 *
 * community_message and the milestone_due_soon / _important rungs,
 * which exist precisely so the urgent rung means something.
 *
 * direct_message used to be here too, over volume. Jamar turned it on
 * (2026-12-31) knowing it is one email per message: a message nobody
 * sees is worse than a busy inbox, and any member can switch email
 * off. If it does get loud, the fix is a digest.
 *
 * THIS LIST IS FOR MEMBERS. Admins have a separate, shorter one in
 * notification-audience.ts, and a kind on this list does not reach an
 * admin inbox.
 */
export const EMAILED_NOTIFICATION_KINDS: ReadonlySet<NotificationKind> =
  new Set<NotificationKind>([
    // Change requested on work the member submitted.
    "epk_revision_requested",
    "profile_disclosure_fix",
    "profile_hidden_pending_fix",
    // Decisions on the member's own application or work.
    "membership_decision",
    "project_application_decision",
    "whitelist_decision",
    "quote_approved",
    "quote_declined",
    // A contract sitting on the member's signature.
    "engagement_terms_review",
    "engagement_terms_declined",
    // Last two rungs only — the ones that mean today or already late.
    "milestone_due_urgent",
    "milestone_overdue",
    // Someone is trying to book the member and is waiting on a reply.
    "booking_request_received",
    "booking_request_approved",
    "booking_request_declined",
    // Their share of a contract is settled.
    "split_distributed",
    // A teammate's review is waiting on them, or one came in.
    "peer_review_requested",
    // An admin asked them to price a contract.
    "rfp_quote_request",
    // Somebody wrote to them.
    "direct_message",
  ]);

/* ------------------------------------------------------------------ */
/*  Project milestones (Domino's-tracker style)                        */
/*                                                                     */
/*  Per-project ordered list of milestones with owners, due dates, and */
/*  status. Drives three surfaces:                                     */
/*    1. Admin PM view at /admin/contracts/[id]/tracker — full CRUD.   */
/*    2. Public client view at /contracts/[id]/tracker?token=... —    */
/*       read-only Domino's-style progress strip with current state.  */
/*    3. Talent view inline on /projects/[id] — owner can flip status */
/*       and flag blockers on their own milestones.                    */
/*                                                                     */
/*  Sweep cadence (admin manual button OR cron in production): looks  */
/*  for milestones due within DUE_SOON_DAYS and fires `milestone_due_  */
/*  soon` to the owner; flips overdue rows and fans `milestone_       */
/*  overdue` to admins.                                               */
/* ------------------------------------------------------------------ */

export type MilestoneStatus =
  | "not_started"
  | "in_progress"
  | "blocked"
  | "completed";

export const MILESTONE_STATUS_LABELS: Record<MilestoneStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  blocked: "Blocked",
  completed: "Completed",
};

export interface ProjectMilestone {
  id: string;
  projectId: string;
  /** Display order in the tracker strip. Lower = earlier. */
  sequence: number;
  title: string;
  description: string | null;
  /** Owner. Usually a talent on the assignedMemberIds list. */
  ownerUserId: string;
  /** ISO date the milestone is due. */
  dueAt: string;
  status: MilestoneStatus;
  /** Filled when status === "blocked"; admin clears on resolve. */
  blockerNote: string | null;
  /** ISO timestamp when the milestone hit status "completed". */
  completedAt: string | null;
  /** Last time we fired a `milestone_due_soon` for this row (debounce). */
  lastDueSoonNoticeAt: string | null;
  /** Last time we flipped to overdue (debounce). */
  lastOverdueNoticeAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Default window in days that triggers `milestone_due_soon` on sweep. */
export const MILESTONE_DUE_SOON_DAYS = 3;

/**
 * Single inbox entry for a member. The `href` field is the canonical
 * route the user should land on when clicking through; the renderer
 * can use kind to pick the icon. `readAt` is null until acknowledged.
 *
 * Production swap: a `notifications` table written by the same server
 * actions that mutate orders/contracts/etc. Sandbox writes nothing
 * dynamic — the seed list is enough to exercise the surface.
 */
export interface Notification {
  id: string;
  userId: string;
  kind: NotificationKind;
  title: string;
  body: string;
  href: string;
  /** ISO timestamp the event happened. Sorts the inbox newest-first. */
  createdAt: string;
  /** ISO timestamp the user acknowledged the entry. Null = unread. */
  readAt: string | null;
  /**
   * ISO timestamp the emailed copy was accepted by SMTP (#323). Null
   * for every kind outside EMAILED_NOTIFICATION_KINDS, every admin
   * recipient, and anyone who has turned notification email off.
   */
  emailedAt?: string | null;
  /** ISO timestamp the emailed copy may next be tried (#356). Null when none is owed. */
  emailRetryAt?: string | null;
}

/* --------------------------------------------------------------------
 * Live chat — visitor ↔ admin.
 *
 * Anonymous public-page widget. Visitor identifies once with name +
 * email, gets a `visitorToken` cookie, and converses with admin from
 * inside the platform. SSE pushes updates both directions; visitor
 * sends via POST, admin replies from /admin/chat.
 *
 * Note on the messaging-posture rule: admin DMs to members have NO
 * reply lane by design (circumvention vector). Visitor↔admin is a
 * different lane — visitors aren't members yet, so there's nothing to
 * circumvent toward. This is the FIRST reply-able conversation
 * surface in the codebase; member-side equivalents are intentionally
 * NOT included here (deferred per messaging-posture memory).
 *
 * REPLACE WITH: Drizzle `chat_threads` + `chat_messages` tables.
 * Cross-instance fanout via Postgres LISTEN/NOTIFY (Neon supports
 * it). Single-process sandbox uses an in-memory EventEmitter.
 * -------------------------------------------------------------------- */

export type ChatThreadStatus = "open" | "closed";

export interface ChatThread {
  id: string;
  /** Random UUID stored in a `chat_visitor_token` cookie. The visitor's
   *  re-identification key — never expose to other visitors. */
  visitorToken: string;
  visitorName: string;
  visitorEmail: string;
  status: ChatThreadStatus;
  /** Admin user id who picked up the thread, or null while unclaimed. */
  assignedAdminId: string | null;
  /** Admin-only note for triage. */
  adminNote: string | null;
  createdAt: string;
  /** ISO timestamp of the most recent message in either direction.
   *  Sorts the admin queue and drives `unread` math. */
  lastMessageAt: string;
  /** Last time admin opened the thread — drives the visitor-side
   *  "unread by admin" indicator and the admin-side queue badge. */
  adminLastReadAt: string | null;
  /** Last time visitor opened the thread — drives the admin's
   *  "visitor saw your reply" indicator. */
  visitorLastReadAt: string | null;
}

export type ChatSender = "visitor" | "admin";

export interface ChatMessage {
  id: string;
  threadId: string;
  sender: ChatSender;
  /** Admin user id when sender = "admin". Null for visitor messages. */
  senderId: string | null;
  body: string;
  createdAt: string;
}

export const CHAT_THREAD_STATUS_LABELS: Record<ChatThreadStatus, string> = {
  open: "Open",
  closed: "Closed",
};

/* ------------------------------------------------------------------ */
/*  Unified inbound submissions queue                                  */
/*                                                                     */
/*  Every public-facing form / surface pushes a row here so admins     */
/*  have a single place to see what's incoming. Drill-in links route   */
/*  to the deep-typed admin surface (RFP, quote, application, chat).   */
/*                                                                     */
/*  REPLACE WITH: `inbound_submissions` Drizzle table. Each writer     */
/*  (signup actions, RFP intake, chat creation, partner intake) gains  */
/*  a transactional insert in the same call where it writes its own    */
/*  domain row.                                                        */
/* ------------------------------------------------------------------ */

export type InboundSubmissionKind =
  | "hire_talent_signup"
  | "build_team_signup"
  | "join_talent_signup"
  | "rfp_intake"
  | "custom_quote_request"
  | "partner_application"
  | "chat_inquiry"
  | "store_inquiry"
  | "booking_request"
  /**
   * A visitor applied to a public role without an account (2026-11-03).
   * job_applications.user_id is a non-null FK to users.id, so someone
   * with no account cannot have a row there. The application lands
   * here instead, carrying the job on linkedResourceId, and becomes a
   * real job_applications row once the invite is accepted.
   *
   * It is a membership application at the same time, by design: the
   * job is the top of the funnel, and asking someone to apply twice
   * for one role is how you lose the good ones.
   */
  | "job_application"
  | "other";

export const INBOUND_SUBMISSION_KIND_LABELS: Record<InboundSubmissionKind, string> = {
  hire_talent_signup: "Hire talent signup",
  build_team_signup: "$BUILD a team signup",
  join_talent_signup: "Join as talent",
  rfp_intake: "RFP intake",
  custom_quote_request: "Custom quote request",
  partner_application: "Partner application",
  chat_inquiry: "Live chat inquiry",
  store_inquiry: "Store inquiry",
  booking_request: "EPK booking request",
  job_application: "Role application (no account)",
  other: "Other",
};

export type InboundSubmissionStatus =
  | "new"
  | "in_triage"
  | "needs_info"
  | "converted"
  | "closed_no_action";

export const INBOUND_SUBMISSION_STATUS_LABELS: Record<InboundSubmissionStatus, string> = {
  new: "New",
  in_triage: "In triage",
  needs_info: "Needs info",
  converted: "Converted",
  closed_no_action: "Closed",
};

/**
 * Unified inbound record. Each row is the canonical pointer for one
 * submission — the deep-typed record (Project, Quote, Application,
 * ChatThread) is referenced by `deepLinkHref` so admins can drill in.
 *
 * `source` matches the form / surface that created the row. Aggregated
 * derivations (e.g., RFP rows projected from MOCK_PROJECTS) set
 * `derived: true` so admins know the canonical write happened
 * elsewhere.
 */
export interface InboundSubmission {
  id: string;
  kind: InboundSubmissionKind;
  status: InboundSubmissionStatus;
  /** Display title — one-line summary the queue shows. */
  title: string;
  /** Submitter contact summary, e.g. "Maya Lin <maya@example.com>". */
  submitter: string;
  /** Submitter email when known. Drives reply-to in the admin view. */
  submitterEmail: string | null;
  /** Submitter company / org when known. */
  submitterCompany: string | null;
  /** Pillars relevant to this submission. Empty for non-pillar submissions. */
  pillarTags: Industry[];
  /** Hashtag-ish keywords pulled from the submission body — drives
   *  semantic match in `lib/talent-match.ts`. Canonical: these are
   *  either declared from the known-good tag set OR promoted from
   *  proposedKeywordTags after admin review. */
  keywordTags: string[];
  /** Applicant-declared "other skills" that haven't been vetted yet.
   *  Admin at /admin/inbound reviews each proposed tag and either
   *  accepts (moves into keywordTags + the global canonical corpus),
   *  merges into an existing canonical tag, or rejects. Prevents the
   *  matcher from being polluted by typos, marketing puffery, or
   *  aspirational skill claims. Task #43. */
  proposedKeywordTags?: string[];
  /** Long-form context the admin sees first when triaging. */
  body: string;
  /** Files attached (sandbox = metadata only). */
  attachments: Array<{ name: string; size: number; type: string }>;
  /** Admin id currently assigned, or null. */
  assignedAdminId: string | null;
  /** Internal triage note, admin-only. */
  triageNote: string | null;
  /** Deep-link to the typed admin surface for this submission. */
  deepLinkHref: string | null;
  /**
   * Optional foreign key to another canonical resource this submission
   * points at — e.g., a `booking_request` links to the tentative
   * `CalendarMeeting` that admin acts on when they approve or decline.
   * Callers writing custom submission kinds can populate this to skip
   * the usual `body` / triage-note parsing.
   */
  linkedResourceId: string | null;
  /** True when this row was projected from another canonical store. */
  derived: boolean;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/*  MVP Score — cooperative compliance + recognition instrument        */
/*                                                                     */
/*  Full architectural memo lives in `future-modern.md` "MVP Score"    */
/*  section. Key contracts re-stated here so this file is self-        */
/*  documenting:                                                       */
/*                                                                     */
/*    - Single OVR 0-99, weighted average of seven sub-ratings.        */
/*    - 12-month rolling window; last 3 months weighted 2x in compute. */
/*    - Compliance penalty: -9 OVR per violation for 90 days, stacks.  */
/*    - Threshold ladder gates Champion's Court (top 10% AND ≥ 90),    */
/*      Future Modernist candidacy (80-89), Partner→Member promotion   */
/*      eligibility (75+ sustained), Member good standing (70-79),     */
/*      probation/removal review (65-70), accelerated removal (<65).   */
/*    - Visibility: self always, peer Members see OVR + violation      */
/*      trail (not sub-breakdown), admin sees everything, public no.   */
/*    - Recompute cadence: daily compute, weekly publish (frozen).     */
/*                                                                     */
/*  Sandbox computation is a deterministic stub against seeded inputs. */
/*  Production swap rebuilds from real attribution / peer review /     */
/*  client rating / milestone-hit data on the daily refresh job.       */
/* ------------------------------------------------------------------ */

/**
 * Sub-rating categories. Each scored 0-99; rolled into OVR via
 * `MVP_WEIGHTS` (see `lib/mvp-score.ts`).
 */
export type MvpSubRating =
  | "quality" // peer craft + client rating + brand-fit
  | "outcomes" // bonus-gate clear rate + attribution share
  | "reliability" // milestone-hit + deadline + minutes completeness
  | "hustle" // inbound response time + brief acceptance + volunteer
  | "collaboration" // peer collaboration sub-score
  | "communication" // (Aug 2026) clarity, cadence, keeping the room informed
  | "attendance" // meeting attendance once minutes rail is live
  | "referrals_bd"; // referrer attributions converted to revenue

export const MVP_SUB_RATING_LABELS: Record<MvpSubRating, string> = {
  quality: "Quality",
  outcomes: "Outcomes",
  reliability: "Reliability",
  hustle: "Hustle",
  collaboration: "Collaboration",
  communication: "Communication",
  attendance: "Attendance",
  referrals_bd: "Referrals / BD",
};

/**
 * One stacked compliance penalty row. Each violation = -9 OVR for 90 days
 * from `appliedAt`. Penalties roll off independently. Stacks allowed.
 *
 * `reason` is admin-facing free-text; not surfaced to peers (the OVR drop
 * + count of active penalties is the peer-visible signal, per locked
 * visibility rules).
 */
export interface MvpCompliancePenalty {
  id: string;
  userId: string;
  appliedAt: string;
  /** Auto-computed: appliedAt + 90 days. Penalty inactive after this. */
  expiresAt: string;
  /** Always -9 in the canonical mechanic; field kept for future tuning. */
  ovrImpact: number;
  reason: string;
}

/**
 * MVP Score snapshot for a user, published weekly. Computed daily under
 * the hood from sub-rating inputs; the publish step freezes the score
 * for the week so cards don't jitter hourly.
 *
 * Provisional state: new Members start in "good standing — building
 * track record" mode rather than at a default OVR (default-99 inflates
 * unearned standing; default-0 punishes the act of being new). While
 * provisional, the threshold ladder doesn't apply (no Champion's Court
 * eligibility, no probation/removal review), compliance penalties don't
 * fire, and the talent-match scorer treats them at neutral 1.0
 * multiplier. Sub-ratings can still accumulate underneath; admin
 * promotes the member off provisional once they have enough signal
 * (~3 completed engagements + 2 peer reviews received in production;
 * admin button in sandbox).
 */
export interface MvpScore {
  userId: string;
  /** Composite 0-99. Computed from `subRatings` via `MVP_WEIGHTS`, then
   *  reduced by active compliance penalties. Not surfaced while
   *  `isProvisional === true`. */
  ovr: number;
  subRatings: Record<MvpSubRating, number>;
  /** Active penalties currently dragging OVR down. Empty array = clean. */
  activePenalties: MvpCompliancePenalty[];
  /** Period window the inputs were drawn from (rolling 12 months). */
  periodStart: string;
  periodEnd: string;
  /** When this snapshot was published. Frozen for the week. */
  publishedAt: string;
  /** Provisional flag. True = new Member, "good standing" surface only,
   *  no band / OVR / Court eligibility. False = scored standing applies. */
  isProvisional: boolean;
}

/**
 * Threshold bands for the MVP Score ladder. Champion's Court additionally
 * requires top-10% rank among Members; this enum captures only the OVR
 * gating.
 */
export type MvpStandingBand =
  | "champions_court_eligible" // OVR ≥ 90 (top 10% gate applied at recognition surface)
  | "future_modernist_pool" // 80-89
  | "promotion_eligible" // 75-79 sustained
  | "good_standing" // 70-79
  | "probation_review" // 65-70
  | "removal_accelerated"; // <65

export const MVP_STANDING_LABELS: Record<MvpStandingBand, string> = {
  champions_court_eligible: "Champion's Court eligible",
  future_modernist_pool: "Future Modernist pool",
  promotion_eligible: "Promotion eligible",
  good_standing: "Good standing",
  probation_review: "Probation / removal review",
  removal_accelerated: "Removal accelerated",
};

/**
 * Future Modernist recognition — periodic spotlight selected from the
 * MVP shortlist. Monthly winners + annual Constellation cohort, per
 * locked recognition rails in `future-modern.md`.
 *
 * Selection mechanism per locked phasing:
 *   Phase 1 (now)  : metric-driven shortlist (top 5 OVR in period) +
 *                    admin pick with editorial narrative.
 *   Phase 2 (later): same shortlist, Member vote replaces admin pick.
 *                    Member-count gated (~15-25 voting Members threshold).
 */
/* ------------------------------------------------------------------ */
/*  Shared cooperative calendar                                        */
/*                                                                     */
/*  Three primitives:                                                  */
/*    - CalendarAvailability : weekly recurring time windows a Member  */
/*                             marks as bookable.                      */
/*    - CalendarBlock         : one-off block of an availability window */
/*                             (out, focus time, personal).            */
/*    - CalendarMeeting       : scheduled time involving one or more   */
/*                             Members. Three kinds:                   */
/*                               - peer_internal  : Member ↔ Member    */
/*                                                  autonomous booking */
/*                               - external_client : routed through    */
/*                                                  FM agent           */
/*                               - team_governance : cooperative-level */
/*                                                                     */
/*  Production swap layers OAuth integration (Cal.com self-hosted or   */
/*  Google Calendar API + Microsoft Graph). See production-swap        */
/*  checklist §7j for the calendar OAuth + EPK booking pipeline.       */
/* ------------------------------------------------------------------ */

export interface CalendarAvailability {
  id: string;
  userId: string;
  /** 0 = Sunday, 6 = Saturday. */
  dayOfWeek: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  /** Minutes from midnight in the user's local timezone. 0-1440. */
  startMinute: number;
  endMinute: number;
  /** IANA timezone (e.g., "America/New_York"). Sandbox defaults to UTC. */
  timezone: string;
  createdAt: string;
}

export interface CalendarBlock {
  id: string;
  userId: string;
  startsAt: string; // ISO datetime
  endsAt: string;
  reason: string | null;
  createdAt: string;
}

export type CalendarMeetingKind =
  | "peer_internal"
  | "external_client"
  | "team_governance";

export const CALENDAR_MEETING_KIND_LABELS: Record<CalendarMeetingKind, string> = {
  peer_internal: "Member-to-Member",
  external_client: "External client",
  team_governance: "Team / governance",
};

export type CalendarMeetingStatus =
  | "pending"
  | "confirmed"
  | "declined"
  | "cancelled";

export const CALENDAR_MEETING_STATUS_LABELS: Record<CalendarMeetingStatus, string> = {
  pending: "Pending confirmation",
  confirmed: "Confirmed",
  declined: "Declined",
  cancelled: "Cancelled",
};

export interface CalendarMeeting {
  id: string;
  title: string;
  description: string | null;
  startsAt: string;
  endsAt: string;
  kind: CalendarMeetingKind;
  organizerId: string;
  attendeeIds: string[];
  /** Per-attendee confirmation state. Empty = no one has confirmed yet. */
  confirmedByAttendeeIds: string[];
  status: CalendarMeetingStatus;
  /** External-client booking context. */
  externalClientName: string | null;
  externalClientEmail: string | null;
  /** Optional Project association — links meeting to a contract / internal project. */
  projectId: string | null;
  /** FM agent / PM in the loop on external bookings (per flat-governance principle). */
  pmUserId: string | null;
  /** Sandbox notes; production swap to linked meeting-minutes row. */
  notesPreview: string | null;
  /** Optional recording URL — populated after the meeting. */
  recordingUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/* ------------------------------------------------------------------ */
/*  Meeting minutes / recording rail                                   */
/*                                                                     */
/*  Per locked posture (`future-modern.md`): every internal meeting    */
/*  between Members captures minutes OR a recording. Routing depends   */
/*  on the meeting context:                                            */
/*    project-scoped  → attached to the Project record                 */
/*    team_governance → "team meetings" log                            */
/*    peer 1:1        → "1:1 notes" rail                               */
/*                                                                     */
/*  Initiator captures by default; other attendees can append          */
/*  corrections.                                                       */
/* ------------------------------------------------------------------ */

export type MeetingMinuteFormat = "notes" | "recording" | "transcript_upload";

export const MEETING_MINUTE_FORMAT_LABELS: Record<MeetingMinuteFormat, string> = {
  notes: "Notes",
  recording: "Recording URL",
  transcript_upload: "Transcript / summary upload",
};

export type MeetingMinuteRouting =
  | "project_scoped"
  | "team_governance"
  | "peer_one_on_one";

export const MEETING_MINUTE_ROUTING_LABELS: Record<MeetingMinuteRouting, string> = {
  project_scoped: "Project-scoped",
  team_governance: "Team / governance",
  peer_one_on_one: "1:1 notes",
};

export interface MeetingMinuteCorrection {
  id: string;
  byUserId: string;
  body: string;
  addedAt: string;
}

export interface MeetingMinute {
  id: string;
  meetingId: string;
  /**
   * "notes"             → free-text body.
   * "recording"         → recordingUrl set.
   * "transcript_upload" → uploadedFile metadata captured; production swap
   *                      streams the file bytes to object storage and
   *                      persists the resulting URL alongside.
   *
   * Note-taker apps (Otter, Granola, Fireflies, Read.ai, Zoom transcripts)
   * commonly export TXT / DOCX / PDF / MD. Members drop the exported
   * artifact in directly rather than retyping into the notes body.
   */
  format: MeetingMinuteFormat;
  /** Routing context — drives which log surfaces this minute. */
  routing: MeetingMinuteRouting;
  /** Markdown / plain text minutes body. Null unless format === "notes". */
  body: string | null;
  /** Recording URL. Null unless format === "recording". */
  recordingUrl: string | null;
  /**
   * Uploaded transcript / summary metadata. Sandbox captures metadata
   * only; production swap persists the file bytes to object storage and
   * sets `uploadedFile.url` to the resulting CDN URL.
   */
  uploadedFile: {
    name: string;
    size: number;
    type: string;
    /** Object storage URL once production swaps in. Null in sandbox. */
    url: string | null;
  } | null;
  capturedByUserId: string;
  /** Other attendees who've added corrections. */
  corrections: MeetingMinuteCorrection[];
  capturedAt: string;
  updatedAt: string;
}

/**
 * Annual canonization — year-end snapshot of a Member's standing
 * minted as a permanent on-chain artifact. Each row represents one
 * Member's card for one year. Production: ERC-721 NFT with an ERC-6551
 * token-bound account so the card itself acts as the Member's wallet
 * for that year — holds their $BUILD allocation, recognition NFTs,
 * cooperative artifacts. Phygital variants (physical card paired with
 * NFC/QR-linked NFT) become a marketplace product class once the on-
 * chain layer ships.
 *
 * Sandbox stores the snapshot; production-swap mints the NFT.
 */
export interface MemberCanonization {
  id: string;
  userId: string;
  year: number;
  /** Frozen rarity tier at year-end. Locked into the card permanently. */
  tier:
    | "standard"
    | "member"
    | "probation"
    | "good_standing"
    | "promotion_eligible"
    | "future_modernist"
    | "champion";
  /** OVR at the moment of canonization. May be null for unscored Partners. */
  ovr: number | null;
  /** Recognition IDs the Member held during this year. Wrapped into the
   *  card metadata so the canonization carries the whole year's record. */
  recognitionIds: string[];
  /** Optional admin-authored caption stamped on the card. Stays brief —
   *  the card art does most of the talking; the caption surfaces the
   *  one-line story. */
  caption: string | null;
  /** Cooperative-side timestamp of the canonization run. */
  frozenAt: string;
  /** ERC-721 token ID once minted. Null in sandbox; production stores
   *  the on-chain reference after the mint cycle. */
  tokenId: string | null;
  /** ERC-6551 token-bound account address derived from `tokenId`. Null
   *  until mint. */
  tbaAddress: string | null;
}

export type FutureModernistPeriodKind = "month" | "year";

export interface FutureModernistRecognition {
  id: string;
  userId: string;
  periodKind: FutureModernistPeriodKind;
  /** Display label for the period, e.g. "June 2026" or "2026". */
  periodLabel: string;
  /** Canonical period key for uniqueness — e.g. "2026-06" or "2026". */
  periodKey: string;
  /** Admin-authored narrative shown alongside the recognition. */
  narrative: string;
  /** Admin who selected — supports the upcoming vote-replaces-admin
   *  phasing without schema change. */
  selectedByUserId: string;
  selectedAt: string;
}

// ──────────────────────────────────────────────────────────────────────
//  Cohort onboarding spotlights (monthly editorial rail)
// ──────────────────────────────────────────────────────────────────────

/**
 * Monthly onboarding spotlight — highlights builders joining the
 * cooperative in real time as the roster grows.
 *
 * Distinct from `FutureModernistRecognition` (which honors *shipped*
 * work by existing Members) and `MemberCanonization` (which mints
 * year-end standing on-chain). Cohort spotlights are the forward-
 * looking rail: "who just joined." Different rhythm, different data
 * source, different editorial voice.
 *
 * Rhythm:
 *   - One entry per month (usually).
 *   - Can spotlight 1-3 builders per month.
 *   - Editorial headline + narrative authored by admin.
 *   - Optional Paragraph article link when a piece has been written
 *     about the new builder's arrival.
 *
 * Surfaces:
 *   - /cohort — index of all spotlights, freshest first.
 *   - /cohort/[periodKey] — single-month view with the full narrative.
 *   - Landing page rail — preview of the current month's spotlight.
 */
export interface CohortSpotlight {
  id: string;
  /** Canonical period key — e.g. "2026-07". Unique per spotlight. */
  periodKey: string;
  /** Display label — e.g. "July 2026". */
  periodLabel: string;
  /** Builders being spotlighted this period. 1-3 typical. */
  userIds: string[];
  /** Editorial headline for the spotlight — punchy, first-person plural. */
  headline: string;
  /** Admin-authored narrative — why the cooperative is glad to have them,
   *  what they're bringing. Kept concise; first-name basis only. */
  narrative: string;
  /** Optional Paragraph article slug for a longer piece. */
  paragraphSlug?: string;
  /** ISO timestamp of the spotlight's publish. */
  publishedAt: string;
  /** Admin who authored the spotlight. */
  selectedByUserId: string;
}

// ──────────────────────────────────────────────────────────────────────
//  Cooperative Quote — pre-project client-facing artifact
// ──────────────────────────────────────────────────────────────────────

/**
 * Client-facing quote — the interactive replacement for the old Google
 * Doc quote sheet.
 *
 * The workflow this fits inside:
 *   1. Consultation call (per FM standards) — admin walks the client
 *      through the proposed crew live.
 *   2. Admin composes a Quote in the sandbox (see admin surface, not
 *      yet built) referencing an existing project, picking the
 *      proposed builders, writing per-member relevance narrative,
 *      and setting scope + pricing.
 *   3. Client receives a magic-link (`/quotes/[clientToken]`) via
 *      email with a face-down card graphic teaser.
 *   4. Client lands on the surface; card backs flip to reveal the
 *      proposed crew as TradingCards.
 *   5. Client evaluates the hand in Tinder-style selectable mode,
 *      picks their lead (non-destructive — can change their mind),
 *      approves the quote.
 *   6. Same URL becomes the ongoing project dashboard as milestones
 *      ship. Client keeps coming back through the engagement
 *      lifecycle; every visit is a stickiness moment for FM.
 *
 * Token-gated access — no account required on the client side. Same
 * pattern as CooperativeReceipt and Invoice tokenized surfaces.
 */
/**
 * Discriminated union covering the three ways FM prices engagements.
 * Every variant carries the standard talent / operations split so the
 * client-facing surface can render "direct to builders" and
 * "cooperative operations" side by side in whichever unit applies.
 */
export type CooperativeQuotePricing =
  | {
      type: "fixed";
      /** Total contract value in USD. */
      baseAmount: number;
      /** A proposed floor, with no stated upper limit. */
      minimumOnly?: boolean;
      /** Builders' share as a percentage (0-100). Baseline is 85. */
      talentSplit: number;
      /** Cooperative operations share as a percentage. Baseline is 15. */
      operationsSplit: number;
    }
  | {
      type: "range";
      /** Low end of the expected total contract value in USD. */
      baseAmountMin: number;
      /** High end of the expected total contract value in USD. */
      baseAmountMax: number;
      /** Builders' share as a percentage (0-100). Baseline is 85. */
      talentSplit: number;
      /** Cooperative operations share as a percentage. Baseline is 15. */
      operationsSplit: number;
    }
  | {
      type: "hourly";
      /** Hourly rate in USD. Open-ended engagement (no total). */
      hourlyRate: number;
      hourlyRateMax?: number | null;
      minimumOnly?: boolean;
      /** Builders' share as a percentage (0-100). Baseline is 85. */
      talentSplit: number;
      /** Cooperative operations share as a percentage. Baseline is 15. */
      operationsSplit: number;
    }
  | {
      type: "negotiable";
      talentSplit: number;
      operationsSplit: number;
    };

/**
 * A single proposed Builder on a CooperativeQuote — Jamar's Google
 * Doc quote-sheet format canonized. Each Builder carries their own
 * pricing line (fixed / range / hourly), their own timeline, and their
 * own relevance pitch. Aggregate quote total is derived from the sum
 * of picked Builders (see `quote-pricing.ts` deriveAggregatePricing).
 *
 * Strengths / weaknesses (which the historical quote sheet carried
 * as freeform text) are substituted by the on-platform MVP OVR + sub-
 * rating breakdown, surfaced on the TradingCard. Quantified beats
 * freeform for cooperative-facing consistency.
 */
/**
 * One candidate on a job's presentation deck.
 *
 * The jobs-side twin of ProposedBuilder. Denormalised on purpose: a
 * deck sent in January should still read in June exactly as the
 * client read it, even if the person has since changed their rate,
 * their handle or their mind.
 */
export interface PresentedCandidate {
  /** The job_applications row this card came from. */
  applicationId: string;
  /** FK to User.id. */
  userId: string;
  /**
   * The client-facing number, as words: "$60,000 base" or "$75/hr".
   * Set by an admin, not copied from what the candidate asked for.
   * What a candidate wants and what a client is quoted are two
   * different figures and the second one is ours.
   */
  rateHeadline: string;
  /** "base, plus commission" or "contract to hire, 6 months". */
  rateUnit: string;
  /** "Available from 12 January" or "two weeks' notice". */
  availability: string;
  /** Why this person for this seat. One line, admin-authored. */
  rationale?: string;
  /** The trade-off, stated, the same pair a cooperative quote carries. */
  strengths?: string;
  weaknesses?: string;
  /**
   * The resume, as text, with the contact details out. Pulled from the
   * file, read by an admin, then saved here. The file itself never
   * goes to the client. See resume-depersonalize.ts.
   */
  background?: string;
}

/**
 * A client's answer to a candidate deck: who they want to meet. The
 * latest one wins. See drizzle/0073.
 */
export interface CandidateDeckResponse {
  /** job_applications ids, all on the deck when it was sent. */
  picks: string[];
  name: string;
  note?: string;
  respondedAt: string;
}

export interface ProposedBuilder {
  /** FK to User.id — the proposed Builder. */
  userId: string;
  /**
   * Per-Builder pricing. Same fixed / range / hourly discriminated
   * union used previously at quote root. Each Builder is priced on
   * their own line so the aggregate total is a derived sum, not a
   * top-down single number.
   */
  pricing: CooperativeQuotePricing;
  /**
   * Client-facing price saved when the builder payout is grossed up.
   * Older quotes omit this and retain their original client-price shape.
   */
  clientPricing?: CooperativeQuotePricing;
  /**
   * Per-Builder timeline in human terms — e.g. "6 weeks" or "part-
   * time across the engagement." Distinct from `scope.timeline`,
   * which is the engagement-level rhythm (kickoff → close phases).
   */
  timeline: string;
  /**
   * What this Builder is on the hook for, carried from their own bid.
   *
   * Each person on a cooperative quote is quoting something different.
   * A single engagement-level list could not say who owed what, and
   * the detail survived only as prose buried in `pitch`.
   */
  deliverables?: string[];
  /**
   * "Why this person for this project" one-liner. Admin-authored,
   * first-name basis, no jargon. Shown under the Builder's card in
   * the TalentHand.
   *
   * Maps to the positioning line in the Service Provider cell of the
   * quote sheet, e.g. "Extensive portfolio supporting clients from SMB
   * to Enterprise."
   */
  relevance: string;
  /**
   * What this person is good at, and what they are not.
   *
   * ───────────────────────────────────────────────────────────
   * WHY (2026-10-05)
   *
   * These carry most of the weight in a real $BUILD quote sheet and
   * the app had nowhere to put them. The client is choosing between
   * people and wants the trade-offs stated, not a blurb per candidate.
   * Weaknesses are written plainly and honestly — real examples from
   * sent quotes include "Does not code, would need to pair with a web
   * developer" and "No real UX/UI experience" — because a client who
   * cannot see the trade-off cannot make an informed decision, and
   * finds out after they have hired.
   *
   * Admin-authored, like the rest of the framing. A member cannot
   * reasonably be asked to write their own weaknesses for a document
   * that decides whether they get the work.
   * ───────────────────────────────────────────────────────────
   */
  strengths?: string;
  weaknesses?: string;
  /**
   * The "Work Sample(s)" column. A named link plus one line on what it
   * is and what this person did on it, because a bare URL makes the
   * client do the work of figuring out why they are looking at it.
   *
   * Admin-curated rather than carried straight from the bid: most
   * members do not present their own portfolio effectively, which is
   * the same reason the framing is admin-authored.
   */
  workSamples?: { label: string; url?: string; context: string }[];
  /**
   * The member's proposal text, as submitted or as edited on the
   * compile form. Admin-facing reference only.
   *
   * ───────────────────────────────────────────────────────────
   * WHY IT IS NOT CLIENT-FACING (2026-10-05)
   *
   * Neither sent $BUILD quote sheet has a column for a proposal. What
   * the client reads is the extraction: relevance, strengths,
   * trade-offs, deliverables and work samples.
   *
   * The reason is not length. A member writing about themselves is
   * selling themselves, and some of what they write points away from
   * the cooperative: a real bid argued at length for hiring an agency
   * over a solo consultant, complete with a bench and a replacement
   * guarantee. On that firm's own site it is good positioning. Printed
   * inside an FM quote sheet it is an argument for the client to go
   * straight to them. Nobody does this carelessly; everybody pitching
   * does it, and noticing is the job.
   * ───────────────────────────────────────────────────────────
   */
  pitch?: string;
  /**
   * True when an admin put this person on the quote rather than the
   * person having bid for the work (#207).
   *
   * ───────────────────────────────────────────────────────────
   * WHY IT IS STORED (2026-10-24)
   *
   * An ask and a decision look identical once they are both numbers
   * and a name on a card, and they carry different weight. "They bid
   * $65/hr for this" is their position. "We approached them at
   * $65/hr" is ours. Six months into a renegotiation that difference
   * is the whole argument, and nothing else in the stored quote
   * records it.
   *
   * Carried in the quote data rather than looked up from the
   * application row, because the quote is the frozen record of what
   * was sent and should not need a join to a mutable table to say
   * what it was.
   *
   * NOT rendered on the client-facing card. The client is choosing
   * between people on the merits; "we went and found this one" is
   * internal provenance, not a selling point or a caveat.
   * ───────────────────────────────────────────────────────────
   */
  adminAdded?: boolean;
}

export interface CooperativeQuote {
  id: string;
  /** Tokenized client access — the URL slug. */
  clientToken: string;
  /** The engagement this quote proposes. */
  projectId: string;
  /**
   * Display label for the client team — human-readable name shown in
   * the quote header. Doesn't need to match `Project.clientId` if the
   * client goes by different marks internally vs externally.
   */
  clientDisplayName: string;
  /**
   * Proposed builders for the engagement — the canonized replacement
   * for the historical Google Doc "service provider" rows. Each entry
   * carries per-Builder pricing + timeline + relevance so the client
   * assembles their hand from priced options. Order matters — first
   * entry is the recommended lead, but the client is free to choose
   * any of them (multi-role selection is supported once wired).
   *
   * Rendered as face-down cards on reveal; flipping surfaces the
   * TradingCard identity and the per-Builder quote line beneath.
   */
  proposedBuilders: ProposedBuilder[];
  /** Scope block — what the crew delivers. */
  scope: {
    /** One-paragraph scope summary. The engagement in prose. */
    summary: string;
    /**
     * Deliverables that belong to the engagement rather than to any one
     * Builder. Optional, and usually empty.
     *
     * ───────────────────────────────────────────────────────────
     * WHY (2026-10-05)
     *
     * This was the only place deliverables existed, and it was
     * required. Four Builders each bid their own scope and compiling
     * flattened all of it into one hand-typed list, which lost the
     * thing a client most wants to know: who owes what. Deliverables
     * now live on each ProposedBuilder, carried from what that person
     * actually bid. This field is what is left over for anything that
     * genuinely spans the whole crew.
     * ───────────────────────────────────────────────────────────
     */
    deliverables?: string[];
    /**
     * Engagement-level timeline. REMOVED — see the comment above and
     * `quoteTimelineComponents`. Nothing about the shape of the work is
     * real until the client picks their crew, so the engagement
     * timeline is derived from the selected Builders' own timelines
     * rather than authored up front. Kept optional only so quotes
     * compiled before 2026-10-05 still parse.
     *
     * @deprecated Do not write. Read only for historical rows.
     */
    timeline?: string;
  };
  /**
   * Status lifecycle:
   *   - draft    : admin authored, not yet dispatched
   *   - sent     : magic-link dispatched to client
   *   - viewed   : client opened the surface at least once
   *   - approved : client approved + selected their lead
   *   - declined : client declined the quote
   */
  status: "draft" | "sent" | "viewed" | "approved" | "declined";
  /** ISO timestamp — when the magic-link was dispatched. */
  sentAt: string | null;
  /** ISO timestamp — first client visit. */
  viewedAt: string | null;
  /** ISO timestamp — client's approve/decline decision. */
  decidedAt: string | null;
  /** ISO timestamp — quote authored. */
  createdAt: string;
  /** Admin who authored the quote. */
  createdByUserId: string;
  /**
   * Client's chosen lead builder — set on approval. Null while
   * status is pre-approval or when the client declined without
   * selection.
   */
  selectedLeadUserId: string | null;
  /**
   * Task #45 — client contact info captured at approve-time so the
   * dual-envelope SOW dispatch has an address to send the Documenso
   * envelope to. Null until the client approves; magic-link quote
   * viewing is otherwise anonymous.
   */
  clientContactEmail?: string | null;
  clientContactName?: string | null;
  /** Documenso envelope id for the client-facing SOW. */
  clientSowDocumensoId?: string | null;
  /** Documenso envelope id for the talent engagement confirmation. */
  talentEngagementDocumensoId?: string | null;
  /** When both envelopes were dispatched from approveCooperativeQuote. */
  sowDispatchedAt?: string | null;
  /** When the client completed their SOW signature (webhook-updated). */
  sowClientSignedAt?: string | null;
  /** When the lead talent completed their engagement signature. */
  sowTalentSignedAt?: string | null;
}

// ──────────────────────────────────────────────────────────────────────
//  Cooperative Receipt — post-project client-facing artifact
// ──────────────────────────────────────────────────────────────────────

/**
 * Post-project receipt shown to clients after a contract settles.
 *
 * The gated proof-of-improvement layer: instead of the cooperative
 * shouting economic advantages on marketing surfaces, they show up
 * here as a receipt clients see AFTER the engagement. Turns the
 * model's integrity into a retention + CX artifact rather than a
 * marketing brag.
 *
 * Access is tokenized (`clientToken`) — the client receives a
 * magic-link at project settlement. No account needed; the token is
 * the credential. Mirrors the pattern used for /invoices/[token] and
 * /proposals/[token].
 *
 * Contents map directly to the cooperative's differentiated
 * commitments: cash flow to the people who did the work, delivery
 * integrity, honest peer review, continuity beyond the transaction.
 *
 * Production posture: generated automatically when a project's
 * `settlementStatus` flips to `distributed`, with a signed magic-link
 * dispatched to the client contact. Sandbox seeds a couple examples.
 */
export interface CooperativeReceipt {
  id: string;
  /** Tokenized client access — the URL slug. */
  clientToken: string;
  /** The engagement this receipt describes. */
  projectId: string;
  /** Builders' share of contract value, expressed as a percentage
   *  0-100. Baseline cooperative rule is 85%; individual receipts
   *  reflect the actual distribution once settled. */
  cashFlowPct: number;
  /** Hours elapsed from client RFP submission to first matched crew
   *  presented — a delivery-speed signal that costs nothing to
   *  measure honestly. */
  timeToMatchHours: number;
  /** Delivery-integrity signal — milestones the crew hit on schedule
   *  divided by milestones scoped. */
  milestonesHit: number;
  milestonesTotal: number;
  /** Aggregate peer-review OVR delta earned by the crew during this
   *  engagement. Reads as "how the crew held up under peer scrutiny
   *  on this project." */
  crewPeerReviewOvrDelta: number;
  /**
   * "What the crew shipped after you" — subsequent project IDs the
   * same builders worked on. Turns a transactional receipt into
   * an ongoing story: the client's engagement helped fund the next
   * thing these builders built.
   */
  subsequentProjectIds: string[];
  /** ISO date the receipt was generated. */
  generatedAt: string;
  /** Optional Collaborator Card token ID — phase 3 mint flex. Null
   *  when the client hasn't claimed one (or when we haven't enabled
   *  the mint yet). */
  collaboratorCardTokenId: string | null;
}

// ──────────────────────────────────────────────────────────────────────
//  Invite links (admin-issued signup links for beta / handoff cohorts)
// ──────────────────────────────────────────────────────────────────────

/**
 * Admin-issued invite link. Sandbox: the code is displayed in-admin
 * for manual send. Production: dispatched to `targetEmail` via the
 * chosen email provider (see production-swap-checklist §7c).
 *
 * Consumption flips `consumedAt` + `consumedByUserId` and writes a
 * `user.invite_consumed` audit entry. Revocation flips `revokedAt`
 * before consumption; expired invites cannot be consumed.
 */
export interface InviteLink {
  id: string;
  /** URL-safe opaque token embedded in the signup link. */
  code: string;
  /** Where the invite is intended to be sent. */
  targetEmail: string;
  /** Tier to grant on consumption. */
  targetTier: MembershipTier;
  /** Optional preset name for onboarding UX. */
  targetName: string | null;
  /** Optional free-form note (why this person, which lens they cover). */
  note: string | null;
  /** Who issued the invite. */
  createdByUserId: string;
  createdAt: string;
  /** ISO expiry; production enforces on the redemption route. */
  expiresAt: string;
  /** ISO consumption time, or null if unused. */
  consumedAt: string | null;
  /** UserId created (or matched) by consumption. Null until consumed. */
  consumedByUserId: string | null;
  /** ISO revocation time, or null if not revoked. */
  revokedAt: string | null;
  revokedReason: string | null;
}

// ──────────────────────────────────────────────────────────────────────
//  $BUILD vouchers (off-chain claim mirror against the real token)
// ──────────────────────────────────────────────────────────────────────

/**
 * Total voucher supply cap — matches the real $BUILD token's fixed
 * supply. Vouchers are the platform's off-chain accounting mirror
 * of the token: every earning event that would issue $BUILD issues
 * a voucher, and once the real token is under a multisig contract
 * (or a fresh spin-up if the dispute resolves that way), vouchers
 * batch-swap 1:1 into real $BUILD.
 *
 * The cap is enforced at issuance time — the sum of all
 * non-forfeited vouchers can never exceed this number. Runs in the
 * server action's supply guard (`supply-cap.ts`) so the cooperative
 * cannot over-issue relative to the on-chain reality it will
 * eventually settle into.
 */
export const BUILD_VOUCHER_SUPPLY_CAP = 10_000_000;

/**
 * What triggered the voucher issuance. Same coarse categories used
 * on TokenTransaction so the two ledgers stay in sync — a voucher
 * with sourceRefId pointing at a TokenTransaction should share the
 * same sourceType label. Kept as a discrete enum (not free text) so
 * the admin ledger can filter and aggregate cleanly.
 *
 * These are the ACTIVITY SOURCES that trigger issuance, not a
 * fixed percentage split — the split follows collected revenue
 * per the opportunities-page formula (see build-vision.md /
 * "Contribution vectors" for the corrected framing).
 */
export type BuildVoucherSourceType =
  | "project_completion"
  | "referral"
  | "collaboration"
  | "governance"
  | "admin_grant";

export const BUILD_VOUCHER_SOURCE_TYPE_LABELS: Record<
  BuildVoucherSourceType,
  string
> = {
  project_completion: "Project completion",
  referral: "Referral",
  collaboration: "Collaboration",
  governance: "Governance",
  admin_grant: "Admin grant",
};

/**
 * Lifecycle for a single voucher row.
 *
 *  - unswapped:    default state after issuance. Holder has the
 *                  claim but no swap action has been initiated.
 *  - pending_swap: holder (or admin on their behalf) has queued the
 *                  voucher for the next batch-swap window. Real
 *                  token transfer is expected but not yet executed.
 *  - swapped:      batch executed. `swappedToTxHash` is populated
 *                  with the on-chain transaction hash for
 *                  round-tripping into a block explorer.
 *  - forfeited:    admin reclaimed the voucher (covenant violation
 *                  resolution, dispute outcome, etc.). Original
 *                  TokenTransaction stays for the historical
 *                  record; the voucher is no longer swappable and
 *                  no longer counts against the supply cap.
 */
export type BuildVoucherSwapStatus =
  | "unswapped"
  | "pending_swap"
  | "swapped"
  | "forfeited";

export const BUILD_VOUCHER_SWAP_STATUS_LABELS: Record<
  BuildVoucherSwapStatus,
  string
> = {
  unswapped: "Unswapped",
  pending_swap: "Pending swap",
  swapped: "Swapped",
  forfeited: "Forfeited",
};

/**
 * A single voucher row = an off-chain accounting mirror of one
 * earning event's redeemable claim on real $BUILD.
 *
 * Relationship to TokenTransaction:
 *   - TokenTransaction is the LOG of what was earned (activity,
 *     project, comp stage, withhold reason).
 *   - Voucher is the LEDGER of what is claimable (accounting for
 *     the 10M supply cap, swap lifecycle, forfeiture).
 *   - When issuance fires alongside a TokenTransaction, the voucher
 *     carries that transaction's id in `sourceRefId` so admin can
 *     round-trip between the two.
 *   - Some TokenTransactions do NOT produce a voucher immediately
 *     (bonus_withheld holds off issuance until the bonus is
 *     released), and some voucher issuance has no upstream
 *     TokenTransaction (admin_grant for OG backfill after the
 *     unmatched-holder reconciliation).
 *
 * Amount is stored as string because Postgres numeric(18,8) round-
 * trips through Drizzle as a string. Matches the TokenTransaction
 * convention. Supply-cap arithmetic sums via Number() coercion; safe
 * because the cap (10M with 8 decimals = 1e15) sits comfortably
 * under Number.MAX_SAFE_INTEGER.
 */
export interface BuildVoucher {
  id: string;
  userId: string;
  /** numeric(18,8) as string. */
  amount: string;
  sourceType: BuildVoucherSourceType;
  /** TokenTransaction.id if this voucher mirrors a specific earning
   *  event; null for admin_grant issuance and legacy backfill. */
  sourceRefId: string | null;
  swapStatus: BuildVoucherSwapStatus;
  /** On-chain tx hash from the batch-swap that settled this
   *  voucher. Null unless swapStatus === "swapped". */
  swappedToTxHash: string | null;
  swappedAt: string | null;
  issuedAt: string;
  notes: string | null;
  /** Admin who issued (or system-initiated if null). */
  issuedByUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

// ──────────────────────────────────────────────────────────────────────
//  Agreements (signed paperwork registry)
// ──────────────────────────────────────────────────────────────────────

/**
 * The kinds of paper the cooperative tracks. Every signed document
 * that meaningfully changes a person's relationship to Future Modern
 * gets one of these types. Add new types cautiously — the point of
 * the registry is to be the single source of truth for "what did this
 * person actually agree to, in writing, and when." Deprecated types
 * stay in the union so historical entries keep resolving.
 *
 *  - talent_data:         basic profile / talent-data release (opt-in
 *                         to appear in the cooperative directory + be
 *                         matched into RFP shortlists)
 *  - membership_covenant: the cooperative covenant a Member signs on
 *                         promotion from Partner (versioned)
 *  - loi:                 letter of intent (pre-contract), typically
 *                         issued during scoping conversations
 *  - seller_agreement:    marketplace seller terms (governs a member
 *                         listing products in the cooperative store)
 *  - contributor_agreement: catch-all for contributor-side agreements
 *                         that don't fit the more specific buckets
 *  - sow:                 a contract's executed statement of work,
 *                         filed automatically once the client and the
 *                         account owner have both signed it (contract
 *                         flow PR 5). Carries projectId.
 *  - other:               anything not yet enumerated; use `notes` to
 *                         describe. Migrate to a proper type once a
 *                         pattern emerges.
 */
export type AgreementType =
  | "talent_data"
  | "membership_covenant"
  | "loi"
  | "seller_agreement"
  | "contributor_agreement"
  | "sow"
  | "other";

export const AGREEMENT_TYPE_LABELS: Record<AgreementType, string> = {
  talent_data: "Talent data release",
  membership_covenant: "Membership covenant",
  loi: "Letter of intent",
  seller_agreement: "Seller agreement",
  contributor_agreement: "Contributor agreement",
  sow: "Statement of work",
  other: "Other",
};

/**
 * How the agreement was signed. Tracked so admin can reconcile
 * against the source of truth (an Adobe Sign envelope, a DocuSign
 * envelope, a countersigned PDF stored in the repo, etc.) without
 * guessing.
 *
 *  - adobesign / docusign: signed through the named e-sign provider;
 *                          `externalRef` holds the envelope/agreement
 *                          identifier for round-tripping.
 *  - manual:               signed on paper or as a countersigned PDF
 *                          filed manually. `storageUrl` points at
 *                          the archived file.
 *  - in_app:               signed in-product via a click-through
 *                          modal (reserved — not built yet; will be
 *                          used for the talent_data release at
 *                          onboarding).
 *  - other:                anything else; use `notes` to describe.
 */
export type AgreementProvider =
  | "adobesign"
  | "docusign"
  | "documenso"
  | "manual"
  | "in_app"
  | "other";

export const AGREEMENT_PROVIDER_LABELS: Record<AgreementProvider, string> = {
  adobesign: "Adobe Sign",
  docusign: "DocuSign",
  documenso: "Documenso (self-hosted)",
  manual: "Manual (paper / PDF)",
  in_app: "In-app click-through",
  other: "Other",
};

/**
 * State machine for a document routed through Documenso for signature.
 * Mirrors the enum on both invoices.signatureStatus and
 * agreements.signatureStatus in Postgres. Null means no signature was
 * ever requested for this row.
 *
 * State transitions (canonical):
 *   pending → sent → viewed → completed
 *                  ↘ rejected
 *   any → voided (sender cancels the envelope)
 */
export type SignatureStatus =
  | "pending"
  | "sent"
  | "viewed"
  | "completed"
  | "rejected"
  | "voided";

export const SIGNATURE_STATUS_LABELS: Record<SignatureStatus, string> = {
  pending: "Pending send",
  sent: "Sent — awaiting signature",
  viewed: "Viewed by signer",
  completed: "Signed",
  rejected: "Rejected by signer",
  voided: "Voided",
};

/**
 * A single signed-agreement record. One row = one signature event
 * for one user against one document version. If a Member signs a
 * revised covenant, that is a NEW row (the prior row stays for the
 * historical record). This is the primitive gates read against when
 * they need to answer "does this member have a current, valid
 * signature on `talent_data`?"
 *
 * Storage:
 *  - The actual signed artifact lives outside the DB — either at
 *    the provider (Adobe Sign / DocuSign) or in the repo under
 *    `Future Modern/deliverables/legal/signed-agreements/` using
 *    the ISO-date naming pattern established for Rob Turley's LOI.
 *  - `storageUrl` is the pointer. For provider-hosted agreements,
 *    it can be a deep link into the provider console; for filed
 *    PDFs, it's the repo-relative path.
 *  - `externalRef` is the provider-native identifier (envelope ID,
 *    agreement ID) when applicable, otherwise null.
 *
 * OG onboarding path:
 *  - An on-chain $BUILD holder MAY exist with no matching Agreement
 *    row here. That is not a violation — it means an original
 *    contributor from before the registry existed. The admin
 *    Agreements surface flags these ("unmatched holder → OG
 *    onboarding needed") so the cooperative can reach out, get them
 *    caught up on current paperwork (talent_data + membership
 *    covenant at minimum), and formalize the relationship. Do NOT
 *    treat missing agreement as forfeited standing for pre-registry
 *    holders — it's an onboarding backlog signal, not a compliance
 *    failure.
 */
/**
 * An outside party we have paperwork with. Not a member, and not
 * trying to be: a client contact, a partner firm, anyone who signs a
 * mutual NCNDA. Kept on file so the same firm across several
 * agreements is one record.
 */
export interface Counterparty {
  id: string;
  /** The identity. Lowercased on write. */
  email: string;
  name: string;
  company: string | null;
  notes: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface Agreement {
  id: string;
  /**
   * The member who signed, when it is a member.
   *
   * NULL for an outside counterparty. This was `string` and NOT NULL
   * with a foreign key, and the webhook stored `ncnda:<email>` here
   * for NCNDA signers, which could not satisfy the constraint. Every
   * NCNDA insert threw and none were recorded. See migration 0025.
   */
  userId: string | null;
  /** Set instead of userId when the signer is not an FM member. */
  counterpartyId: string | null;
  agreementType: AgreementType;
  /** The contract an executed SOW governs (contract flow PR 5). */
  projectId?: string | null;
  /** The executed SOW version this row files. */
  sowVersionId?: string | null;
  /** Version string for the document itself — e.g. "1.0", "2026-04",
   *  "v2-post-multisig". Lets the covenant evolve without losing the
   *  historical trail. Providers rarely surface this cleanly; the
   *  cooperative maintains it. */
  version: string;
  /** When the countersigned event actually happened (ISO). NOT when
   *  the row was created in the registry.
   *
   *  NULL while an envelope is out for signature. Rows are created at
   *  SEND time now, so "who has not signed yet" is answerable, and a
   *  row that has not come back has no signature date to report. */
  signedAt: string | null;
  provider: AgreementProvider;
  /** Provider-native identifier (Adobe Sign envelope ID, DocuSign
   *  envelope ID, etc.). Null for manual / in_app entries. */
  externalRef: string | null;
  /** Repo-relative path or provider deep link. Null only for edge
   *  cases where the signed artifact was destroyed / not archived —
   *  those rows should be flagged in `notes`. */
  storageUrl: string | null;
  /** Free-form context — countersignature dates for asymmetric
   *  signatures, cross-reference notes, redline commentary. */
  notes: string | null;
  /**
   * Documenso envelope id when provider === "documenso". Null for
   * other providers (their envelope handle lives in `externalRef`
   * per pre-Documenso convention).
   */
  documensoEnvelopeId: string | null;
  /**
   * Current signature-workflow state — null when no signature was ever
   * requested through Documenso for this row (legacy providers +
   * manual entries). Populated by the send-for-signature action and
   * advanced by the Documenso webhook.
   */
  signatureStatus: SignatureStatus | null;
  /** ISO timestamp when signatureStatus first flipped to "completed". */
  signatureCompletedAt: string | null;
  /** Admin who logged the row into the registry (not necessarily
   *  the signer). Null for system-initiated imports. */
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

// ──────────────────────────────────────────────────────────────────────
//  Audit log (SOC 2 CC7.2 / ISO 27001 A.12.4 — Logging and Monitoring)
// ──────────────────────────────────────────────────────────────────────

/**
 * Domain-neutral action verbs for the audit log. Intentionally coarse —
 * every security/financial/compliance-adjacent mutation writes an entry
 * with one of these verbs plus a resourceKind + resourceId + before/after
 * snapshot. Not intended to enumerate every product action; product-level
 * telemetry lives elsewhere.
 *
 * When adding a new verb, keep it in the past-tense infinitive form and
 * document it below so the compliance surface can render it.
 */
export type AuditLogAction =
  // Authentication / session
  | "user.signed_in"
  | "user.signed_out"
  | "user.failed_signin"
  // Identity + membership
  | "user.created"
  | "user.membership_tier_changed"
  | "user.profile_public_toggled"
  | "user.artist_mode_changed"
  | "user.data_participation_changed"
  | "user.admin_flag_changed"
  | "user.suspended"
  | "user.reactivated"
  /**
   * Hard delete. The entry outlives the row it describes, which works
   * because auditLogEntries.actorUserId and resourceId carry no foreign
   * key to users.id. `before` holds the full snapshot for that reason.
   */
  | "user.deleted"
  | "user.invited"
  | "user.invite_revoked"
  | "user.invite_consumed"
  // MVP / scoring / compliance
  | "mvp.sub_rating_set"
  | "mvp.compliance_penalty_applied"
  | "mvp.compliance_penalty_rescinded"
  | "mvp.provisional_promoted"
  | "mvp.provisional_demoted"
  // Peer reviews. Void and restore only; an admin cannot edit what a
  // reviewer said or scored, because that would be editing standing.
  | "peer_review.voided"
  | "peer_review.restored"
  // Recognition + canonization
  | "recognition.selected"
  | "recognition.revoked"
  | "canonization.frozen"
  | "canonization.caption_updated"
  | "canonization.phygital_requested"
  // Cohort onboarding spotlights (forward-looking editorial rail)
  // Trash bin. Three distinct verbs rather than one reused status
  // change — the audit log is the record of what happened, and
  // "purged" and "trashed" are not the same event to anyone reading
  // it later.
  | "project.edited"
  | "proposal.edited_by_admin"
  | "proposal.removed_from_queue"
  | "proposal.restored_to_queue"
  | "project.trashed"
  | "project.restored"
  | "project.purged"
  | "cohort.spotlight_created"
  | "cohort.spotlight_removed"
  // Cooperative Receipts (post-project client-gated artifact)
  | "receipt.generated"
  | "receipt.removed"
  // Cooperative Quotes (pre-project client-gated artifact)
  | "quote.created"
  | "quote.draft_saved"
  | "quote.sent"
  | "quote.removed"
  | "quote.returned_to_draft"
  | "quote.builder_replaced"
  | "engagement.roles_set"
  | "quote.approved"
  | "quote.signature_document_withdrawn"
  | "quote.signature_on_withdrawn_document"
  | "quote.awarded"
  | "quote.award_unwound"
  | "quote.declined"
  | "candidate_deck.answered"
  | "candidate_deck.packet_changed"
  // Circumvention review
  | "profile.disclosure_reviewed"
  | "profile.disclosure_fix_requested"
  | "profile.hidden_pending_fix"
  // Inbound admission decisions. Applies to every kind that is a
  // request to be let in (talent, partner, store), not to demand
  // inbound, which is a pipeline rather than a yes or no.
  | "inbound.approved"
  | "inbound.rejected"
  // Contracts + compensation
  | "project.member_assigned"
  | "project.member_unassigned"
  | "rfp.approved"
  | "rfp.rejected"
  | "contract.base_released"
  | "contract.feedback_link_issued"
  /**
   * The client's tracker link. Issued and revoked separately, because
   * "they lost the email" and "that link reached the wrong person" are
   * different events and the log should be able to tell them apart.
   */
  | "contract.tracker_link_issued"
  | "contract.tracker_link_revoked"
  /**
   * A milestone corrected after the fact: dates, owner, title.
   *
   * Audited because it is the one action that can make a late
   * engagement look punctual. Fixing a typo and rewriting history are
   * the same keystrokes, and the difference lives entirely in the
   * intent, so the entry records what each field was and what it
   * became.
   */
  | "milestone.edited"
  /**
   * Admin owners set on a contract on its own, outside a full project
   * edit. The 12% operations pool is allocated from that list at
   * settlement, so changing it changes who gets paid.
   */
  | "project.owners_changed"
  /**
   * Portfolio and the case-study opt-in.
   *
   * Consent is audited separately from publishing because they are
   * different claims. "The client agreed" is a fact about a
   * conversation; "it went live" is a fact about the website, and when
   * a client asks why their project is on a public page the useful
   * answer needs both.
   */
  | "portfolio.entry_created"
  | "portfolio.entry_updated"
  | "portfolio.client_consent_recorded"
  | "portfolio.client_consent_revoked"
  | "portfolio.published"
  | "portfolio.unpublished"
  | "contract.bonus_released"
  | "contract.bonus_reclaimed"
  | "contract.bonus_reconciled"
  | "contract.review_slot_set"
  | "contract.disposition_set"
  | "contract.listing_withdrawn"
  | "contract.listing_relisted"
  | "contract.review_round_opened"
  | "contract.review_round_closed"
  | "contract.review_nudge_sent"
  | "contract.revenue_split_recorded"
  // Bookings + calendar (cross-tier)
  | "booking.request_created"
  | "booking.request_approved"
  | "booking.request_declined"
  | "booking.confirmed"
  | "booking.cancelled"
  // Data lifecycle / privacy
  | "data.subject_export_requested"
  | "data.subject_erasure_requested"
  | "data.record_hard_deleted"
  // EPK + testimonial (public co-brand actions)
  | "epk.approved"
  | "epk.revision_requested"
  | "testimonial.published"
  | "testimonial.unpublished"
  // Signed-agreements registry
  | "agreement.created"
  | "agreement.updated"
  | "agreement.removed"
  | "agreement.imported"
  // Documenso signature workflow (resourceKind distinguishes agreement
  // vs invoice; verbs are shared across both surfaces)
  | "document.signature_requested"
  | "document.signature_viewed"
  | "document.signature_completed"
  | "document.signature_rejected"
  | "document.signature_voided"
  // $BUILD voucher ledger (off-chain claim mirror)
  | "voucher.issued"
  | "voucher.issued_from_settlement"
  | "voucher.marked_pending_swap"
  | "voucher.swapped"
  | "voucher.forfeited"
  // Contract Reserve Pool (Tier 27)
  | "reserve.credited"
  | "reserve.bonus_released"
  | "reserve.replacement_paid"
  | "reserve.rebate_issued"
  | "reserve.peer_coverage_distributed"
  | "reserve.recovery_routed"
  | "composite.computed"
  // Partner referrals (#267)
  | "partner_referral.logged"
  | "partner_referral.converted"
  | "partner_referral.declined"
  // Admin config
  | "config.setting_changed"
  | "config.access_reviewed"
  // Public apply/bid + inbound triage bridges (tasks #30, #43)
  | "user.applied"
  | "inbound.promoted_to_invite"
  | "inbound.merged_into_account"
  | "timesheet.entry_logged"
  | "timesheet.issued"
  | "inbound.tag_proposed"
  | "inbound.tag_accepted"
  | "inbound.tag_rejected"
  | "rfp.dispatched"
  /**
   * An admin put a named Builder on an RFP who never bid for it
   * (#207). Separate from rfp.dispatched, which is the normal
   * invitation to bid: this one records that no bid was asked for,
   * and the terms on the row are the admin's figures rather than the
   * member's own.
   */
  | "rfp.builder_added_outside_applications"
  // Client SOW dual-envelope dispatch (task #45)
  | "sow.dispatched"
  | "sow.dispatch_failed"
  // A SOW sent from Documenso, attached to its contract (PR 3)
  | "sow.attached"
  | "sow.signed_copy_stored"
  | "sow.refreshed_from_documenso"
  | "sow.filed_to_agreements"
  | "contract.sow_waived"
  | "documenso_inbox.dismissed"
  // Payments hub — contributor payout rails (task #63)
  | "payout_method.added"
  | "payout_method.removed"
  | "payout_method.default_changed"
  | "payout.dispatched"
  | "payout.dispatch_failed"
  | "payout.manual_confirmed"
  /**
   * Self-billing (task #107). The cooperative issues the statement and
   * the recipient agrees it or says it is wrong, which is the record an
   * invoice used to stand in for. Both verbs are financial-subset: they
   * are the evidence that a payout was accepted, so they fall under the
   * 7-year retention window rather than the 12-month one.
   */
  | "remittance.acknowledged"
  | "remittance.disputed"
  /**
   * The real Found invoice was attached to this app's record of it
   * (task: source document, 2026-11-03). Financial subset, so it sits
   * under the 7-year retention window: this is the entry that ties a
   * settlement back to the document the client actually paid against.
   */
  | "invoice.source_document_attached"
  /**
   * The invoice was emailed to the client from the app (2026-11-03).
   * Financial subset: this is the record of who was billed, when, and
   * which account they were told to pay into.
   */
  | "invoice.sent_to_client"
  /**
   * An admin recorded, after payment, whose hours a client line billed
   * or that it bills none (2026-12-13, settlement decision 3). The
   * line's amount is unchanged; before/after hold the whole line.
   * Financial subset: it decides how much margin a Builder is paid.
   */
  | "invoice.hours_recorded"
  /**
   * An admin re-ran the collection step on a contract whose payment
   * was recorded but whose collected revenue or reserve credit was not
   * (2026-12-13, Bayu's review of #364). Before/after hold the figure
   * and the invoices credited. Financial subset.
   */
  | "contract.collection_reconciled"
  /**
   * An admin said which Builder pending terms that named nobody were
   * offered to (attributeEngagementTerms, 2026-12-17, review of PR 369).
   * Its own action, not project.member_assigned: nothing was assigned
   * to a project, and drizzle/0070 reads project.member_assigned
   * entries as compose records. Before/after hold the terms row and
   * who it names; the reason says how the admin knows.
   */
  | "contract.terms_attributed";

export const AUDIT_LOG_ACTION_LABELS: Record<AuditLogAction, string> = {
  "user.signed_in": "User signed in",
  "user.signed_out": "User signed out",
  "user.failed_signin": "Failed sign-in attempt",
  "user.created": "User created",
  "user.membership_tier_changed": "Membership tier changed",
  "user.data_participation_changed":
    "Tier-2 data participation opt-in changed",
  "user.profile_public_toggled": "Profile visibility toggled",
  "user.artist_mode_changed": "Artist status changed",
  "user.admin_flag_changed": "Admin flag changed",
  "user.suspended": "Account suspended",
  "user.reactivated": "Account reactivated",
  "user.deleted": "Account permanently deleted",
  "user.invited": "Invite issued",
  "user.invite_revoked": "Invite revoked",
  "user.invite_consumed": "Invite consumed",
  "mvp.sub_rating_set": "MVP sub-rating set",
  "mvp.compliance_penalty_applied": "Compliance penalty applied",
  "mvp.compliance_penalty_rescinded": "Compliance penalty rescinded",
  "peer_review.voided": "Peer review voided",
  "peer_review.restored": "Peer review reinstated",
  "mvp.provisional_promoted": "Provisional promoted",
  "mvp.provisional_demoted": "Provisional demoted",
  "recognition.selected": "Recognition selected",
  "recognition.revoked": "Recognition revoked",
  "canonization.frozen": "Canonization frozen",
  "canonization.caption_updated": "Canonization caption updated",
  "canonization.phygital_requested": "Phygital canon card requested",
  "project.edited": "Listing edited",
  "proposal.edited_by_admin": "Proposal edited by admin",
  "proposal.removed_from_queue": "Proposal removed from the queue",
  "proposal.restored_to_queue": "Proposal restored to the queue",
  "project.trashed": "Project moved to trash",
  "project.restored": "Project restored from trash",
  "project.purged": "Project permanently deleted",
  "cohort.spotlight_created": "Cohort spotlight created",
  "cohort.spotlight_removed": "Cohort spotlight removed",
  "receipt.generated": "Cooperative Receipt generated",
  "receipt.removed": "Cooperative Receipt removed",
  "quote.created": "Cooperative Quote created",
  "quote.draft_saved": "Cooperative Quote draft saved",
  "quote.sent": "Cooperative Quote sent to client",
  "quote.removed": "Cooperative Quote removed",
  "quote.returned_to_draft": "Cooperative Quote pulled back to draft",
  "quote.builder_replaced": "Builder swapped on a draft quote",
  "engagement.roles_set": "Roles set on an engagement",
  "quote.approved": "Cooperative Quote approved by client",
  "quote.signature_document_withdrawn": "Quote signing document withdrawn",
  "quote.signature_on_withdrawn_document": "Client signed a withdrawn quote document",
  "quote.awarded": "Crew awarded from an approved quote",
  "quote.award_unwound": "Award reversed when the client reopened the quote",
  "quote.declined": "Cooperative Quote declined by client",
  "candidate_deck.answered": "Client picked candidates to meet",
  "candidate_deck.packet_changed": "Proposal packet on a candidate deck changed",
  "profile.disclosure_reviewed": "Profile disclosure reviewed, no action",
  "profile.disclosure_fix_requested": "Member asked to fix their profile text",
  "profile.hidden_pending_fix": "Profile hidden from discovery pending a fix",
  "inbound.approved": "Inbound application approved",
  "inbound.rejected": "Inbound application rejected",
  "project.member_assigned": "Member assigned to engagement directly",
  "project.member_unassigned": "Member removed from engagement",
  "rfp.approved": "RFP approved",
  "rfp.rejected": "RFP rejected",
  "contract.base_released": "Base pay released",
  "contract.feedback_link_issued": "Client questionnaire link issued",
  "contract.tracker_link_issued": "Client tracker link issued",
  "contract.tracker_link_revoked": "Client tracker link revoked",
  "milestone.edited": "Milestone corrected",
  "project.owners_changed": "Contract owners changed",
  "portfolio.entry_created": "Added to portfolio",
  "portfolio.entry_updated": "Portfolio write-up edited",
  "portfolio.client_consent_recorded": "Client agreed to be shown publicly",
  "portfolio.client_consent_revoked": "Client consent withdrawn",
  "portfolio.published": "Published as a case study",
  "portfolio.unpublished": "Case study taken down",
  "contract.bonus_released": "Bonus released",
  "contract.bonus_reconciled": "Bonus Margin reconciled",
  "contract.review_slot_set": "Review slot assigned",
  "contract.disposition_set": "Disposition set",
  "contract.listing_withdrawn": "Listing taken down",
  "contract.listing_relisted": "Listing put back",
  "contract.review_round_opened": "Review round opened",
  "contract.review_round_closed": "Review round closed",
  "contract.review_nudge_sent": "Review nudge sent",
  "contract.bonus_reclaimed": "Bonus reclaimed",
  "contract.revenue_split_recorded": "Revenue split recorded",
  "booking.request_created": "Booking requested",
  "booking.request_approved": "Booking approved",
  "booking.request_declined": "Booking declined",
  "booking.confirmed": "Booking confirmed",
  "booking.cancelled": "Booking cancelled",
  "data.subject_export_requested": "Data subject export requested",
  "data.subject_erasure_requested": "Data subject erasure requested",
  "data.record_hard_deleted": "Record hard-deleted",
  "epk.approved": "EPK approved (published)",
  "epk.revision_requested": "EPK revision requested",
  "testimonial.published": "Testimonial published",
  "testimonial.unpublished": "Testimonial unpublished",
  "agreement.created": "Signed agreement logged",
  "agreement.updated": "Signed agreement updated",
  "agreement.removed": "Signed agreement removed",
  "agreement.imported": "Signed agreement imported from provider",
  "document.signature_requested": "Signature envelope sent (Documenso)",
  "document.signature_viewed": "Signer opened the envelope (Documenso)",
  "document.signature_completed": "Signature completed (Documenso)",
  "document.signature_rejected": "Signer rejected the envelope (Documenso)",
  "document.signature_voided": "Signature envelope voided (Documenso)",
  "voucher.issued": "$BUILD voucher issued",
  "voucher.issued_from_settlement": "$BUILD issued for a settlement that missed it",
  "voucher.marked_pending_swap": "$BUILD voucher marked pending swap",
  "voucher.swapped": "$BUILD voucher swapped for real token",
  "voucher.forfeited": "$BUILD voucher forfeited",
  "reserve.credited": "Contract reserve credited",
  "reserve.bonus_released": "Reserve bonus released to contributor",
  "reserve.replacement_paid": "Reserve paid replacement contractor",
  "reserve.rebate_issued": "Reserve issued client rebate",
  "reserve.peer_coverage_distributed": "Reserve peer-coverage distributed",
  "reserve.recovery_routed": "Reserve residual routed to Engagement Recovery Pool",
  "composite.computed": "Triangulated composite computed for contributor",
  "partner_referral.logged": "Partner referral logged",
  "partner_referral.converted": "Partner referral converted (revshare due)",
  "partner_referral.declined": "Partner referral declined",
  "config.setting_changed": "Config setting changed",
  "config.access_reviewed": "Access review completed",
  "user.applied": "Applied to public job or contract",
  "inbound.promoted_to_invite": "Inbound submission promoted to invite",
  "inbound.merged_into_account": "Application carried onto an existing account",
  "timesheet.entry_logged": "Time logged against an engagement",
  "timesheet.issued": "Timesheet issued to the client",
  "inbound.tag_proposed": "Applicant proposed new skill tag",
  "inbound.tag_accepted": "Admin accepted proposed tag into canonical set",
  "inbound.tag_rejected": "Admin rejected proposed tag",
  "rfp.dispatched": "RFP quote-request dispatched to talent",
  "rfp.builder_added_outside_applications":
    "Builder added to an RFP without a bid",
  "sow.dispatched": "SOW dual-envelope dispatched (client + talent)",
  "sow.dispatch_failed": "SOW dual-envelope dispatch failed",
  "sow.attached": "SOW attached to its contract from Documenso",
  "sow.signed_copy_stored": "Signed SOW copy fetched from Documenso and stored",
  "sow.refreshed_from_documenso": "SOW brought up to date with Documenso by an admin",
  "sow.filed_to_agreements": "Executed SOW filed in the agreements registry",
  "contract.sow_waived": "Work allowed before the SOW (returning client)",
  "documenso_inbox.dismissed": "Unassigned Documenso document set aside",
  "payout_method.added": "Payout method added",
  "payout_method.removed": "Payout method removed",
  "payout_method.default_changed": "Default payout method changed",
  "payout.dispatched": "Payout dispatched",
  "payout.dispatch_failed": "Payout dispatch failed",
  "payout.manual_confirmed": "Manual payout confirmed sent",
  "remittance.acknowledged": "Payout statement confirmed by recipient",
  "remittance.disputed": "Payout statement disputed by recipient",
  "invoice.source_document_attached": "Real invoice attached to the record",
  "invoice.sent_to_client": "Invoice emailed to the client",
  "invoice.hours_recorded": "Hours recorded on a paid invoice line",
  "contract.collection_reconciled": "Collected revenue and reserve brought up to date",
  "contract.terms_attributed": "Terms attributed to the Builder they were offered to",
};

/** Coarse resource kinds referenced from audit entries. Keep aligned
 *  with the domain tables — one entry per top-level table. */
export type AuditLogResourceKind =
  | "user"
  | "mvp_score"
  | "mvp_penalty"
  | "recognition"
  | "canonization"
  | "cohort_spotlight"
  | "cooperative_receipt"
  | "cooperative_quote"
  | "invoice"
  | "project"
  /** A bid row. Used by #207's admin-added Builder path. */
  | "project_application"
  | "milestone"
  | "booking"
  | "agreement"
  | "build_voucher"
  | "reserve_pool"
  | "triangulated_composite"
  | "partner_referral"
  | "notification_rule"
  // Inbound queue rows, so an admission decision has a resource to
  // hang off rather than being logged against config.
  | "inbound_submission"
  | "config"
  // Payments hub (task #63)
  | "payout_method"
  | "revenue_split"
  // A SOW version, and an unclaimed Documenso document (PR 3)
  | "sow_version"
  | "documenso_inbox";

/**
 * Append-only audit log entry.
 *
 * Production requirement (per SOC 2 CC7.2 / ISO A.12.4.2): the log store
 * itself must be immutable — no UPDATE or DELETE grants on the underlying
 * table, and a separate replication stream ships entries to a
 * write-once-read-many store within one business day. Retention is at
 * least 12 months for operational review and at least 7 years for
 * financial/regulatory subset (contract/bonus/tier verbs).
 *
 * The sandbox stores entries in-memory in MOCK_AUDIT_LOG. Production
 * replaces with a Drizzle `audit_log` table that has revoked write
 * permissions on non-INSERT operations at the database role level.
 */
export interface AuditLogEntry {
  id: string;
  /** Actor: null for system-initiated events (cron, reconciliation). */
  actorUserId: string | null;
  /** Actor role at the moment of the action — snapshot, not FK, so
   *  historical entries stay meaningful even if the actor's role
   *  changes later. */
  actorRoleSnapshot: "member" | "partner" | "viewer" | "admin" | "system";
  action: AuditLogAction;
  resourceKind: AuditLogResourceKind;
  resourceId: string;
  /**
   * JSON snapshot of the affected fields before the change. Null for
   * creation events. For sign-in verbs, null (no domain state changed).
   */
  before: Record<string, unknown> | null;
  /**
   * JSON snapshot of the affected fields after the change. Null for
   * deletion events. For sign-in verbs, null.
   */
  after: Record<string, unknown> | null;
  /** IP-hint (last-octet-masked in the sandbox and production). Used
   *  for anomaly detection, never for user tracking. */
  ipHint: string | null;
  /** Session identifier hint (opaque, not the actual session token). */
  sessionHint: string | null;
  /** Free-form context — human-readable reason when the action
   *  requires one (e.g. compliance penalty rationale). */
  reason: string | null;
  createdAt: string;
}

// ──────────────────────────────────────────────────────────────
//  Timesheets — drizzle/0049. Reasoning in src/lib/timesheet.ts.
// ──────────────────────────────────────────────────────────────

/** A logged piece of work. The live, editable record. */
export interface TimeEntry {
  id: string;
  projectId: string;
  /** Who did the work. */
  userId: string;
  /** Who typed it in, when that is somebody else. */
  loggedByUserId: string | null;
  /** YYYY-MM-DD. A calendar day, not an instant. */
  workDate: string;
  /** numeric() arrives as a string from node-postgres. See #94. */
  hours: string;
  description: string;
  precision: "exact" | "estimated" | "provisional";
  /** False for no-charge, written-off and unpriced work. */
  billable: boolean;
  exclusionReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * A timesheet issued from those entries. Snapshots its lines, so the
 * figures a client was shown never move. Same rule as remittances.
 */
export interface Timesheet {
  id: string;
  projectId: string;
  /** Null while a draft. Issuing makes it a document. */
  issuedAt: string | null;
  supersedesId: string | null;
  title: string;
  periodStart: string;
  periodEnd: string;
  /** Client-facing gross. The Builder's net is derived, never stored. */
  hourlyRate: string;
  lines: {
    workDate: string;
    description: string;
    hours: number;
    precision: "exact" | "estimated" | "provisional";
  }[];
  excluded: { workDate: string; description: string; reason: string }[];
  totalHours: string;
  totalAmount: string;
  priorHours: string;
  methodNote: string | null;
  invoiceId: string | null;
  clientToken: string | null;
  createdAt: string;
  updatedAt: string;
}


/**
 * What a Builder or a client says about the admin who RAN an
 * engagement, rather than the people who delivered it. drizzle/0052.
 *
 * Dimensions are PM-specific: Craft and Collaboration from the peer
 * set do not describe project management. Null on any axis means the
 * reviewer did not answer it, which is not the middle of the scale.
 */
export interface AdminReview {
  id: string;
  projectId: string;
  subjectUserId: string;
  /** Null for a client, who has a token rather than an account. */
  reviewerUserId: string | null;
  source: "builder" | "client";
  scopeClarity: number | null;
  responsiveness: number | null;
  shieldedFromChurn: number | null;
  /** Builder-only. A client cannot know when talent was paid. */
  paidOnTime: number | null;
  prose: string | null;
  createdAt: string;
}

/** The four axes, with the copy each audience actually sees. */
export const ADMIN_REVIEW_DIMENSIONS = [
  {
    key: "scopeClarity" as const,
    label: "Scope clarity",
    builderHint: "Was it clear what you were being asked to do?",
    clientHint: "Was the proposal clear about what you were buying?",
  },
  {
    key: "responsiveness" as const,
    label: "Responsiveness",
    builderHint: "Did they come back to you when you needed them?",
    clientHint: "Did they come back to you when you needed them?",
  },
  {
    key: "shieldedFromChurn" as const,
    label: "Handling change",
    builderHint: "Did they absorb changes rather than passing them straight through?",
    clientHint: "Were changes handled without drama?",
  },
  {
    key: "paidOnTime" as const,
    label: "Paid on time",
    builderHint: "Did the money arrive when it was supposed to?",
    // Deliberately absent for clients: they cannot know, and asking
    // would invite a guess recorded as a fact.
    clientHint: null,
  },
] as const;
