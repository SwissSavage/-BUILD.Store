/**
 * Drizzle schema — canonical shape mirroring `src/lib/types.ts`.
 *
 * Design conventions:
 *   - Table names are snake_case Postgres-native; TypeScript field names
 *     mirror the interface exactly so query results shape 1:1 to the
 *     domain interfaces.
 *   - ID columns are text (not uuid) so the existing mock IDs (u_bbg,
 *     p_001, etc.) migrate verbatim into Postgres. Production can flip
 *     to uuid at a later pass without touching call sites.
 *   - Money amounts use numeric(12,2). Token amounts use numeric(18,8)
 *     to match the Drizzle numeric shape referenced across types.ts.
 *   - ISO date strings use timestamp with `mode: "string"` so the
 *     driver returns ISO strings — keeps the domain interfaces stable
 *     during activation.
 *   - Union-type fields (MembershipTier, Industry, OrderStatus, etc.)
 *     use text columns with `enum: [...]` constraints so Drizzle types
 *     stay literal-narrow without requiring runtime pgEnum migrations.
 *   - Composite substructures (OrderLineItem[], ProposedBuilder[],
 *     FeaturedWorkEntry[], etc.) use jsonb — the sandbox stores them
 *     as arrays of objects and the app never queries into them
 *     structurally. If perf demands, Tolgay can normalize into join
 *     tables during activation without changing the reader interfaces.
 *
 * When a reader eventually swaps from `MOCK_XXX` to `db.select().from(xxx)`
 * the row shape should equal the interface. Any drift shows up at
 * typecheck time; that's the safety net.
 */
import {
  boolean,
  date,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { AdapterAccount } from "@auth/core/adapters";
import type { CandidateDeckResponse, PresentedCandidate } from "@/lib/types";

// ──────────────────────────────────────────────────────────────────────
//  Auth.js canonical tables + FM-extended user
// ──────────────────────────────────────────────────────────────────────

export const users = pgTable("users", {
  id: text("id").primaryKey(),

  // Auth.js canonical fields
  name: text("name"),
  email: text("email").notNull().unique(),
  emailVerified: timestamp("email_verified", { mode: "string", withTimezone: true }),
  image: text("image"),

  // FM cooperative extension (mirrors User interface in types.ts)
  handle: text("handle").notNull().unique(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  profileImageUrl: text("profile_image_url"),
  avatarPortraitUrl: text("avatar_portrait_url"),
  membershipTier: text("membership_tier", {
    enum: ["viewer", "partner", "member"],
  }).notNull().default("viewer"),
  primaryIndustry: text("primary_industry", {
    enum: ["stem", "creative-media", "professional-services"],
  }),
  secondaryIndustries: jsonb("secondary_industries")
    .$type<string[]>()
    .notNull()
    .default([]),
  /** Artist alias, used only while the member is in EPK mode. */
  displayName: text("display_name"),
  dataParticipation: boolean("data_participation").notNull().default(false),
  skills: jsonb("skills").$type<string[]>().notNull().default([]),
  discipline: text("discipline"),
  profileMode: text("profile_mode", {
    enum: ["contributor", "epk"],
  }).notNull().default("contributor"),
  bio: text("bio"),
  /**
   * Short one-liner shown on the player card + public profile hero.
   * Distinct from `bio` (long-form) — this is the ~80-char pitch that
   * lands on `/projects/[id]/quotes` bid cards and the public Person
   * card. First-name / alias only surfaces still apply.
   */
  tagline: text("tagline"),
  portfolioUrl: text("portfolio_url"),
  buildTokenBalance: numeric("build_token_balance", { precision: 18, scale: 8 })
    .notNull()
    .default("0"),
  isAdmin: boolean("is_admin").notNull().default(false),
  /**
   * Member's own switch for the emailed copy of an allowlisted
   * notification (#323). Defaults on, because the allowlist is scoped
   * to things waiting on the member — silence by default would
   * recreate the miss this was built to fix. Every such email carries
   * an unsubscribe link that flips this off.
   */
  emailNotificationsEnabled: boolean("email_notifications_enabled")
    .notNull()
    .default(true),
  talentTags: jsonb("talent_tags").$type<string[]>().notNull().default([]),
  profilePublic: boolean("profile_public").notNull().default(true),
  suspendedAt: timestamp("suspended_at", { mode: "string", withTimezone: true }),
  suspensionReason: text("suspension_reason"),
  walletAddress: text("wallet_address"),
  connectedWalletAddress: text("connected_wallet_address"),
  connectedWalletProvider: text("connected_wallet_provider"),
  walletConnectedAt: timestamp("wallet_connected_at", { mode: "string", withTimezone: true }),
  stripeAccountId: text("stripe_account_id"),
  stripePayoutsEnabled: boolean("stripe_payouts_enabled").notNull().default(false),
  // Task #27 — Documenso account perk for Partners + Members.
  // Nullable + manual-provisioning until OIDC (task #7) lands and
  // auto-provisions on first sign-in.
  documensoInvitedAt: timestamp("documenso_invited_at", { mode: "string", withTimezone: true }),
  documensoAccountLinkedAt: timestamp("documenso_account_linked_at", { mode: "string", withTimezone: true }),
  documensoUserId: text("documenso_user_id"),
  /**
   * Setup coach, drizzle/0048. Null means it has never been dismissed.
   *
   * Only a dismissal, not progress. Which steps the coach shows is
   * derived from the columns above — firstName, tagline,
   * profileImageUrl, discipline, skills — so a step vanishes the
   * moment the field it asks for is filled, and no second record can
   * disagree with the profile itself.
   */
  setupCoachDismissedAt: timestamp("setup_coach_dismissed_at", {
    mode: "string",
    withTimezone: true,
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const accounts = pgTable(
  "accounts",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    type: text("type").$type<AdapterAccount["type"]>().notNull(),
    provider: text("provider").notNull(),
    providerAccountId: text("provider_account_id").notNull(),
    refresh_token: text("refresh_token"),
    access_token: text("access_token"),
    expires_at: integer("expires_at"),
    token_type: text("token_type"),
    scope: text("scope"),
    id_token: text("id_token"),
    session_state: text("session_state"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.provider, t.providerAccountId] }),
  }),
);

export const sessions = pgTable("sessions", {
  sessionToken: text("session_token").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { mode: "string", withTimezone: true }).notNull(),
});

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    identifier: text("identifier").notNull(),
    token: text("token").notNull(),
    expires: timestamp("expires", { mode: "string", withTimezone: true }).notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.identifier, t.token] }),
  }),
);

// ──────────────────────────────────────────────────────────────────────
//  Projects + associated ledgers
// ──────────────────────────────────────────────────────────────────────

export const projects = pgTable("projects", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  featuredImageUrl: text("featured_image_url"),
  industry: text("industry", {
    enum: ["stem", "creative-media", "professional-services"],
  }).notNull(),
  skillsRequired: jsonb("skills_required").$type<string[]>().notNull().default([]),
  budget: numeric("budget", { precision: 12, scale: 2 }).notNull(),
  /**
   * "awarded" (2026-12-11): the client approved a cooperative quote, so
   * the crew is chosen and the RFP is closed to bids, but work waits on
   * the SOW. Everything that takes or lists bids checks for "open", so
   * an awarded RFP leaves the board by itself. See src/lib/quote-award.ts.
   */
  status: text("status", {
    enum: ["open", "awarded", "in_progress", "completed", "cancelled"],
  }).notNull(),
  /**
   * Keep this one off the indexable web. drizzle/0069.
   *
   * Public surfaces only: /contracts and its JSON-LD, case studies,
   * the landing page. Signed-in members see a stealth project exactly
   * as before, because this is publication and not permission. Who
   * may reach a project inside the network is roles.
   */
  stealth: boolean("stealth").notNull().default(false),
  /**
   * Legacy free-text client label. Kept because existing rows carry it
   * and some are the only record of who the work was for. New code
   * reads clientRefId; this is not written by anything new.
   *
   * @deprecated Use clientRefId.
   */
  clientId: text("client_id").notNull(),
  /** The client as a record. Nullable while the backfill settles. */
  clientRefId: text("client_ref_id").references(() => clients.id, {
    onDelete: "set null",
  }),
  /**
   * Engagement terms, for work started directly rather than won through
   * an RFP.
   *
   * ───────────────────────────────────────────────────────────
   * WHY (2026-10-08)
   *
   * An engagement had a budget and nothing else. No rate, no ceiling,
   * no scope. Most of how FM actually sells is a returning client, an
   * hourly rate both sides already know, and a text message. That is
   * fine for a solo shop and is a liability for an enterprise one: the
   * only record of what was agreed is in somebody's phone.
   *
   * These four columns are the record. Entered once by an admin, they
   * are what the agreement is generated from, so neither the talent nor
   * the client fills in a form.
   *
   * WHY A CEILING AND NOT AN ESTIMATE
   *
   * This relationship has renegotiated hours twice, because both times
   * a number was agreed that nobody could know yet. A ceiling commits
   * to nothing about how long the work takes: come in under it and you
   * bill what you used. It ends the negotiation in one line, protects
   * FM from unbilled overrun, and protects the client from a surprise
   * invoice. Same not-to-exceed mechanism FM already asks Builders for
   * on cooperative quotes, pointed at its own operation.
   *
   * KNOWN LIMIT
   *
   * One set of terms per engagement, so this describes a single-talent
   * or single-rate engagement. A crew at differing rates still belongs
   * on a cooperative quote, where pricing is per Builder.
   * ───────────────────────────────────────────────────────────
   */
  engagementBasis: text("engagement_basis", {
    enum: ["hourly", "fixed"],
  }),
  /**
   * What the client pays. The Builder payout is this less the
   * cooperative share. Shown to everyone on the engagement, the Builder
   * included (docs/handoff-engagement-transparency.md, 2026-12-15).
   */
  engagementRate: numeric("engagement_rate", { precision: 12, scale: 2 }),
  /** Not-to-exceed. Hours for hourly work; null means no cap agreed. */
  engagementCeilingHours: numeric("engagement_ceiling_hours", {
    precision: 8,
    scale: 2,
  }),
  /** A few lines. What the client is buying, in the admin's words. */
  engagementScope: text("engagement_scope"),
  /**
   * Where a directly-composed engagement is in its one handshake.
   *
   * ───────────────────────────────────────────────────────────
   * WHY (2026-10-08)
   *
   * There was a hot-start button that created the deal, set the project
   * running and notified the Builder in one press, off terms the
   * Builder had never seen. That is a principal-agent problem wearing a
   * CTA: FM would have committed someone else's hours, at someone
   * else's rate, to a ceiling they never agreed to.
   *
   * The fix is one review and one click. Composing sends; the Builder
   * accepts or declines; work starts on acceptance. Null on every
   * project that did not come through the direct motion.
   * ───────────────────────────────────────────────────────────
   */
  engagementState: text("engagement_state", {
    enum: ["awaiting_talent", "accepted", "declined"],
  }),
  engagementSentAt: timestamp("engagement_sent_at", { mode: "string", withTimezone: true }),
  engagementDecidedAt: timestamp("engagement_decided_at", { mode: "string", withTimezone: true }),
  /** The Builder's own words when declining. Shown to the admin, not the client. */
  engagementDeclineReason: text("engagement_decline_reason"),
  /**
   * Reference material, as named items rather than raw URLs in the
   * scope text. Shape: Array<{ label, url }>.
   */
  engagementLinks: jsonb("engagement_links")
    .$type<{ label: string; url: string }[]>()
    .notNull()
    .default([]),
  /**
   * Same shape as rfpAttachments: base64 inline until R2 lands (#57/#58).
   * Shape: Array<{ name, mimeType, sizeBytes, base64 }>.
   */
  engagementAttachments: jsonb("engagement_attachments").notNull().default([]),
  assignedMemberIds: jsonb("assigned_member_ids")
    .$type<string[]>()
    .notNull()
    .default([]),
  kind: text("kind", { enum: ["contract", "internal"] }).notNull(),
  isRfp: boolean("is_rfp").notNull().default(false),
  rfpApprovedAt: timestamp("rfp_approved_at", { mode: "string", withTimezone: true }),
  rfpAdminNote: text("rfp_admin_note"),
  hubspotStage: text("hubspot_stage", {
    enum: ["discovery", "proposal_sent", "negotiation", "closed_won", "closed_lost"],
  }),
  hubspotDealId: text("hubspot_deal_id"),
  /**
   * When HubSpot accepted the move to closed won (PR 354 review).
   * hubspotStage is what the app decided; this is whether HubSpot
   * agrees. Null with a closed_won stage means the push is owed.
   */
  hubspotWonSyncedAt: timestamp("hubspot_won_synced_at", { mode: "string", withTimezone: true }),
  /** Why the last push to HubSpot failed, until one succeeds. */
  hubspotSyncError: text("hubspot_sync_error"),
  /**
   * The returning-client exception to decision 4 (contract flow PR 5).
   * Work on a contract waits on its executed SOW unless an admin
   * records this, with a reason. Kept here, not only in the audit log,
   * because audit writes are best-effort and this is what lets work
   * start. Migration 0065 gave one to every contract that was already
   * running, naming itself as the reason.
   */
  sowWaivedAt: timestamp("sow_waived_at", { mode: "string", withTimezone: true }),
  sowWaivedByUserId: text("sow_waived_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  sowWaiverReason: text("sow_waiver_reason"),
  collectedRevenue: numeric("collected_revenue", { precision: 12, scale: 2 }),
  collectedAt: timestamp("collected_at", { mode: "string", withTimezone: true }),
  adminUserIds: jsonb("admin_user_ids").$type<string[]>().notNull().default([]),
  talentBaseAmount: numeric("talent_base_amount", { precision: 12, scale: 2 }),
  talentBonusAmount: numeric("talent_bonus_amount", { precision: 12, scale: 2 }),
  bonusGate: jsonb("bonus_gate"),
  pmEngagementRating: integer("pm_engagement_rating"),
  bonusDecision: text("bonus_decision", {
    // "released" / "reclaimed" are the threshold-era outcomes, kept for
    // rows settled before the scale. "reconciled" is anything resolved
    // on it, where the answer is an amount rather than a verdict.
    enum: ["pending", "released", "reclaimed", "reconciled"],
  }),
  bonusDecidedAt: timestamp("bonus_decided_at", { mode: "string", withTimezone: true }),
  // ── The reconciliation record. drizzle/0055. ────────────────
  // Stored rather than recomputed: this is the input to a payout, and
  // recomputing later would read a different set of reviews than the
  // money was based on.
  bonusEarnedAmount: numeric("bonus_earned_amount", { precision: 12, scale: 2 }),
  bonusUncommittedAmount: numeric("bonus_uncommitted_amount", { precision: 12, scale: 2 }),
  /** Blended rating in half-steps 2..10. Null when no signal arrived. */
  bonusBlendHalfSteps: numeric("bonus_blend_half_steps", { precision: 4, scale: 2 }),
  bonusBlendInputs: jsonb("bonus_blend_inputs").$type<{
    client: number[];
    peer: number[];
    pm: number[];
  }>(),
  // ── Disposition. drizzle/0058. ─────────────────────────────
  // A direction, not an action: the payouts already landed and
  // nothing about setting this moves money. "stop" absorbs the
  // shortfall, "rebate" logs a concession, "replace" swaps the talent
  // and benches the person coming off.
  dispositionKind: text("disposition_kind", {
    enum: ["stop", "rebate", "replace"],
  }),
  dispositionReason: text("disposition_reason"),
  dispositionByUserId: text("disposition_by_user_id").references(
    () => users.id,
    { onDelete: "set null" },
  ),
  dispositionAt: timestamp("disposition_at", { mode: "string", withTimezone: true }),
  /** Who waived the gate and why. See reviewGate. */
  bonusGateWaiver: jsonb("bonus_gate_waiver").$type<{
    kind: "fixed_rate" | "grandfather";
    byUserId: string;
    reason: string;
    at: string;
  }>(),
  // Task #29 — RFP attachments (client briefs, mood boards, etc.)
  // Base64-encoded inline until R2 storage backend lands (#57/#58).
  // Shape: Array<{ name, mimeType, sizeBytes, base64 }>.
  rfpAttachments: jsonb("rfp_attachments").notNull().default([]),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  /**
   * Trash bin. A deleted project keeps its row — applications,
   * milestones, attribution and splits all reference it — and drops
   * off every surface via a `deleted_at IS NULL` filter. Restorable
   * until the purge job clears it.
   */
  deletedAt: timestamp("deleted_at", { mode: "string", withTimezone: true }),
  deletedByUserId: text("deleted_by_user_id"),
  deleteReason: text("delete_reason"),
});

export const engagementRecoveryPools = pgTable("engagement_recovery_pools", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  balanceUsd: numeric("balance_usd", { precision: 12, scale: 2 }).notNull(),
  drawnUsd: numeric("drawn_usd", { precision: 12, scale: 2 }).notNull(),
  status: text("status", { enum: ["open", "closed"] }).notNull(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  closedAt: timestamp("closed_at", { mode: "string", withTimezone: true }),
});

export const attributionEntries = pgTable("attribution_entries", {
  id: text("id").primaryKey(),
  contractId: text("contract_id").notNull().references(() => projects.id),
  userId: text("user_id").notNull().references(() => users.id),
  role: text("role", {
    enum: ["introducer", "contributor", "delivery_lead", "advisor"],
  }).notNull(),
  weight: numeric("weight", { precision: 4, scale: 3 }).notNull(),
  notes: text("notes"),
  loggedBy: text("logged_by").notNull().references(() => users.id),
  loggedAt: timestamp("logged_at", { mode: "string", withTimezone: true }).notNull(),
});

/**
 * Universal revenue-split ledger.
 *
 *   contractId — nullable; retained for back-compat where the source
 *                is a project. New callers should use sourceKind +
 *                sourceId instead.
 *   sourceKind — discriminates what kind of financial event produced
 *                this row (contract settlement / order settlement /
 *                bonus release / donation).
 *   sourceId   — opaque source identifier (project id / order id /
 *                whitelist_purchase id). NOT a hard FK because the
 *                target table depends on sourceKind.
 *   recipientId — user id OR sentinel string ("house_treasury",
 *                "house_liquidity_pool") for structural pools. FK
 *                to users would break sentinels, so no FK here.
 *
 * Treasury / LP balances derive from SUM(amount WHERE recipientId =
 * sentinel AND pool = 'reserve').
 */
export const revenueSplits = pgTable("revenue_splits", {
  id: text("id").primaryKey(),
  contractId: text("contract_id"),
  sourceKind: text("source_kind", {
    enum: [
      "contract_settlement",
      "order_settlement",
      "bonus_release",
      "donation",
    ],
  }).notNull().default("contract_settlement"),
  sourceId: text("source_id").notNull(),
  recipientId: text("recipient_id").notNull(),
  pool: text("pool", { enum: ["contributor", "admin", "reserve"] }).notNull(),
  sharePct: numeric("share_pct", { precision: 6, scale: 3 }).notNull(),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  auto: boolean("auto").notNull().default(false),
  decidedBy: text("decided_by").references(() => users.id),
  decidedAt: timestamp("decided_at", { mode: "string", withTimezone: true }),
  /**
   * See drizzle/0045_payout_protocols.sql and task #113.
   *   allocated       house pools; terminal, no transfer exists
   *   awaiting_manual a person on a record-mode method, not yet sent
   *   sent            confirmed, with date, reference and document
   *   failed          a routing method that tried and failed
   */
  payoutStatus: text("payout_status", {
    enum: [
      "pending",
      "queued",
      "allocated",
      "awaiting_manual",
      "sent",
      "failed",
    ],
  }).notNull(),
  payoutSentAt: timestamp("payout_sent_at", { mode: "string", withTimezone: true }),
  stripeTransferId: text("stripe_transfer_id"),
  /**
   * Which method this payout goes out on, chosen per participant at
   * settle. An id validated against configured methods, not a pg enum,
   * so adding Wise or Whop is config rather than a migration.
   */
  payoutMethodId: text("payout_method_id"),
  /** Bank confirmation, check number, or the rail's own reference. */
  payoutReference: text("payout_reference"),
  /**
   * What it cost to send. Borne by whoever requires the method, but
   * recorded regardless: a payment fee is a deductible expense and a
   * deduction needs a number. Null means no fee, which is a different
   * claim from zero. See 0046.
   */
  payoutFee: numeric("payout_fee", { precision: 12, scale: 2 }),
  /**
   * Who actually paid the fee, because the deduction follows the
   * payer. "recipient" is the rule; "treasury" is the exception for
   * when nobody can be assigned. Null when there was no fee.
   */
  payoutFeeBorneBy: text("payout_fee_borne_by", {
    enum: ["recipient", "treasury"],
  }),
  /**
   * The real payout record, for methods the app did not execute.
   * Evidence in proportion to ignorance: inbound attaches the invoice
   * we did not issue, outbound the payout we did not send.
   */
  payoutDocumentName: text("payout_document_name"),
  payoutDocumentSize: integer("payout_document_size"),
  payoutDocumentBase64: text("payout_document_base64"),
  notes: text("notes"),
});

// ──────────────────────────────────────────────────────────────────────
//  Quote sheets (RFP bids) + client proposals + cooperative quotes
// ──────────────────────────────────────────────────────────────────────

export const quoteSheets = pgTable("quote_sheets", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  userId: text("user_id").notNull().references(() => users.id),
  price: text("price").notNull(),
  timeline: text("timeline").notNull(),
  workSamples: jsonb("work_samples").notNull().default([]),
  memberNote: text("member_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  approvedAt: timestamp("approved_at", { mode: "string", withTimezone: true }),
  approvedPrice: text("approved_price"),
  approvedTimeline: text("approved_timeline"),
  strengths: text("strengths"),
  weaknesses: text("weaknesses"),
  rejectedAt: timestamp("rejected_at", { mode: "string", withTimezone: true }),
  rejectionNote: text("rejection_note"),
});

export const clientProposals = pgTable("client_proposals", {
  id: text("id").primaryKey(),
  quoteSheetId: text("quote_sheet_id").notNull().references(() => quoteSheets.id),
  contractId: text("contract_id").notNull().references(() => projects.id),
  token: text("token").notNull().unique(),
  sentAt: timestamp("sent_at", { mode: "string", withTimezone: true }).notNull(),
  lastViewedAt: timestamp("last_viewed_at", { mode: "string", withTimezone: true }),
  viewCount: integer("view_count").notNull().default(0),
  expiresAt: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
});

/**
 * CooperativeQuote — the outbound proposal Jamar sends to clients.
 * Per-Builder pricing (Tier 21) lives inside `proposed_builders` jsonb
 * as ProposedBuilder[] entries; scope is a nested jsonb block.
 */
/**
 * Statements of Work, and every version of each one.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-19)
 *
 * The SOW dispatch has been failing silently since it was written:
 * approveCooperativeQuote asks Documenso for the CLIENT_SOW template,
 * DOCUMENSO_TEMPLATE_CLIENT_SOW is empty, the error is caught into a
 * failures[] array, and approval still reports success. Nobody has
 * ever been told that an approved quote sent no SOW.
 *
 * A Documenso template could not have worked regardless. Jamar: "The
 * SOW changes with every project." A fillable form with eight
 * placeholders cannot carry a scope that differs every time. So the
 * SOW is authored here and rendered to PDF, and the PDF is what goes
 * to Documenso — per engagement rather than per template.
 *
 * NOT A PROJECTION OF A QUOTE. A direct engagement has no quote at
 * all: existing client, named talent, agreed rate, no RFP. Deriving
 * the SOW from a quote would have left exactly that motion without
 * one. quoteId is nullable; projectId is the spine.
 * ─────────────────────────────────────────────────────────────
 */
/**
 * One row per quote version, mirroring sowVersions.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-19)
 *
 * Jamar: "make quotes versioned, no real purpose right now, but as we
 * scale into paid positions we'll need it for proof of work."
 *
 * The cooperativeQuotes row is mutable. Revise a quote and the
 * revision overwrites what was approved — the approval, the signature
 * and the statement survive, attached to a row that no longer says
 * what the client saw. Survivable while the close happens on a call;
 * not once a Builder's pay depends on which scope was agreed.
 *
 * A snapshot rather than a diff chain, because reconstructing the
 * record from diffs makes it depend on the replay being right. A
 * snapshot is just true.
 * ─────────────────────────────────────────────────────────────
 */
export const cooperativeQuoteVersions = pgTable("cooperative_quote_versions", {
  id: text("id").primaryKey(),
  quoteId: text("quote_id")
    .notNull()
    .references(() => cooperativeQuotes.id, { onDelete: "cascade" }),
  /** 1, 2, 3… Unique per quote. */
  versionNumber: integer("version_number").notNull(),
  /**
   * The client-safe Quote Sheet as sent: per builder, relevance,
   * strengths, trade-offs, work samples, deliverables, timeline and
   * final client price. NEVER payout basis, bid ranges or any Future
   * Modern fee — admin-only on every client surface, and it must not
   * leak into the record either.
   */
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull().default({}),
  scopeSummary: text("scope_summary"),
  clientTotalLine: text("client_total_line"),
  pdfBase64: text("pdf_base64"),
  pdfBytes: integer("pdf_bytes"),
  documensoId: text("documenso_id"),
  signatureStatus: text("signature_status", {
    enum: ["draft", "sent", "viewed", "signed", "declined", "voided"],
  })
    .notNull()
    .default("draft"),
  /** The signature as given against THIS version, with the statement
   *  it was given against. The parent keeps a copy of the latest for
   *  back-compat; this is the one answerable years later. */
  clientSignatureTyped: text("client_signature_typed"),
  clientSignatureStatement: text("client_signature_statement"),
  clientSignatureIp: text("client_signature_ip"),
  clientSignedAt: timestamp("client_signed_at", { mode: "string", withTimezone: true }),
  selectedLeadUserId: text("selected_lead_user_id"),
  sentAt: timestamp("sent_at", { mode: "string", withTimezone: true }),
  supersededAt: timestamp("superseded_at", { mode: "string", withTimezone: true }),
  changeNote: text("change_note"),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});


export const sows = pgTable("sows", {
  id: text("id").primaryKey(),
  /** The engagement this governs. Every SOW has one. */
  projectId: text("project_id").notNull().references(() => projects.id),
  /** Set when the SOW came out of a cooperative quote; null for a
   *  direct engagement or a from-scratch draft. */
  quoteId: text("quote_id"),
  clientRefId: text("client_ref_id"),
  /** Whichever version is current. */
  currentVersionId: text("current_version_id"),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

/** A Documenso recipient as the app keeps it on a SOW or inbox row. */
export type SowRecipient = {
  email: string;
  name: string | null;
  role: string | null;
  /** NOT_SIGNED | SIGNED | REJECTED, as Documenso reports it. */
  signingStatus: string | null;
  signedAt: string | null;
};

/**
 * One row per version. A superseded version is never edited and never
 * deleted, so "what did they actually sign" has an answer years later.
 *
 * The PDF is stored rather than regenerated on demand, because a
 * signed document has to stay byte-identical to what was signed even
 * after the renderer changes.
 */
export const sowVersions = pgTable("sow_versions", {
  id: text("id").primaryKey(),
  sowId: text("sow_id").notNull().references(() => sows.id, {
    onDelete: "cascade",
  }),
  /** 1, 2, 3… Shown to the client as "v2" so both sides can refer to
   *  the same document out loud. Unique per SOW. */
  versionNumber: integer("version_number").notNull(),
  /**
   * The nine sections FM's real SOWs have agreed on for four years —
   * overview, objectives, providers, deliverables, timeline, roles,
   * compensation, terms, acceptance. Fixed keys, free content. The
   * skeleton keeps every rendered PDF consistent and guarantees the
   * signature block; the contents differ every time.
   */
  sections: jsonb("sections").$type<Record<string, string>>().notNull().default({}),
  /** "authored" | "imported" — so an uploaded SOW and a generated one
   *  stay distinguishable on the record. */
  origin: text("origin", { enum: ["authored", "imported"] })
    .notNull()
    .default("authored"),
  pdfBase64: text("pdf_base64"),
  pdfBytes: integer("pdf_bytes"),
  /** Documenso envelope for this version specifically. A new version
   *  gets a new envelope; the old one is left alone. */
  documensoId: text("documenso_id"),
  signatureStatus: text("signature_status", {
    enum: ["draft", "sent", "viewed", "signed", "declined", "voided"],
  })
    .notNull()
    .default("draft"),
  sentAt: timestamp("sent_at", { mode: "string", withTimezone: true }),
  signedAt: timestamp("signed_at", { mode: "string", withTimezone: true }),
  /** Set when a later version replaces this one. */
  supersededAt: timestamp("superseded_at", { mode: "string", withTimezone: true }),
  /** Why a new version was cut. Admin-written. */
  changeNote: text("change_note"),
  /** The document's title as Documenso has it (imported versions). */
  title: text("title"),
  /** Who the document went to and how far each got, as Documenso last
   *  reported it. */
  recipients: jsonb("recipients").$type<SowRecipient[]>().notNull().default([]),
  /** When the account owner (FM_COUNTERSIGNER_EMAIL) signed. Null while
   *  they have not, which a completed document should never leave. */
  countersignedAt: timestamp("countersigned_at", { mode: "string", withTimezone: true }),
  /** Why the signed PDF is not stored, when it is not. Documenso serves
   *  it only from S3 storage, so this can be a standing condition. */
  pdfFetchError: text("pdf_fetch_error"),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

/**
 * Documenso documents the webhook saw and could not match to anything
 * the app sent: a SOW sent by hand, or any other paperwork. An admin
 * attaches one to a contract or sets it aside. Migration 0062.
 */
export const documensoInbox = pgTable("documenso_inbox", {
  documensoId: text("documenso_id").primaryKey(),
  title: text("title"),
  externalId: text("external_id"),
  recipients: jsonb("recipients").$type<SowRecipient[]>().notNull().default([]),
  /** sent | viewed | completed | rejected | voided. Forward only. */
  status: text("status", {
    enum: ["sent", "viewed", "completed", "rejected", "voided"],
  })
    .notNull()
    .default("sent"),
  lastEvent: text("last_event"),
  firstSeenAt: timestamp("first_seen_at", { mode: "string", withTimezone: true }).notNull(),
  lastEventAt: timestamp("last_event_at", { mode: "string", withTimezone: true }).notNull(),
  completedAt: timestamp("completed_at", { mode: "string", withTimezone: true }),
  attachedSowVersionId: text("attached_sow_version_id").references(() => sowVersions.id, {
    onDelete: "set null",
  }),
  attachedAt: timestamp("attached_at", { mode: "string", withTimezone: true }),
  dismissedAt: timestamp("dismissed_at", { mode: "string", withTimezone: true }),
  dismissedByUserId: text("dismissed_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
});

/**
 * Every set of terms a Builder is asked to accept on a direct
 * engagement (contract flow PR 4). See drizzle/0063_engagement_terms.sql.
 *
 * The project row holds the terms in force (or, before the first
 * acceptance, the terms on offer). A pending row on an accepted
 * engagement is an amendment waiting on the Builder; the terms in force
 * do not move until they accept it.
 *
 * Only what the Builder is shown counts as a term, and since 2026-12-15
 * that includes the client rate: everyone on an engagement sees the
 * whole engagement (docs/handoff-engagement-transparency.md). So a
 * change to the rate is a change the Builder accepts, like any other
 * term. It also travels with the basis it prices (PR 354 review).
 */
export const engagementTerms = pgTable("engagement_terms", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id),
  version: integer("version").notNull(),
  /**
   * The Builder these terms are addressed to, and the only person who
   * may accept or decline them. See drizzle/0068 and termsAddressee.
   * Null only on a row from before 0068 the backfill could not
   * attribute. No ON DELETE: what somebody was offered stops a delete
   * of their account rather than vanishing or losing its addressee.
   */
  talentUserId: text("talent_user_id").references(() => users.id),
  title: text("title").notNull(),
  scope: text("scope").notNull(),
  basis: text("basis", { enum: ["hourly", "fixed"] }).notNull(),
  /** What the client pays under these terms. A term the Builder sees and accepts. */
  clientRate: numeric("client_rate", { precision: 12, scale: 2 }),
  ceilingHours: numeric("ceiling_hours", { precision: 8, scale: 2 }),
  baseAmount: numeric("base_amount", { precision: 12, scale: 2 }).notNull(),
  bonusAmount: numeric("bonus_amount", { precision: 12, scale: 2 }),
  status: text("status", {
    enum: ["pending", "accepted", "declined", "superseded"],
  })
    .notNull()
    .default("pending"),
  proposedAt: timestamp("proposed_at", { mode: "string", withTimezone: true }).notNull(),
  proposedByUserId: text("proposed_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  decidedAt: timestamp("decided_at", { mode: "string", withTimezone: true }),
  decidedByUserId: text("decided_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  declineReason: text("decline_reason"),
});

export const cooperativeQuotes = pgTable("cooperative_quotes", {
  id: text("id").primaryKey(),
  clientToken: text("client_token").notNull().unique(),
  projectId: text("project_id").notNull().references(() => projects.id),
  clientDisplayName: text("client_display_name").notNull(),
  proposedBuilders: jsonb("proposed_builders").notNull().default([]),
  scope: jsonb("scope").notNull(),
  status: text("status", {
    enum: ["draft", "sent", "viewed", "approved", "declined"],
  }).notNull(),
  sentAt: timestamp("sent_at", { mode: "string", withTimezone: true }),
  viewedAt: timestamp("viewed_at", { mode: "string", withTimezone: true }),
  decidedAt: timestamp("decided_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  createdByUserId: text("created_by_user_id").notNull().references(() => users.id),
  selectedLeadUserId: text("selected_lead_user_id").references(() => users.id),
  // Task #45 — captured on client-side approve so we can dispatch the
  // dual envelope (client SOW + talent engagement confirmation) to the
  // right addresses. Nullable because pre-#45 rows won't have these.
  clientContactEmail: text("client_contact_email"),
  clientContactName: text("client_contact_name"),
  /**
   * The signature, and what it was given against.
   *
   * ───────────────────────────────────────────────────────────
   * WHY (2026-10-07)
   *
   * Approving used to need a one-time code emailed to the signer. That
   * was the right answer to "anyone with the link can approve" and the
   * wrong answer for this product: the link only ever reaches a
   * decision maker or someone next to one, the close happens on a
   * call, and a verification step in front of a signature is friction
   * protecting against a case that does not occur.
   *
   * A signature is the accountability instead, which is how every
   * e-signature product works and how Jamar already described it:
   * someone who signs without the authority to sign is answerable for
   * having signed.
   *
   * The statement is stored alongside the name, not just referenced,
   * because the evidence that matters later is what the person was
   * shown and agreed to, not that a boolean went true. If the wording
   * changes next quarter, old signatures still carry the words their
   * signer actually read.
   * ───────────────────────────────────────────────────────────
   */
  clientSignatureTyped: text("client_signature_typed"),
  clientSignatureStatement: text("client_signature_statement"),
  clientSignatureIp: text("client_signature_ip"),
  clientSignedAt: timestamp("client_signed_at", { mode: "string", withTimezone: true }),
  /** Whichever quote version is current. Null for quotes that predate
   *  versioning — backfilling one would invent a record of something
   *  that was never sent as a version. */
  currentVersionId: text("current_version_id"),
  /**
   * The quote the client draws a signature on, in Documenso.
   *
   * This used to be written into client_sow_documenso_id, which the
   * SOW dispatch then overwrote a moment later, so the id of the one
   * document the client had actually been sent to sign was lost on
   * every approval. The quote signature is a complete acceptance on
   * its own (one signer: the price, timeline and work the Builders
   * proposed), so it gets its own columns and its own state. See
   * drizzle/0061.
   */
  clientSignatureDocumensoId: text("client_signature_documenso_id"),
  clientSignatureDocumentStatus: text("client_signature_document_status", {
    enum: ["sent", "viewed", "completed", "rejected", "voided"],
  }),
  clientSignatureDocumentCompletedAt: timestamp(
    "client_signature_document_completed_at",
    { mode: "string", withTimezone: true },
  ),
  clientSowDocumensoId: text("client_sow_documenso_id"),
  talentEngagementDocumensoId: text("talent_engagement_documenso_id"),
  sowDispatchedAt: timestamp("sow_dispatched_at", { mode: "string", withTimezone: true }),
  sowClientSignedAt: timestamp("sow_client_signed_at", { mode: "string", withTimezone: true }),
  sowTalentSignedAt: timestamp("sow_talent_signed_at", { mode: "string", withTimezone: true }),
});

export const cooperativeReceipts = pgTable("cooperative_receipts", {
  id: text("id").primaryKey(),
  clientToken: text("client_token").notNull().unique(),
  projectId: text("project_id").notNull().references(() => projects.id),
  cashFlowPct: numeric("cash_flow_pct", { precision: 5, scale: 2 }).notNull(),
  timeToMatchHours: integer("time_to_match_hours").notNull(),
  milestonesHit: integer("milestones_hit").notNull(),
  milestonesTotal: integer("milestones_total").notNull(),
  crewPeerReviewOvrDelta: numeric("crew_peer_review_ovr_delta", { precision: 6, scale: 2 }).notNull(),
  subsequentProjectIds: jsonb("subsequent_project_ids").$type<string[]>().notNull().default([]),
  generatedAt: timestamp("generated_at", { mode: "string", withTimezone: true }).notNull(),
  collaboratorCardTokenId: text("collaborator_card_token_id"),
});

// ──────────────────────────────────────────────────────────────────────
//  Portfolio + MVP + recognition
// ──────────────────────────────────────────────────────────────────────

export const portfolioItems = pgTable("portfolio_items", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  imageUrl: text("image_url"),
  projectUrl: text("project_url"),
  industry: text("industry", {
    enum: ["stem", "creative-media", "professional-services"],
  }).notNull(),
  technologies: jsonb("technologies").$type<string[]>().notNull().default([]),
  /**
   * Additional pillars this piece belongs to. Mirrors
   * users.secondaryIndustries so there is one mental model rather
   * than two. See drizzle/0051.
   */
  secondaryIndustries: jsonb("secondary_industries")
    .$type<string[]>()
    .notNull()
    .default([]),
  /**
   * Who else is credited on this piece of work, and for what.
   *
   * One item per engagement with roles, rather than a separate entry
   * for the admin who ran it. See drizzle/0052.
   */
  credits: jsonb("credits")
    .$type<{ userId: string; role: string }[]>()
    .notNull()
    .default([]),
  featured: boolean("featured").notNull().default(false),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  publishedAt: timestamp("published_at", { mode: "string", withTimezone: true }),
  publishedTitle: text("published_title"),
  publishedDescription: text("published_description"),
  hideProjectUrl: boolean("hide_project_url").notNull().default(false),
  rejectedAt: timestamp("rejected_at", { mode: "string", withTimezone: true }),
  rejectionNote: text("rejection_note"),
});

/**
 * Portfolio fraud signals (task #56, Agreement Section 16).
 *
 * Cross-user duplicate detection on portfolio image and project URLs.
 * A signal is an accusation against a member's work, so it carries a
 * disposition and a reviewer — a flag that can't be adjudicated and
 * recorded is just an unresolved suspicion sitting on someone's file.
 */
export const portfolioFraudSignals = pgTable("portfolio_fraud_signals", {
  id: text("id").primaryKey(),
  kind: text("kind", {
    enum: ["duplicate_image_url", "duplicate_project_url", "external_match"],
  }).notNull(),
  portfolioItemId: text("portfolio_item_id")
    .notNull()
    .references(() => portfolioItems.id, { onDelete: "cascade" }),
  offendingUserId: text("offending_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  // Nullable: an external_match has no colliding row on our side.
  collidingPortfolioItemId: text("colliding_portfolio_item_id"),
  collidingUserId: text("colliding_user_id"),
  signature: text("signature").notNull(),
  confidence: numeric("confidence", { precision: 4, scale: 3 }).notNull(),
  detectedAt: timestamp("detected_at", { mode: "string", withTimezone: true }).notNull(),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  reviewedByUserId: text("reviewed_by_user_id").references(() => users.id),
  disposition: text("disposition", {
    enum: ["pending", "confirmed_fraud", "false_positive"],
  }),
  reviewerNote: text("reviewer_note"),
});

export const mvpScores = pgTable("mvp_scores", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  ovr: integer("ovr").notNull(),
  subRatings: jsonb("sub_ratings").notNull(),
  activePenalties: jsonb("active_penalties").notNull().default([]),
  periodStart: timestamp("period_start", { mode: "string", withTimezone: true }).notNull(),
  periodEnd: timestamp("period_end", { mode: "string", withTimezone: true }).notNull(),
  publishedAt: timestamp("published_at", { mode: "string", withTimezone: true }).notNull(),
  isProvisional: boolean("is_provisional").notNull().default(true),
});

export const mvpCompliancePenalties = pgTable("mvp_compliance_penalties", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  appliedAt: timestamp("applied_at", { mode: "string", withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  ovrImpact: integer("ovr_impact").notNull(),
  reason: text("reason").notNull(),
});

export const futureModernistRecognitions = pgTable("future_modernist_recognitions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  periodKind: text("period_kind", { enum: ["month", "year"] }).notNull(),
  periodLabel: text("period_label").notNull(),
  periodKey: text("period_key").notNull(),
  narrative: text("narrative").notNull(),
  selectedByUserId: text("selected_by_user_id").notNull().references(() => users.id),
  selectedAt: timestamp("selected_at", { mode: "string", withTimezone: true }).notNull(),
});

export const memberCanonizations = pgTable("member_canonizations", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  year: integer("year").notNull(),
  tier: text("tier", {
    enum: ["standard", "member", "probation", "good_standing", "promotion_eligible", "future_modernist", "champion"],
  }).notNull(),
  ovr: integer("ovr"),
  recognitionIds: jsonb("recognition_ids").$type<string[]>().notNull().default([]),
  caption: text("caption"),
  frozenAt: timestamp("frozen_at", { mode: "string", withTimezone: true }).notNull(),
  tokenId: text("token_id"),
  tbaAddress: text("tba_address"),
}, (t) => ({
  yearUserUnique: uniqueIndex("member_canonizations_year_user").on(t.year, t.userId),
}));

export const cohortSpotlights = pgTable("cohort_spotlights", {
  id: text("id").primaryKey(),
  periodKey: text("period_key").notNull().unique(),
  periodLabel: text("period_label").notNull(),
  userIds: jsonb("user_ids").$type<string[]>().notNull().default([]),
  headline: text("headline").notNull(),
  narrative: text("narrative").notNull(),
  paragraphSlug: text("paragraph_slug"),
  publishedAt: timestamp("published_at", { mode: "string", withTimezone: true }).notNull(),
  selectedByUserId: text("selected_by_user_id").notNull().references(() => users.id),
});

// ──────────────────────────────────────────────────────────────────────
//  Memberships, invites, tokens
// ──────────────────────────────────────────────────────────────────────

export const membershipApplications = pgTable("membership_applications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  requestedTier: text("requested_tier", {
    enum: ["partner", "member"],
  }).notNull(),
  currentTier: text("current_tier", {
    enum: ["viewer", "partner", "member"],
  }).notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull(),
  applicationData: jsonb("application_data").notNull().default({}),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const inviteLinks = pgTable("invite_links", {
  id: text("id").primaryKey(),
  code: text("code").notNull().unique(),
  targetEmail: text("target_email").notNull(),
  targetTier: text("target_tier", {
    enum: ["partner", "member"],
  }).notNull(),
  targetName: text("target_name"),
  note: text("note"),
  createdByUserId: text("created_by_user_id").notNull().references(() => users.id),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { mode: "string", withTimezone: true }),
  consumedByUserId: text("consumed_by_user_id").references(() => users.id),
  revokedAt: timestamp("revoked_at", { mode: "string", withTimezone: true }),
  revokedReason: text("revoked_reason"),
  /**
   * Contract this person is being invited onto, if any. Drives where
   * they land after completing the ceremony — a member brought in for
   * a specific piece of work should arrive at that work, not a
   * generic welcome page.
   *
   * SET NULL on project delete: removing a test contract must not
   * destroy the invitation record of a real person who accepted it.
   */
  targetProjectId: text("target_project_id").references(() => projects.id, {
    onDelete: "set null",
  }),
  /**
   * Documenso document id for the LOI generated at invite-creation time.
   * Countersign-first flow: admin countersigns the LOI at generate,
   * invitee is emailed the invitee-side signing URL only after the admin
   * has completed their signature. This column lets the /invite/[code]/sign
   * page resolve the invitee's existing signing URL instead of creating
   * a duplicate document.
   */
  documensoDocumentId: text("documenso_document_id"),
  /**
   * When the admin completed the LOI countersign. Set by the Documenso
   * webhook when the admin recipient (recipient[0]) reaches "completed"
   * state. Used to gate the invitee email — we don't send it until this
   * is populated.
   */
  adminCountersignedAt: timestamp("admin_countersigned_at", {
    mode: "string",
    withTimezone: true,
  }),
  /**
   * When the invitee-side email dispatched (from the webhook that fires
   * on admin countersign). Prevents double-sends if the webhook retries.
   */
  inviteeEmailSentAt: timestamp("invitee_email_sent_at", {
    mode: "string",
    withTimezone: true,
  }),
});

export const tokenTransactions = pgTable("token_transactions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  amount: numeric("amount", { precision: 18, scale: 8 }).notNull(),
  type: text("type", {
    enum: ["project_completion", "referral", "collaboration", "governance", "admin_grant"],
  }).notNull(),
  projectId: text("project_id").references(() => projects.id),
  description: text("description"),
  transactionHash: text("transaction_hash"),
  compStage: text("comp_stage", {
    enum: ["base", "bonus_released", "bonus_withheld"],
  }),
  withholdReason: text("withhold_reason"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Notifications + audit log
// ──────────────────────────────────────────────────────────────────────

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  href: text("href").notNull(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  readAt: timestamp("read_at", { mode: "string", withTimezone: true }),
  /**
   * Send receipt for the email copy (#323). Set only after SMTP
   * accepts, so a retry can't double-deliver. Null means no email was
   * sent for this row — the correct state for every kind outside
   * EMAILED_NOTIFICATION_KINDS and for every admin recipient.
   */
  emailedAt: timestamp("emailed_at", { mode: "string", withTimezone: true }),
  /**
   * When the email copy may next be tried (#356). Set in the insert
   * for every emailed kind, and cleared once the email is sent or
   * should not be. Null means no email is owed for this row.
   */
  emailRetryAt: timestamp("email_retry_at", { mode: "string", withTimezone: true }),
});

export const auditLogEntries = pgTable("audit_log_entries", {
  id: text("id").primaryKey(),
  actorUserId: text("actor_user_id"),
  actorRoleSnapshot: text("actor_role_snapshot", {
    enum: ["member", "partner", "viewer", "admin", "system"],
  }).notNull(),
  action: text("action").notNull(),
  resourceKind: text("resource_kind").notNull(),
  resourceId: text("resource_id").notNull(),
  before: jsonb("before"),
  after: jsonb("after"),
  ipHint: text("ip_hint"),
  sessionHint: text("session_hint"),
  reason: text("reason"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Jobs
// ──────────────────────────────────────────────────────────────────────

export const jobs = pgTable("jobs", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  industry: text("industry", {
    enum: ["stem", "creative-media", "professional-services"],
  }).notNull(),
  skillsRequired: jsonb("skills_required").$type<string[]>().notNull().default([]),
  compensation: text("compensation").notNull(),
  location: text("location").notNull(),
  employmentType: text("employment_type", {
    enum: ["full-time", "part-time", "contract-to-hire"],
  }).notNull(),
  postedBy: text("posted_by").notNull(),
  postedByLabel: text("posted_by_label").notNull(),
  status: text("status", { enum: ["open", "filled", "closed"] }).notNull(),
  featuredImageUrl: text("featured_image_url"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

/**
 * A deck of candidates for one job, presented to the client.
 *
 * The jobs-side twin of cooperative_quotes. Same token, same status
 * ladder, same jsonb list of people with their numbers on them. See
 * drizzle/0072 for why it is its own table rather than a reused one.
 */
export const candidatePresentations = pgTable("candidate_presentations", {
  id: text("id").primaryKey(),
  clientToken: text("client_token").notNull().unique(),
  jobId: text("job_id").notNull().references(() => jobs.id),
  clientDisplayName: text("client_display_name").notNull(),
  /** Admin's framing above the deck. Optional. */
  intro: text("intro"),
  candidates: jsonb("candidates").$type<PresentedCandidate[]>().notNull().default([]),
  status: text("status", {
    enum: ["draft", "sent", "viewed"],
  }).notNull().default("draft"),
  sentAt: timestamp("sent_at", { mode: "string", withTimezone: true }),
  viewedAt: timestamp("viewed_at", { mode: "string", withTimezone: true }),
  /** Who the client asked to meet. Null until they answer. */
  clientResponse: jsonb("client_response").$type<CandidateDeckResponse>(),
  /** Optional message above the proposal documents. Null shows nothing. */
  packetNote: text("packet_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  createdByUserId: text("created_by_user_id").notNull().references(() => users.id),
});

/** Files in a deck's optional proposal packet. See drizzle/0074. */
export const candidatePresentationDocuments = pgTable("candidate_presentation_documents", {
  id: text("id").primaryKey(),
  presentationId: text("presentation_id")
    .notNull()
    .references(() => candidatePresentations.id, { onDelete: "cascade" }),
  /** What the client reads. Starts as the tidied file name. */
  label: text("label").notNull(),
  fileName: text("file_name").notNull(),
  mimeType: text("mime_type").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  contentBase64: text("content_base64").notNull(),
  /** Optional picture of the first page, WebP. See drizzle/0075. */
  coverBase64: text("cover_base64"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  createdByUserId: text("created_by_user_id").notNull().references(() => users.id),
});

// ──────────────────────────────────────────────────────────────────────
//  Whitelist + consultation
// ──────────────────────────────────────────────────────────────────────

export const whitelistTiers = pgTable("whitelist_tiers", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  blurb: text("blurb").notNull(),
  priceUsd: numeric("price_usd", { precision: 12, scale: 2 }).notNull(),
  seatCap: integer("seat_cap"),
  seatsClaimed: integer("seats_claimed").notNull().default(0),
  accent: text("accent").notNull(),
  isDonation: boolean("is_donation").notNull().default(false),
  isConsultation: boolean("is_consultation").notNull().default(false),
  perks: jsonb("perks").$type<string[]>().notNull().default([]),
  active: boolean("active").notNull().default(true),
});

export const whitelistPurchases = pgTable("whitelist_purchases", {
  id: text("id").primaryKey(),
  tierId: text("tier_id").notNull().references(() => whitelistTiers.id),
  buyerId: text("buyer_id").references(() => users.id),
  buyerEmail: text("buyer_email").notNull(),
  buyerName: text("buyer_name").notNull(),
  rail: text("rail", { enum: ["cash", "crypto"] }).notNull(),
  amountUsd: numeric("amount_usd", { precision: 12, scale: 2 }).notNull(),
  processingFee: numeric("processing_fee", { precision: 12, scale: 2 }).notNull(),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  cryptoTxHash: text("crypto_tx_hash"),
  referrerId: text("referrer_id").references(() => users.id),
  status: text("status", {
    enum: ["initiated", "paid", "split_distributed", "refunded", "failed"],
  }).notNull(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  paidAt: timestamp("paid_at", { mode: "string", withTimezone: true }),
  splitDistributedAt: timestamp("split_distributed_at", { mode: "string", withTimezone: true }),
});

export const consultationRequests = pgTable("consultation_requests", {
  id: text("id").primaryKey(),
  tierId: text("tier_id").notNull().references(() => whitelistTiers.id),
  contactName: text("contact_name").notNull(),
  contactEmail: text("contact_email").notNull(),
  company: text("company"),
  scopeBuckets: jsonb("scope_buckets").$type<string[]>().notNull().default([]),
  briefing: text("briefing").notNull(),
  budgetHint: text("budget_hint"),
  status: text("status", {
    enum: ["new", "scheduled", "quoted", "won", "declined"],
  }).notNull(),
  assignedTo: text("assigned_to").references(() => users.id),
  adminNote: text("admin_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Media locker
// ──────────────────────────────────────────────────────────────────────

export const mediaAssets = pgTable("media_assets", {
  id: text("id").primaryKey(),
  uploaderId: text("uploader_id").notNull().references(() => users.id),
  kind: text("kind", { enum: ["video", "audio"] }).notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  industry: text("industry", {
    enum: ["stem", "creative-media", "professional-services"],
  }).notNull(),
  tierGate: text("tier_gate", {
    enum: ["viewer", "partner", "member"],
  }).notNull(),
  playbackUrl: text("playback_url").notNull(),
  posterUrl: text("poster_url"),
  duration: text("duration"),
  status: text("status", {
    enum: ["draft", "pending_review", "published", "rejected", "archived"],
  }).notNull(),
  adminNote: text("admin_note"),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Marketplace: products, orders, categories, seller applications
// ──────────────────────────────────────────────────────────────────────

export const storeCategories = pgTable("store_categories", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description"),
  displayOrder: integer("display_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  vertical: text("vertical", {
    enum: ["goods", "saas", "energy", "creative-services", "clothing"],
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

export const products = pgTable("products", {
  id: text("id").primaryKey(),
  sellerId: text("seller_id").notNull().references(() => users.id),
  category: text("category", {
    enum: ["goods", "saas", "energy", "creative-services", "clothing"],
  }).notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  price: numeric("price", { precision: 12, scale: 2 }).notNull(),
  currency: text("currency", { enum: ["USD"] }).notNull().default("USD"),
  inventoryCount: integer("inventory_count"),
  imageUrls: jsonb("image_urls").$type<string[]>().notNull().default([]),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  categorySlugs: jsonb("category_slugs").$type<string[]>().notNull().default([]),
  status: text("status", {
    enum: ["draft", "pending_review", "active", "archived", "rejected"],
  }).notNull(),
  adminNote: text("admin_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

export const sellerApplications = pgTable("seller_applications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  requestedCategories: jsonb("requested_categories").$type<string[]>().notNull().default([]),
  pitch: text("pitch").notNull(),
  status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull(),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  adminNote: text("admin_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  number: text("number").notNull().unique(),
  buyerId: text("buyer_id").references(() => users.id),
  buyerEmail: text("buyer_email").notNull(),
  buyerName: text("buyer_name").notNull(),
  sellerId: text("seller_id").notNull().references(() => users.id),
  category: text("category", {
    enum: ["goods", "saas", "energy", "creative-services", "clothing"],
  }).notNull(),
  status: text("status", {
    enum: ["placed", "paid", "fulfilling", "shipped", "delivered", "cancelled", "refunded"],
  }).notNull(),
  items: jsonb("items").notNull().default([]),
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull(),
  houseFee: numeric("house_fee", { precision: 12, scale: 2 }).notNull(),
  processingFee: numeric("processing_fee", { precision: 12, scale: 2 }).notNull(),
  total: numeric("total", { precision: 12, scale: 2 }).notNull(),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  shippingAddress: text("shipping_address"),
  trackingNumber: text("tracking_number"),
  internalNote: text("internal_note"),
  placedAt: timestamp("placed_at", { mode: "string", withTimezone: true }).notNull(),
  paidAt: timestamp("paid_at", { mode: "string", withTimezone: true }),
  shippedAt: timestamp("shipped_at", { mode: "string", withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { mode: "string", withTimezone: true }),
  splitDistributedAt: timestamp("split_distributed_at", { mode: "string", withTimezone: true }),
  adminUserIds: jsonb("admin_user_ids").$type<string[]>().notNull().default([]),
});

// ──────────────────────────────────────────────────────────────────────
//  Invoices (AR)
// ──────────────────────────────────────────────────────────────────────

export const invoices = pgTable("invoices", {
  id: text("id").primaryKey(),
  direction: text("direction", {
    enum: [
      "talent_to_coop",
      "coop_to_client",
      "marketplace_receipt",
      "retroactive_receipt",
    ],
  }).notNull().default("coop_to_client"),
  documentKind: text("document_kind", {
    enum: ["invoice", "receipt"],
  }).notNull().default("invoice"),
  contractId: text("contract_id"),
  sourceRefId: text("source_ref_id"),
  sourceInvoiceIds: jsonb("source_invoice_ids").$type<string[]>(),
  issuerId: text("issuer_id").notNull(),
  recipientId: text("recipient_id").notNull(),
  number: text("number").notNull().unique(),
  clientToken: text("client_token").unique(),
  status: text("status", {
    enum: ["draft", "issued", "partially_received", "received", "void"],
  }).notNull(),
  paymentMethod: text("payment_method", {
    enum: ["ach_mercury", "wire_mercury", "cc_stripe", "check", "other"],
  }),
  acceptsCard: boolean("accepts_card").notNull().default(false),
  lineItems: jsonb("line_items").notNull().default([]),
  subtotal: numeric("subtotal", { precision: 12, scale: 2 }).notNull(),
  processingFee: numeric("processing_fee", { precision: 12, scale: 2 }).notNull(),
  total: numeric("total", { precision: 12, scale: 2 }).notNull(),
  issuedAt: timestamp("issued_at", { mode: "string", withTimezone: true }),
  dueAt: timestamp("due_at", { mode: "string", withTimezone: true }),
  paidAt: timestamp("paid_at", { mode: "string", withTimezone: true }),
  paidAmount: numeric("paid_amount", { precision: 12, scale: 2 }).notNull().default("0"),
  mercuryReference: text("mercury_reference"),
  /**
   * How the money actually moved, and its reference in that system.
   *
   * mercuryReference was written as
   *   reference || inv.mercuryReference || `merc_${randomUUID()}`
   * so a blank field produced a Mercury-looking id corresponding to
   * nothing. Real invoices come out of Found now and the app had never
   * heard of it. Nullable on purpose: an unreferenced payment should
   * look unreferenced rather than invent itself a receipt.
   */
  paymentRail: text("payment_rail", {
    enum: ["mercury", "found", "check", "zelle", "stripe", "other"],
  }),
  externalReference: text("external_reference"),
  /**
   * The number on the document the client actually received, which is
   * issued by Found, not by this app. `number` above is FM's own and
   * is minted here. See drizzle/0043_invoice_source_document.sql.
   */
  /**
   * Which configured account this invoice is payable into. Holds an
   * id like "found" or "mercury"; the coordinates live in the
   * REMIT_ACCOUNTS env var, never here. See 0044.
   */
  remitAccountId: text("remit_account_id"),
  sourceDocumentNumber: text("source_document_number"),
  /** The real invoice PDF. base64 in Postgres; 0043 explains why. */
  sourceDocumentName: text("source_document_name"),
  sourceDocumentSize: integer("source_document_size"),
  sourceDocumentBase64: text("source_document_base64"),
  stripePaymentIntentId: text("stripe_payment_intent_id"),
  notes: text("notes"),
  // ── Documenso signature tracking ──────────────────────────────────
  // Populated when the doc is routed through Documenso for signature.
  // Null means no signature required (most invoices don't need one —
  // retroactive_receipt is the primary case). The envelope id is the
  // canonical handle for follow-up calls against the Documenso API.
  documensoEnvelopeId: text("documenso_envelope_id"),
  signatureStatus: text("signature_status", {
    enum: [
      "pending",
      "sent",
      "viewed",
      "completed",
      "rejected",
      "voided",
    ],
  }),
  signatureCompletedAt: timestamp("signature_completed_at", {
    mode: "string",
    withTimezone: true,
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Partners
// ──────────────────────────────────────────────────────────────────────

export const servicePartners = pgTable("service_partners", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  capabilities: jsonb("capabilities").$type<string[]>().notNull().default([]),
  websiteUrl: text("website_url"),
  affiliateUrl: text("affiliate_url"),
  pillarHint: text("pillar_hint", {
    enum: ["stem", "creative-media", "professional-services"],
  }),
  shippedTogether: boolean("shipped_together").notNull().default(false),
});

export const ecosystemPartners = pgTable("ecosystem_partners", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  role: text("role").notNull(),
  websiteUrl: text("website_url"),
  affiliateUrl: text("affiliate_url"),
});

export const productAffiliates = pgTable("product_affiliates", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  websiteUrl: text("website_url"),
  affiliateUrl: text("affiliate_url"),
});

// ──────────────────────────────────────────────────────────────────────
//  EPKs, peer reviews, customer feedback
// ──────────────────────────────────────────────────────────────────────

export const artistEpks = pgTable("artist_epks", {
  userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  status: text("status", {
    enum: ["draft", "submitted", "published", "needs_revision"],
  }).notNull(),
  heroImageUrl: text("hero_image_url"),
  tagline: text("tagline"),
  bioShort: text("bio_short").notNull(),
  bioLong: text("bio_long"),
  featuredWork: jsonb("featured_work").notNull().default([]),
  press: jsonb("press").notNull().default([]),
  trackRecord: jsonb("track_record").$type<string[]>().notNull().default([]),
  socialHandles: jsonb("social_handles").notNull().default([]),
  web3Profiles: jsonb("web3_profiles").notNull().default([]),
  metrics: jsonb("metrics").notNull().default([]),
  bookingNote: text("booking_note"),
  submittedAt: timestamp("submitted_at", { mode: "string", withTimezone: true }),
  publishedAt: timestamp("published_at", { mode: "string", withTimezone: true }),
  adminRevisionNote: text("admin_revision_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

export const peerReviews = pgTable("peer_reviews", {
  id: text("id").primaryKey(),
  contextKind: text("context_kind", {
    enum: ["contract", "internal_project"],
  }).notNull(),
  contextId: text("context_id").notNull(),
  reviewerId: text("reviewer_id").notNull().references(() => users.id),
  revieweeId: text("reviewee_id").notNull().references(() => users.id),
  stars: integer("stars").notNull(),
  collaboration: integer("collaboration").notNull(),
  craft: integer("craft").notNull(),
  reliability: integer("reliability").notNull(),
  /**
   * Professionalism sub-rating (task #28). Peer-graded sentiment for
   * client-facing conduct — comms hygiene, boundary respect, no
   * side-channel moves. Distinct from the mvp_compliance_penalties
   * layer (admin-adjudicated, binary, mechanical). Repeated
   * professionalism dings become the paper trail justifying a
   * formal compliance penalty if the pattern doesn't correct.
   *
   * Nullable so legacy peer_review rows keep loading. New submissions
   * always populate this via the form.
   */
  professionalism: integer("professionalism"),
  /**
   * Communication sub-rating (Aug 2026). Distinct from collaboration —
   * how well the reviewee KEEPS THE ROOM INFORMED (clarity, cadence,
   * proactive check-ins). Feeds the new MVP sub-rating of the same
   * name via aggregatePeerReviewsIntoSubRating in mvp-score.ts.
   *
   * Nullable so legacy rows load; new submissions populate this via
   * the peer-review form.
   */
  communication: integer("communication"),
  /** axis -> what would have been better. See drizzle/0054. */
  axisReasons: jsonb("axis_reasons").$type<Record<string, string>>(),
  prose: text("prose").notNull(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  /**
   * Void marker (migration 0024). A voided review keeps its row but is
   * excluded from every aggregate by `getReviewsOf`, which is the one
   * reader both `aggregateRating` and `recomputeMvpScore` go through.
   *
   * Soft rather than DELETE on purpose: a reviewer whose reviews keep
   * getting voided is a pattern an admin needs to be able to see, and
   * that pattern does not survive deleting the rows.
   */
  voidedAt: timestamp("voided_at", { mode: "string", withTimezone: true }),
  voidedBy: text("voided_by").references(() => users.id),
  voidReason: text("void_reason"),
}, (t) => ({
  uniqueReview: uniqueIndex("peer_reviews_unique").on(
    t.contextKind, t.contextId, t.reviewerId, t.revieweeId,
  ),
}));

/**
 * Questionnaire links issued for a real contract.
 *
 * /contracts/[id]/feedback gated on a hardcoded three-entry map of seed
 * tokens, so no real client could ever be sent a working link. See
 * drizzle/0026_customer_feedback_tokens.sql for the full account.
 *
 * Single use is `usedAt`, not deletion: a spent link stops working but
 * stays as evidence that one was issued, to whom, and whether it was
 * ever opened.
 */
export const customerFeedbackTokens = pgTable("customer_feedback_tokens", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  contextKind: text("context_kind", { enum: ["contract", "order"] })
    .notNull()
    .default("contract"),
  // Deliberately not a foreign key: the same rail serves order feedback,
  // whose context lives in a different table. contextKind carries which.
  contextId: text("context_id").notNull(),
  // set null rather than cascade. Deleting an admin must not erase the
  // record of who handed a client a credential.
  issuedByUserId: text("issued_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  issuedAt: timestamp("issued_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { mode: "string", withTimezone: true }),
  revokedAt: timestamp("revoked_at", { mode: "string", withTimezone: true }),
  // ── drizzle/0056 ───────────────────────────────────────────
  /** Which milestone this is about. Null for a closing questionnaire. */
  milestoneId: text("milestone_id").references(() => projectMilestones.id, {
    onDelete: "set null",
  }),
  /**
   * Who it went to. Recorded on the token rather than resolved at
   * submit time, so a reply stays attributable even if the contact
   * list in HubSpot changes afterwards.
   */
  recipientEmail: text("recipient_email"),
  /**
   * Delivery as OBSERVED. An "always goes out" rule with no record of
   * whether it went is a guarantee on paper — and since no-signal pays
   * the full Bonus Margin, a silently failing dispatch pays every
   * margin in full.
   */
  deliveryStatus: text("delivery_status", {
    enum: ["pending", "sent", "failed", "bounced"],
  })
    .notNull()
    .default("pending"),
  deliveryAttempts: integer("delivery_attempts").notNull().default(0),
  lastAttemptAt: timestamp("last_attempt_at", { mode: "string", withTimezone: true }),
  /** The provider's own words. A paraphrased bounce is useless. */
  deliveryError: text("delivery_error"),
});

/**
 * The client's tracker link for one project.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY ITS OWN TABLE (2026-10-24)
 *
 * customer_feedback_tokens is next door and the columns are nearly the
 * same, which is exactly the argument for not reusing it. A
 * questionnaire link is spent once and dies; a tracker link is opened
 * repeatedly for the length of the engagement, which is the point of
 * it. One table with two lifecycle rules means one `consumeToken` call
 * away from a client's tracker going dead mid-project.
 *
 * So: no usedAt. Revocation and expiry are the only ways it stops
 * working. lastViewedAt is recorded because "has the client actually
 * looked" is a question worth being able to answer, and because a link
 * nobody has opened in six weeks is a sign the engagement went quiet
 * somewhere other than here.
 * ─────────────────────────────────────────────────────────────
 */
/**
 * A finished engagement written up, and the opt-in that makes it
 * public.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-27)
 *
 * /case-studies auto-published every completed contract that had an
 * RFP behind it. Nobody opted in, nobody wrote it up, and the client
 * was never asked. It also silently excluded every directly composed
 * engagement, because those have no rfpApprovedAt.
 *
 * Entries are created by hand. Nothing lands here automatically, so
 * the portfolio is what somebody decided to put in it.
 *
 * Publishing is a second, separate decision and it requires recorded
 * client consent. See drizzle/0040_portfolio_entries.sql.
 * ─────────────────────────────────────────────────────────────
 */
export const portfolioEntries = pgTable("portfolio_entries", {
  id: text("id").primaryKey(),
  /** Unique: a second write-up of the same engagement is a mistake. */
  projectId: text("project_id")
    .notNull()
    .unique()
    .references(() => projects.id, { onDelete: "cascade" }),
  headline: text("headline").notNull(),
  summary: text("summary"),
  /** Curated. Not the raw engagement attachments, which are internal. */
  citedWorks: jsonb("cited_works")
    .$type<{ label: string; url?: string; note?: string }[]>()
    .notNull()
    .default([]),
  state: text("state", { enum: ["portfolio", "published"] })
    .notNull()
    .default("portfolio"),
  /**
   * Consent to appear publicly. Who said yes, when, and how it was
   * captured, because that is the question a year from now. The
   * publish action refuses without it.
   */
  clientConsentAt: timestamp("client_consent_at", {
    mode: "string",
    withTimezone: true,
  }),
  clientConsentBy: text("client_consent_by"),
  clientConsentNote: text("client_consent_note"),
  /**
   * Separate from consent to appear. A client can agree to the work
   * being shown and still not want to be named, so the default is the
   * depersonalized rendering.
   */
  clientMayBeNamed: boolean("client_may_be_named").notNull().default(false),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  publishedAt: timestamp("published_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * What a person was paid, issued by the cooperative rather than
 * billed to it.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-29)
 *
 * Self-billing. By settlement there is already a countersigned
 * engagement with the rate, an attribution ledger and a split computed
 * from both, so a contractor's invoice would restate numbers this
 * system generated. The cooperative issues the statement, the
 * recipient acknowledges it, and that acknowledgement is the record.
 *
 * Snapshotted rather than joined: a remittance is what somebody was
 * told at the time, and a later correction must not silently rewrite
 * it. See drizzle/0041_remittances.sql.
 * ─────────────────────────────────────────────────────────────
 */
export const remittances = pgTable("remittances", {
  id: text("id").primaryKey(),
  contractId: text("contract_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  /**
   * Deliberately not a foreign key. A remittance outlives the account
   * it was issued to, the same way the audit log outlives a deleted
   * user, which is why recipientLabel carries the name.
   */
  recipientId: text("recipient_id").notNull(),
  pool: text("pool", {
    enum: ["contributor", "admin", "treasury", "liquidity_pool"],
  }).notNull(),
  cashAmount: numeric("cash_amount", { precision: 12, scale: 2 }).notNull(),
  /** Their share of that pool, for the "why this number" line. */
  sharePct: numeric("share_pct", { precision: 6, scale: 3 }),
  /** $BUILD issued in the same settlement pass. */
  voucherAmount: numeric("voucher_amount", { precision: 14, scale: 2 })
    .notNull()
    .default("0"),
  /** Frozen at issue: contract title, pool, weight, rate, period. */
  basis: jsonb("basis")
    .$type<{ label: string; value: string }[]>()
    .notNull()
    .default([]),
  recipientLabel: text("recipient_label").notNull(),
  issuedAt: timestamp("issued_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  issuedByUserId: text("issued_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  /** The half of self-billing that matters: they saw it and agreed. */
  /**
   * Fully settled: BOTH agreed and received. Set when the second of
   * the two below lands, so every pre-existing read keeps working
   * untouched. See drizzle/0050.
   */
  acknowledgedAt: timestamp("acknowledged_at", {
    mode: "string",
    withTimezone: true,
  }),
  /** "The figure is correct." No payment gate; available from issue. */
  amountAgreedAt: timestamp("amount_agreed_at", {
    mode: "string",
    withTimezone: true,
  }),
  /** "The money arrived." Only answerable once the split is sent. */
  receiptConfirmedAt: timestamp("receipt_confirmed_at", {
    mode: "string",
    withTimezone: true,
  }),
  disputedAt: timestamp("disputed_at", { mode: "string", withTimezone: true }),
  disputeNote: text("dispute_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const projectTrackerTokens = pgTable("project_tracker_tokens", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  // set null rather than cascade: deleting an admin must not erase the
  // record of who handed a client a credential.
  issuedByUserId: text("issued_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  issuedAt: timestamp("issued_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  lastViewedAt: timestamp("last_viewed_at", { mode: "string", withTimezone: true }),
  revokedAt: timestamp("revoked_at", { mode: "string", withTimezone: true }),
});

export const customerFeedback = pgTable("customer_feedback", {
  id: text("id").primaryKey(),
  contextKind: text("context_kind", {
    enum: ["contract", "marketplace_order"],
  }).notNull(),
  contextId: text("context_id").notNull(),
  /**
   * Snapshot of who answered, as it was at the time. Evidence, not
   * identity — clientRefId below is the record. drizzle/0056.
   */
  customerName: text("customer_name").notNull(),
  customerEmail: text("customer_email").notNull(),
  /** The client as a record, joined from the contract. */
  clientRefId: text("client_ref_id").references(() => clients.id, {
    onDelete: "set null",
  }),
  /** Which milestone this reading is about. Null for a closing one. */
  milestoneId: text("milestone_id").references(() => projectMilestones.id, {
    onDelete: "set null",
  }),
  overallStars: integer("overall_stars").notNull(),
  metExpectations: integer("met_expectations").notNull(),
  communication: integer("communication").notNull(),
  wouldHireAgain: boolean("would_hire_again").notNull(),
  prose: text("prose").notNull(),
  contributorShoutout: text("contributor_shoutout"),
  attributionConsent: text("attribution_consent", {
    enum: ["name_and_org", "org_only", "anonymized", "internal_only"],
  }),
  googleReviewOptIn: text("google_review_opt_in", {
    enum: ["yes_send_link", "ask_me_later", "no"],
  }),
  googleReviewFollowupStatus: text("google_review_followup_status", {
    enum: ["pending_review", "sent", "declined"],
  }),
  googleReviewFollowupSentAt: timestamp("google_review_followup_sent_at", { mode: "string", withTimezone: true }),
  publishedAt: timestamp("published_at", { mode: "string", withTimezone: true }),
  publishedQuote: text("published_quote"),
  publishedForUserId: text("published_for_user_id").references(() => users.id),
  // Admin-capture provenance — set when admin captured this rating
  // on the client's behalf during a CX call. Structural evidence
  // requirement: capturedByAdminUserId + meetingMinuteId must be
  // either both null (client self-submitted) or both non-null
  // (admin captured with linked call record). Enforced in the
  // server action, not at DB level for MVP flexibility.
  capturedByAdminUserId: text("captured_by_admin_user_id").references(() => users.id),
  captureContext: text("capture_context"),
  meetingMinuteId: text("meeting_minute_id"),
  clientConfirmationStatus: text("client_confirmation_status", {
    enum: ["pending", "confirmed", "disputed"],
  }),
  clientConfirmationToken: text("client_confirmation_token").unique(),
  clientConfirmedAt: timestamp("client_confirmed_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  /** axis -> what would have been better. See drizzle/0054. */
  axisReasons: jsonb("axis_reasons").$type<Record<string, string>>(),
});

// ──────────────────────────────────────────────────────────────────────
//  Calendar, meeting minutes
// ──────────────────────────────────────────────────────────────────────

export const calendarAvailability = pgTable("calendar_availability", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  dayOfWeek: integer("day_of_week").notNull(),
  startMinute: integer("start_minute").notNull(),
  endMinute: integer("end_minute").notNull(),
  timezone: text("timezone").notNull(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const calendarBlocks = pgTable("calendar_blocks", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  startsAt: timestamp("starts_at", { mode: "string", withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { mode: "string", withTimezone: true }).notNull(),
  reason: text("reason"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const calendarMeetings = pgTable("calendar_meetings", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  startsAt: timestamp("starts_at", { mode: "string", withTimezone: true }).notNull(),
  endsAt: timestamp("ends_at", { mode: "string", withTimezone: true }).notNull(),
  kind: text("kind", {
    enum: ["peer_internal", "external_client", "team_governance"],
  }).notNull(),
  organizerId: text("organizer_id").notNull().references(() => users.id),
  attendeeIds: jsonb("attendee_ids").$type<string[]>().notNull().default([]),
  confirmedByAttendeeIds: jsonb("confirmed_by_attendee_ids").$type<string[]>().notNull().default([]),
  status: text("status", {
    enum: ["pending", "confirmed", "declined", "cancelled"],
  }).notNull(),
  externalClientName: text("external_client_name"),
  externalClientEmail: text("external_client_email"),
  projectId: text("project_id").references(() => projects.id),
  pmUserId: text("pm_user_id").references(() => users.id),
  notesPreview: text("notes_preview"),
  recordingUrl: text("recording_url"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

export const meetingMinutes = pgTable("meeting_minutes", {
  id: text("id").primaryKey(),
  meetingId: text("meeting_id").notNull().references(() => calendarMeetings.id),
  format: text("format", {
    enum: ["notes", "recording", "transcript_upload"],
  }).notNull(),
  routing: text("routing", {
    enum: ["project_scoped", "team_governance", "peer_one_on_one"],
  }).notNull(),
  body: text("body"),
  recordingUrl: text("recording_url"),
  uploadedFile: jsonb("uploaded_file"),
  capturedByUserId: text("captured_by_user_id").notNull().references(() => users.id),
  corrections: jsonb("corrections").notNull().default([]),
  capturedAt: timestamp("captured_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Chat
// ──────────────────────────────────────────────────────────────────────

export const chatThreads = pgTable("chat_threads", {
  id: text("id").primaryKey(),
  visitorToken: text("visitor_token").notNull().unique(),
  visitorName: text("visitor_name").notNull(),
  visitorEmail: text("visitor_email").notNull(),
  status: text("status", { enum: ["open", "closed"] }).notNull(),
  assignedAdminId: text("assigned_admin_id").references(() => users.id),
  adminNote: text("admin_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  lastMessageAt: timestamp("last_message_at", { mode: "string", withTimezone: true }).notNull(),
  adminLastReadAt: timestamp("admin_last_read_at", { mode: "string", withTimezone: true }),
  visitorLastReadAt: timestamp("visitor_last_read_at", { mode: "string", withTimezone: true }),
});

export const chatMessages = pgTable("chat_messages", {
  id: text("id").primaryKey(),
  threadId: text("thread_id").notNull().references(() => chatThreads.id, { onDelete: "cascade" }),
  sender: text("sender", { enum: ["visitor", "admin"] }).notNull(),
  senderId: text("sender_id"),
  body: text("body").notNull(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Project workflow — milestones, applications, prospective
// ──────────────────────────────────────────────────────────────────────

export const projectMilestones = pgTable("project_milestones", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  sequence: integer("sequence").notNull(),
  title: text("title").notNull(),
  description: text("description"),
  ownerUserId: text("owner_user_id").notNull().references(() => users.id),
  dueAt: timestamp("due_at", { mode: "string", withTimezone: true }).notNull(),
  status: text("status", {
    enum: ["not_started", "in_progress", "blocked", "completed"],
  }).notNull(),
  blockerNote: text("blocker_note"),
  completedAt: timestamp("completed_at", { mode: "string", withTimezone: true }),
  lastDueSoonNoticeAt: timestamp("last_due_soon_notice_at", { mode: "string", withTimezone: true }),
  lastOverdueNoticeAt: timestamp("last_overdue_notice_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

/**
 * Applications to /jobs postings. Parallel shape to project_applications
 * (which handles /contracts bids because contracts ARE projects).
 * Separate table because jobs and projects are separate concepts —
 * jobs have compensation/employmentType, projects have budget/isRFP.
 * Admin reviews at /admin/jobs/applications.
 */
export const jobApplications = pgTable("job_applications", {
  id: text("id").primaryKey(),
  jobId: text("job_id").notNull().references(() => jobs.id),
  userId: text("user_id").notNull().references(() => users.id),
  pitch: text("pitch").notNull(),
  portfolioLink: text("portfolio_link"),
  desiredCompensation: text("desired_compensation"),
  status: text("status", {
    enum: ["pending", "approved", "rejected", "withdrawn"],
  }).notNull().default("pending"),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  adminNote: text("admin_note"),
  withdrawnAt: timestamp("withdrawn_at", { mode: "string", withTimezone: true }),
  /**
   * Resume, base64 in Postgres. See the WHY in
   * drizzle/0042_application_resumes.sql: every storeFile() backend is
   * either unprovisioned, public, or container-local, and a resume can
   * be none of those. Nullable because a resume is optional.
   */
  resumeName: text("resume_name"),
  resumeSize: integer("resume_size"),
  resumeBase64: text("resume_base64"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const projectApplications = pgTable("project_applications", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  userId: text("user_id").notNull().references(() => users.id),
  proposedRole: text("proposed_role").notNull(),
  pitch: text("pitch").notNull(),
  hoursPerWeek: integer("hours_per_week").notNull().default(0),
  hoursPerWeekMax: integer("hours_per_week_max"),
  /**
   * Proposed hourly rate in USD. Bounded by the talent's current
   * compliance-tier rate cap (task #48, see `src/lib/rate-bounds.ts`).
   * Null-safe for legacy rows that predate the rate-cap mechanic.
   */
  hourlyRate: numeric("hourly_rate", { precision: 10, scale: 2 }),
  hourlyRateMax: numeric("hourly_rate_max", { precision: 10, scale: 2 }),
  priceMode: text("price_mode", { enum: ["hourly", "fixed", "negotiable"] }),
  fixedPriceMin: numeric("fixed_price_min", { precision: 12, scale: 2 }),
  fixedPriceMax: numeric("fixed_price_max", { precision: 12, scale: 2 }),
  portfolioLink: text("portfolio_link"),
  /**
   * Portfolio documents attached to the proposal. Base64 inline,
   * mirroring projects.rfp_attachments — a link assumes the work is
   * public and linkable, and the strongest evidence is often a case
   * study PDF or a deck that was never posted anywhere. Drains to R2
   * signed URLs with #58.
   */
  attachments: jsonb("attachments").notNull().default([]),
  status: text("status", {
    enum: ["pending", "approved", "rejected", "withdrawn"],
  }).notNull(),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  adminNote: text("admin_note"),
  withdrawnAt: timestamp("withdrawn_at", { mode: "string", withTimezone: true }),
  /** Set when this proposal is included in a quote sent to a client. */
  clientPresentedAt: timestamp("client_presented_at", { mode: "string", withTimezone: true }),
  /**
   * The admin who put this person on the board, when the member never
   * applied (#207). NULL — the normal case — means the member sent
   * this bid themselves.
   *
   * The admin's id rather than a boolean, because "who decided to put
   * this person in front of the client" is the question anyone reading
   * the quote later actually has.
   */
  addedByAdminId: text("added_by_admin_id").references(() => users.id),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const prospectiveContributions = pgTable("prospective_contributions", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id),
  contactName: text("contact_name").notNull(),
  contactEmail: text("contact_email").notNull(),
  proposedRole: text("proposed_role").notNull(),
  pitch: text("pitch").notNull(),
  hoursPerWeek: integer("hours_per_week").notNull().default(0),
  portfolioLink: text("portfolio_link"),
  status: text("status", {
    enum: ["new", "contacted", "converted", "dismissed"],
  }).notNull(),
  reviewedBy: text("reviewed_by").references(() => users.id),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }),
  adminNote: text("admin_note"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Walkthrough, feedback, inbound submissions
// ──────────────────────────────────────────────────────────────────────

export const walkthroughSteps = pgTable("walkthrough_steps", {
  id: text("id").primaryKey(),
  order: integer("order").notNull(),
  tier: text("tier", {
    enum: ["partner", "member", "admin"],
  }).notNull(),
  pillar: text("pillar", {
    enum: ["stem", "creative-media", "professional-services"],
  }),
  title: text("title").notNull(),
  blurb: text("blurb").notNull(),
  surface: text("surface").notNull(),
  surfaceLabel: text("surface_label").notNull(),
  whatToTry: jsonb("what_to_try").$type<string[]>().notNull().default([]),
  feedbackPrompt: text("feedback_prompt"),
});

export const walkthroughProgress = pgTable("walkthrough_progress", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  stepId: text("step_id").notNull().references(() => walkthroughSteps.id),
  completedAt: timestamp("completed_at", { mode: "string", withTimezone: true }).notNull(),
});

export const feedbackEntries = pgTable("feedback_entries", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id),
  surface: text("surface").notNull(),
  surfaceLabel: text("surface_label").notNull(),
  walkthroughStepId: text("walkthrough_step_id").references(() => walkthroughSteps.id),
  sentiment: text("sentiment", {
    enum: ["positive", "confused", "blocker"],
  }).notNull(),
  note: text("note").notNull(),
  pillar: text("pillar", {
    enum: ["stem", "creative-media", "professional-services"],
  }),
  tier: text("tier", {
    enum: ["viewer", "partner", "member"],
  }).notNull(),
  status: text("status", {
    enum: ["new", "triaged", "resolved"],
  }).notNull(),
  adminNote: text("admin_note"),
  triagedBy: text("triaged_by").references(() => users.id),
  triagedAt: timestamp("triaged_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

export const inboundSubmissions = pgTable("inbound_submissions", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  status: text("status", {
    enum: ["new", "in_triage", "needs_info", "converted", "closed_no_action"],
  }).notNull(),
  title: text("title").notNull(),
  submitter: text("submitter").notNull(),
  submitterEmail: text("submitter_email"),
  submitterCompany: text("submitter_company"),
  pillarTags: jsonb("pillar_tags").$type<string[]>().notNull().default([]),
  keywordTags: jsonb("keyword_tags").$type<string[]>().notNull().default([]),
  /**
   * Machine-proposed tags awaiting admin review. Lived only on the
   * TypeScript type until 0023, so accept and reject had nowhere to
   * write and never persisted.
   */
  proposedKeywordTags: jsonb("proposed_keyword_tags")
    .$type<string[]>()
    .notNull()
    .default([]),
  body: text("body").notNull(),
  attachments: jsonb("attachments").notNull().default([]),
  assignedAdminId: text("assigned_admin_id").references(() => users.id),
  triageNote: text("triage_note"),
  deepLinkHref: text("deep_link_href"),
  linkedResourceId: text("linked_resource_id"),
  derived: boolean("derived").notNull().default(false),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

export const landingSubmissionDocuments = pgTable("landing_submission_documents", {
  submissionId: text("submission_id").notNull().references(() => inboundSubmissions.id, { onDelete: "cascade" }),
  documentIndex: integer("document_index").notNull(),
  contentBase64: text("content_base64").notNull(),
}, (table) => [primaryKey({ columns: [table.submissionId, table.documentIndex] })]);

// ──────────────────────────────────────────────────────────────────────
//  $BUILD vouchers (off-chain claim mirror against the real token)
// ──────────────────────────────────────────────────────────────────────

/**
 * One row per earning event's redeemable claim on real $BUILD.
 * Coexists with token_transactions — that table logs what was
 * earned (activity, project, comp stage); this table ledgers the
 * settled claim + swap lifecycle. See the BuildVoucher docblock in
 * src/lib/types.ts for the full rationale.
 *
 * source_ref_id is a soft pointer to token_transactions.id (not a
 * hard FK) because admin_grant issuance may have no upstream
 * transaction — enforcing the FK would block OG-holder backfill.
 * Admin surface renders a warning when source_ref_id is set but
 * no matching TokenTransaction exists.
 *
 * user_id cascades on user delete so hard-deletes purge the
 * associated voucher ledger. Production should prefer soft-delete
 * on users; hard-delete stays available for GDPR-style erasure.
 */
export const buildVouchers = pgTable("build_vouchers", {
  id: text("id").primaryKey(),
  // NOT an FK — accepts sentinel ids for structural pool destinations
  // (house_treasury, house_liquidity_pool) alongside real user ids.
  // Mirrors the RevenueSplit.recipientId pattern.
  userId: text("user_id").notNull(),
  amount: numeric("amount", { precision: 18, scale: 8 }).notNull(),
  sourceType: text("source_type", {
    enum: [
      "project_completion",
      "referral",
      "collaboration",
      "governance",
      "admin_grant",
    ],
  }).notNull(),
  sourceRefId: text("source_ref_id"),
  swapStatus: text("swap_status", {
    enum: ["unswapped", "pending_swap", "swapped", "forfeited"],
  }).notNull().default("unswapped"),
  swappedToTxHash: text("swapped_to_tx_hash"),
  swappedAt: timestamp("swapped_at", { mode: "string", withTimezone: true }),
  issuedAt: timestamp("issued_at", { mode: "string", withTimezone: true }).notNull(),
  notes: text("notes"),
  issuedByUserId: text("issued_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Partner referrals (#267 — referral attribution for /partners page)
// ──────────────────────────────────────────────────────────────────────

export const partnerReferrals = pgTable("partner_referrals", {
  id: text("id").primaryKey(),
  partnerId: text("partner_id").notNull(),
  partnerKind: text("partner_kind", {
    enum: ["saas_partner", "product_affiliate"],
  }).notNull(),
  referrerUserId: text("referrer_user_id").notNull().references(() => users.id),
  leadContactName: text("lead_contact_name").notNull(),
  leadContactEmail: text("lead_contact_email").notNull(),
  leadCompany: text("lead_company"),
  notes: text("notes"),
  status: text("status", {
    enum: ["pending", "converted", "declined", "expired"],
  }).notNull().default("pending"),
  convertedAmountUsd: numeric("converted_amount_usd", { precision: 12, scale: 2 }),
  revshareEarnedUsd: numeric("revshare_earned_usd", { precision: 12, scale: 2 }),
  convertedAt: timestamp("converted_at", { mode: "string", withTimezone: true }),
  declineReason: text("decline_reason"),
  declinedAt: timestamp("declined_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Contract Reserve Pool + Triangulated Composite (Tier 27)
// ──────────────────────────────────────────────────────────────────────

/**
 * Append-only ledger of reserve pool credits + debits per contract.
 * Balance = SUM(amount) for a given projectId. No separate "pool"
 * table — the ledger IS the pool, same pattern as revenue_splits.
 *
 * Recipient not FK'd because it holds user ids OR sentinel strings
 * ("client" for rebates, null for recovery_pool routing).
 */
export const reservePoolLedger = pgTable("reserve_pool_ledger", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, {
    onDelete: "cascade",
  }),
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  direction: text("direction", { enum: ["credit", "debit"] }).notNull(),
  creditReason: text("credit_reason", {
    enum: ["invoice_collection", "unearned_base", "manual_adjustment"],
  }),
  debitReason: text("debit_reason", {
    enum: [
      "bonus_release",
      "replacement_payout",
      "client_rebate",
      "peer_coverage",
      "recovery_pool",
    ],
  }),
  recipientId: text("recipient_id"),
  actorUserId: text("actor_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  rationale: text("rationale"),
  /**
   * The paid invoice an hourly invoice_collection credit was collected
   * on (0066). Null for every other entry, and for fixed or legacy
   * contracts, which are credited once per project.
   */
  sourceInvoiceId: text("source_invoice_id"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
});

/**
 * Snapshotted composite per contributor per contract. Frozen at
 * bonus-decision time so the historical decision stays auditable
 * even if peer/client/admin ratings change later.
 */
export const triangulatedComposites = pgTable("triangulated_composites", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, {
    onDelete: "cascade",
  }),
  contributorUserId: text("contributor_user_id").notNull().references(() => users.id),
  adminRating: numeric("admin_rating", { precision: 3, scale: 2 }),
  peerRating: numeric("peer_rating", { precision: 3, scale: 2 }),
  clientRating: numeric("client_rating", { precision: 3, scale: 2 }),
  effectiveWeights: jsonb("effective_weights")
    .$type<{ admin: number; peer: number; client: number }>()
    .notNull(),
  weightedComposite: numeric("weighted_composite", { precision: 4, scale: 3 }).notNull(),
  bonusReleaseFraction: numeric("bonus_release_fraction", {
    precision: 4,
    scale: 3,
  }).notNull(),
  computedAt: timestamp("computed_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Agreements (signed paperwork registry)
// ──────────────────────────────────────────────────────────────────────

/**
 * One row per signature event. Types + provider are stored as string
 * enums matching the AgreementType / AgreementProvider unions in
 * src/lib/types.ts — Postgres validates the label, TypeScript
 * validates the union at compile time.
 *
 * `user_id` cascades on user delete so admin-initiated hard-deletes
 * of a user account also purge their paperwork. Production ops
 * should prefer soft-delete of users; hard-delete stays available
 * for GDPR-style erasure and cleanup.
 */
/**
 * Task #64 — public community chat. Simple message board, first-name-
 * only display, PII-scrubbed on post. Anyone reads; Partner+ posts.
 * Soft-deleted via deleted_at so moderation stays auditable.
 * parent_message_id is nullable for future threading; MVP is top-level
 * only.
 */
export const communityMessages = pgTable("community_messages", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  parentMessageId: text("parent_message_id"),
  body: text("body").notNull(),
  scrubbedBody: text("scrubbed_body").notNull(),
  piiHits: jsonb("pii_hits").notNull().default([]),
  deletedAt: timestamp("deleted_at", { mode: "string", withTimezone: true }),
  deletedByUserId: text("deleted_by_user_id").references(() => users.id),
  deletionReason: text("deletion_reason"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * An outside party we have paperwork with.
 *
 * Not an FM member and not trying to become one: a client contact, a
 * partner firm, anyone who signs a mutual NCNDA. Keyed on email so the
 * same person across three agreements over two years is one row.
 */
export const counterparties = pgTable("counterparties", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  company: text("company"),
  notes: text("notes"),
  firstSeenAt: timestamp("first_seen_at", { mode: "string", withTimezone: true }).notNull(),
  lastSeenAt: timestamp("last_seen_at", { mode: "string", withTimezone: true }).notNull(),
});

export const agreements = pgTable("agreements", {
  id: text("id").primaryKey(),
  /**
   * The FM member this agreement belongs to, when there is one.
   *
   * NULLABLE since migration 0025. A mutual NCNDA is signed by an
   * outside company that has no user row, and the webhook used to
   * store `ncnda:<email>` here to cope. That cannot satisfy the
   * foreign key, so every NCNDA insert threw and no NCNDA was ever
   * recorded. Outside parties now live in the counterparty columns
   * below and this column means what it says.
   */
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  /**
   * Set instead of userId when the signer is not an FM member.
   *
   * A row of its own rather than name/email/company columns here,
   * because Jamar expects these firms back: "we want to keep them on
   * file, because ideally they will be using our system a lot more."
   * Denormalising would have fixed the crash and left "what has this
   * firm signed with us" unanswerable.
   */
  counterpartyId: text("counterparty_id").references(() => counterparties.id),
  agreementType: text("agreement_type", {
    enum: [
      "talent_data",
      "membership_covenant",
      "loi",
      "seller_agreement",
      "contributor_agreement",
      "sow",
      "other",
    ],
  }).notNull(),
  /**
   * The contract an executed SOW governs (contract flow PR 5). No ON
   * DELETE, like sows.project_id: deleting a contract does not erase
   * what was signed for it.
   */
  projectId: text("project_id").references(() => projects.id),
  /** The executed SOW version this row files. One row per version. */
  sowVersionId: text("sow_version_id").references(() => sowVersions.id),
  version: text("version").notNull(),
  /**
   * Null while an envelope is out for signature. Rows are created at
   * SEND time now, not only on completion, so "who has not signed"
   * is answerable. The webhook fills this in when Documenso reports
   * the envelope complete.
   */
  signedAt: timestamp("signed_at", { mode: "string", withTimezone: true }),
  provider: text("provider", {
    enum: [
      "adobesign",
      "docusign",
      "documenso",
      "manual",
      "in_app",
      "other",
    ],
  }).notNull(),
  externalRef: text("external_ref"),
  storageUrl: text("storage_url"),
  notes: text("notes"),
  // ── Documenso signature tracking ──────────────────────────────────
  // When provider === "documenso" these carry the live envelope handle
  // + state so the webhook state machine can advance the record without
  // an out-of-band lookup. Null for non-Documenso providers.
  documensoEnvelopeId: text("documenso_envelope_id"),
  signatureStatus: text("signature_status", {
    enum: [
      "pending",
      "sent",
      "viewed",
      "completed",
      "rejected",
      "voided",
    ],
  }),
  signatureCompletedAt: timestamp("signature_completed_at", {
    mode: "string",
    withTimezone: true,
  }),
  createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Payout methods (task #63 — payments hub)
// ──────────────────────────────────────────────────────────────────────

/**
 * A contributor's registered outbound payout destinations. One row per
 * rail they've set up; `is_default` picks the settlement target.
 *
 * Replaces the single-rail assumption baked into users.stripe_account_id,
 * which stays in place for backward compatibility during the cutover —
 * the Stripe rail reads it as a fallback when no payout_methods row
 * exists yet.
 *
 * PayPal and Venmo are deliberately excluded (2026-08-28, Jamar).
 * See src/lib/payments/types.ts for the reasoning.
 *
 * SENSITIVE-DATA POSTURE: `external_ref` holds a provider token or a
 * contact handle, never a raw bank account or routing number. The
 * Plaid rail stores its access token in `metadata` and fetches ACH
 * numbers on demand at settlement rather than persisting them.
 */
export const payoutMethods = pgTable("payout_methods", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  rail: text("rail", {
    enum: [
      "stripe_connect",
      "zelle",
      "plaid_ach",
      "crypto_wallet",
      "manual_check",
    ],
  }).notNull(),
  displayLabel: text("display_label").notNull(),
  /** Provider token or contact handle. See types.ts PayoutMethod docs. */
  externalRef: text("external_ref").notNull().default(""),
  /** Non-sensitive extras: venmo phone last-4, plaid item id, chain id. */
  metadata: jsonb("metadata").$type<Record<string, string> | null>(),
  isDefault: boolean("is_default").notNull().default(false),
  verifiedAt: timestamp("verified_at", { mode: "string", withTimezone: true }),
  lastError: text("last_error"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true }).notNull(),
});

// ──────────────────────────────────────────────────────────────────────
//  Full schema re-export bundle (drizzle-kit + client entry)
// ──────────────────────────────────────────────────────────────────────

/**
 * A judgement call an admin made about one piece of member-authored
 * text on /admin/disclosure.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-05)
 *
 * The review page re-ran the guard on every load and listed everything
 * it found, with no way to record that a human had looked. A bio you
 * read and judged acceptable came back on the list every time, so after
 * one pass the page stopped being worth opening.
 *
 * Keyed on a hash of the exact text that was cleared, not on the user.
 * Clearing a member rather than a sentence would whitelist them
 * permanently and the next thing they wrote would go unreviewed.
 * Editing the bio changes the hash and the row returns to the queue,
 * which is the behaviour you want.
 * ─────────────────────────────────────────────────────────────
 */
export const profileDisclosureReviews = pgTable("profile_disclosure_reviews", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** "bio" or "tagline". */
  field: text("field").notNull(),
  /** SHA-256 of the exact text that was cleared. */
  textHash: text("text_hash").notNull(),
  /**
   * Nullable with ON DELETE SET NULL. Deleting the admin who cleared
   * something must not fail on a foreign key, and must not take the
   * decision with it. Who actually did it lives in the audit log,
   * which is the record that is supposed to outlive the account.
   */
  reviewedBy: text("reviewed_by").references(() => users.id, {
    onDelete: "set null",
  }),
  reviewedAt: timestamp("reviewed_at", { mode: "string", withTimezone: true }).notNull(),
  /** Admin-only. Why this text was acceptable. */
  note: text("note"),
});


/**
 * Proving that whoever is approving a quote controls the mailbox they
 * are approving as.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-05)
 *
 * approveCooperativeQuote, declineCooperativeQuote and
 * undoCooperativeQuoteDecision each took the client token and nothing
 * else. Anyone holding the URL could approve a six-figure engagement,
 * choose which builder led it, and type any name and address, which
 * then became the address the SOW envelope was dispatched to. The code
 * described this as the client identifying themselves. It was the
 * client asserting something, which is not the same word.
 *
 * Reading the quote stays open on the token, deliberately. A champion
 * forwarding the proposal up the ladder is the motion working, and
 * putting a sign-in wall in front of the CFO kills the forward you
 * wanted. It is the decision that needs an identity, not the read.
 *
 * WHAT THIS DOES AND DOES NOT CHECK
 *
 * It checks that the signer controls the mailbox. It does not check
 * who they are or whether they were on a list, because that was the
 * call: a quote only ever goes to people close to the deal, plenty of
 * real buyers sign from a personal address, and someone who signs
 * without the authority to sign is answerable for having signed. Same
 * standard every e-signature product uses. The point is that the
 * address on the agreement is real and reachable.
 * ─────────────────────────────────────────────────────────────
 */
export const quoteClientVerifications = pgTable("quote_client_verifications", {
  id: text("id").primaryKey(),
  quoteId: text("quote_id")
    .notNull()
    .references(() => cooperativeQuotes.id, { onDelete: "cascade" }),
  /** Lowercased. What the signature will be attributed to. */
  email: text("email").notNull(),
  /** How they asked to be addressed on the SOW. */
  name: text("name").notNull(),
  /** SHA-256 of the one-time code. The code itself is never stored. */
  codeHash: text("code_hash").notNull(),
  /**
   * Random secret handed to the browser in an httpOnly cookie once the
   * code checks out. Server-side session rather than a signed claim,
   * so revoking is a DELETE.
   */
  sessionToken: text("session_token"),
  /** Wrong guesses. Five and the row is spent. */
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  expiresAt: timestamp("expires_at", { mode: "string", withTimezone: true }).notNull(),
  verifiedAt: timestamp("verified_at", { mode: "string", withTimezone: true }),
});


/**
 * A client, as a thing that exists rather than a string.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-08)
 *
 * projects.client_id was free text. That is why a cooperative quote
 * offered "u_Jamar" as the company name at the top of a client-facing
 * proposal, and why a returning client had no path through the app: a
 * repeat engagement needs something to repeat against, and there was
 * nothing to point at.
 *
 * WHY THIS IS A REFERENCE AND NOT A CRM
 *
 * HubSpot already holds the companies, the contacts, the deals and the
 * history. Copying that here would create a second source of truth that
 * drifts, and would mean retyping what already exists. So this row is a
 * pointer plus the one field needed to render a document without a
 * round trip to the API.
 *
 * hubspot_company_id is nullable on purpose. A relationship can be real
 * before it is in the CRM, and refusing to record one until HubSpot
 * knows about it would recreate the blank-form problem this is meant to
 * remove.
 * ─────────────────────────────────────────────────────────────
 */
export const clients = pgTable("clients", {
  id: text("id").primaryKey(),
  /**
   * As the client writes it themselves. This is what goes at the top of
   * a quote and in the confidentiality line at the foot of it, so it is
   * held locally rather than fetched: a proposal must render even when
   * HubSpot is slow or down.
   */
  displayName: text("display_name").notNull(),
  /** The pointer. Unique when present; absent for a relationship not yet in the CRM. */
  hubspotCompanyId: text("hubspot_company_id"),
  /** Who FM actually talks to. Everything else about them stays in HubSpot. */
  primaryContactName: text("primary_contact_name"),
  primaryContactEmail: text("primary_contact_email"),
  status: text("status", {
    enum: ["prospect", "active", "past"],
  }).notNull().default("active"),
  /** Admin-only. Context a CRM field would not hold well. */
  notes: text("notes"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true }).notNull(),
  createdByUserId: text("created_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
});


export const schema = {
  users,
  accounts,
  sessions,
  verificationTokens,
  projects,
  engagementRecoveryPools,
  attributionEntries,
  revenueSplits,
  quoteSheets,
  clientProposals,
  cooperativeQuotes,
  cooperativeReceipts,
  portfolioItems,
  portfolioFraudSignals,
  mvpScores,
  mvpCompliancePenalties,
  futureModernistRecognitions,
  memberCanonizations,
  cohortSpotlights,
  membershipApplications,
  inviteLinks,
  tokenTransactions,
  notifications,
  auditLogEntries,
  jobs,
  whitelistTiers,
  whitelistPurchases,
  consultationRequests,
  mediaAssets,
  storeCategories,
  products,
  sellerApplications,
  orders,
  invoices,
  servicePartners,
  ecosystemPartners,
  productAffiliates,
  artistEpks,
  peerReviews,
  customerFeedback,
  customerFeedbackTokens,
  calendarAvailability,
  calendarBlocks,
  calendarMeetings,
  meetingMinutes,
  chatThreads,
  chatMessages,
  projectMilestones,
  projectApplications,
  jobApplications,
  prospectiveContributions,
  walkthroughSteps,
  walkthroughProgress,
  feedbackEntries,
  inboundSubmissions,
  agreements,
  buildVouchers,
  reservePoolLedger,
  triangulatedComposites,
  partnerReferrals,
  communityMessages,
  payoutMethods,
  profileDisclosureReviews,
  quoteClientVerifications,
  clients,
  sows,
  sowVersions,
  cooperativeQuoteVersions,
} as const;

// ──────────────────────────────────────────────────────────────
//  Timesheets — drizzle/0049. See that file for the reasoning.
// ──────────────────────────────────────────────────────────────

/**
 * The live record of work done. Editable while the engagement runs.
 *
 * work_date is a DATE and not a timestamp on purpose: the document
 * says "Aug 25", and storing an instant would invent a precision
 * nobody recorded.
 */
export const timeEntries = pgTable("time_entries", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  /** Who did the work. */
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Who typed it in, when that is somebody else. */
  loggedByUserId: text("logged_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  workDate: date("work_date").notNull(),
  hours: numeric("hours", { precision: 6, scale: 2 }).notNull(),
  description: text("description").notNull(),
  /** Drives the * and † marks on the rendered sheet. */
  precision: text("precision", {
    enum: ["exact", "estimated", "provisional"],
  })
    .notNull()
    .default("exact"),
  /** No-charge, written-off and unpriced work. Shown, not hidden. */
  billable: boolean("billable").notNull().default(true),
  exclusionReason: text("exclusion_reason"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A timesheet issued from those entries at a moment in time.
 *
 * Snapshots its lines rather than joining back, same rule as
 * remittances: a document that recomputes from current state is not
 * evidence. A client holding a sheet saying 14.25 hours must still
 * see 14.25 next year.
 */
export const timesheets = pgTable("timesheets", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  /** Null while a draft. Issuing makes it a document. */
  issuedAt: timestamp("issued_at", { mode: "string", withTimezone: true }),
  /** The revision chain, so the reconciliation line is computed. */
  supersedesId: text("supersedes_id"),
  title: text("title").notNull(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  /** Client-facing gross, snapshotted. The net is derived, never stored. */
  hourlyRate: numeric("hourly_rate", { precision: 12, scale: 2 }).notNull(),
  /** Frozen lines. Shape matches TimesheetLine in src/lib/timesheet.ts. */
  lines: jsonb("lines").notNull().default([]),
  /** Work done and deliberately not charged. */
  excluded: jsonb("excluded").notNull().default([]),
  totalHours: numeric("total_hours", { precision: 8, scale: 2 }).notNull(),
  totalAmount: numeric("total_amount", { precision: 12, scale: 2 }).notNull(),
  /** Hours already reported on the sheet this one supersedes. */
  priorHours: numeric("prior_hours", { precision: 8, scale: 2 })
    .notNull()
    .default("0"),
  /** "Eastern Time · nearest quarter-hour". A claim about method. */
  methodNote: text("method_note"),
  /** The invoice this sheet is the evidence for. */
  invoiceId: text("invoice_id").references(() => invoices.id, {
    onDelete: "set null",
  }),
  /** Credential for the client-facing view. Null until issued. */
  clientToken: text("client_token").unique(),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});


// ──────────────────────────────────────────────────────────────
//  Admin / PM reviews — drizzle/0052. Reasoning lives in that file.
// ──────────────────────────────────────────────────────────────

/**
 * What a Builder or a client says about the person who RAN the
 * engagement, as opposed to the people who delivered it.
 *
 * Dimensions are PM-specific on purpose: Craft and Collaboration from
 * the peer set do not describe project management, and "paid on time"
 * is the thing a Builder most needs a way to say.
 */
export const adminReviews = pgTable("admin_reviews", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  /** The admin being rated, drawn from projects.adminUserIds. */
  subjectUserId: text("subject_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Null for a client: they have no account, only a token. */
  reviewerUserId: text("reviewer_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  source: text("source", { enum: ["builder", "client"] }).notNull(),

  // 1..5. Null means "did not answer", which is not the middle of the
  // scale and is skipped by the aggregate rather than counted.
  scopeClarity: integer("scope_clarity"),
  responsiveness: integer("responsiveness"),
  shieldedFromChurn: integer("shielded_from_churn"),
  /** Builder-only. A client cannot know when talent was paid. */
  paidOnTime: integer("paid_on_time"),

  prose: text("prose"),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
  /** axis -> what would have been better. See drizzle/0054. */
  axisReasons: jsonb("axis_reasons").$type<Record<string, string>>(),
});

// ──────────────────────────────────────────────────────────────
//  Engagement roles — drizzle/0053. Reasoning in that file and in
//  src/lib/engagement-roles.ts.
// ──────────────────────────────────────────────────────────────

/**
 * What somebody did on one engagement, so a review asks only about
 * that.
 *
 * Per project rather than per user: the same two people swap jobs
 * between engagements, and a role on the user row would be a job
 * title rather than what a reviewer is being asked about.
 *
 * Optional. Where no roles are assigned the review form asks every
 * axis and the reviewer skips what they cannot speak to.
 */
export const engagementRoles = pgTable("engagement_roles", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** One of the six in ENGAGEMENT_ROLES. Enforced by a CHECK. */
  role: text("role").notNull(),
  /** Assigning a role changes what somebody can be judged on. */
  assignedByUserId: text("assigned_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * What somebody's OWN rating counts as. drizzle/0057.
 *
 * Deliberately not a column on engagement_roles: that table says what
 * a person is ASKED ABOUT, this one says which slot their answer lands
 * in. Rob is asked about scope clarity because he held
 * delivery_oversight, and separately his rating counts as a PEER
 * reading because he studied design. Neither fact implies the other.
 *
 * Unique on (project, user): the blend weights slots 0.4 / 0.4 / 0.2,
 * so somebody in two slots would carry weight twice.
 *
 * Only assignable where the peer slot cannot fill itself — see
 * lib/review-slots.
 */
export const engagementReviewSlots = pgTable("engagement_review_slots", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** "peer" or "pm". No "client": a client has no account to assign. */
  slot: text("slot", { enum: ["peer", "pm"] }).notNull(),
  /** This changes how much somebody's opinion moves money. */
  assignedByUserId: text("assigned_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Somebody taken off a live engagement. drizzle/0058.
 *
 * A row rather than an edit to assignedMemberIds, because being
 * swapped off is an OUTCOME. Removing them from the array would make
 * the contract read as though they were never there — reviews would
 * detach, the engagement would leave their history, and grading would
 * see a clean record.
 *
 * Stays readable at conclusion beside the ratings, which is the point:
 * "getting benched needs to remain a contract result at conclusion so
 * people are graded appropriately."
 */
export const engagementBenchings = pgTable("engagement_benchings", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Null until the seat is refilled. */
  replacedByUserId: text("replaced_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  /** Required. A bench with no stated reason follows somebody around. */
  reason: text("reason").notNull(),
  benchedByUserId: text("benched_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * A review round. drizzle/0059.
 *
 * Jamar: "If I'm not configuring a review to reach the customer and
 * related parties there shouldn't be any reviewing happening at all."
 *
 * So no review of any kind is accepted unless a round is open, and
 * opening it signals everybody at the same moment. draft is where an
 * admin assigns roles and slots and sees exactly what each person
 * will be asked; open is the one deliberate act that sends it; closed
 * ends submissions and finalises the blend.
 *
 * `configuration` freezes roles and slots as they stood at open, so a
 * later edit cannot retroactively change what somebody was asked or
 * how much their answer counted. Without that, "configure before we
 * send" is a suggestion: an admin could open a round, watch an
 * unflattering rating arrive, and move the rater out of the peer slot.
 */
export const engagementReviewRounds = pgTable("engagement_review_rounds", {
  id: text("id").primaryKey(),
  projectId: text("project_id")
    .notNull()
    .references(() => projects.id, { onDelete: "cascade" }),
  status: text("status", { enum: ["draft", "open", "closed"] })
    .notNull()
    .default("draft"),
  configuration: jsonb("configuration").$type<{
    roles: Record<string, string[]>;
    slots: Record<string, "peer" | "pm">;
  }>(),
  openedByUserId: text("opened_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  openedAt: timestamp("opened_at", { mode: "string", withTimezone: true }),
  closedByUserId: text("closed_by_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  closedAt: timestamp("closed_at", { mode: "string", withTimezone: true }),
  createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
    .notNull()
    .defaultNow(),
});

/**
 * Who must hold the link before a round counts as open. drizzle/0059.
 *
 * "Everyone at the same time" is only true if everyone actually has
 * it, so reviewing stays shut until every row here is delivered or
 * recorded as reached another way. A bounced client address would
 * otherwise freeze a round forever, and a rule people have to lie to
 * is worse than no rule.
 */
export const engagementReviewRecipients = pgTable(
  "engagement_review_recipients",
  {
    id: text("id").primaryKey(),
    roundId: text("round_id")
      .notNull()
      .references(() => engagementReviewRounds.id, { onDelete: "cascade" }),
    /** Null for a client contact, who has no account. */
    userId: text("user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    email: text("email").notNull(),
    kind: text("kind", { enum: ["member", "client"] }).notNull(),
    deliveryStatus: text("delivery_status", {
      enum: ["pending", "delivered", "failed"],
    })
      .notNull()
      .default("pending"),
    deliveryError: text("delivery_error"),
    deliveredAt: timestamp("delivered_at", { mode: "string", withTimezone: true }),
    reachedManuallyByUserId: text("reached_manually_by_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    reachedManuallyReason: text("reached_manually_reason"),
    createdAt: timestamp("created_at", { mode: "string", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);
