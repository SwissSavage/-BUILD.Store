/**
 * The terms a Builder accepts on a direct engagement, as a record
 * (contract flow PR 4).
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11)
 *
 * The Builder signs nothing new: accepting the terms on a direct
 * engagement is their record of confirmation (decision 2 in
 * docs/contract-flow-review.md). So what they accepted has to be kept
 * exactly as they saw it, and a change has to be a new set of terms
 * they accept or decline, not an edit underneath an acceptance that
 * still reads "accepted".
 *
 * Only what the Builder is shown counts as a term here: the basis,
 * what they are guaranteed, what they can earn on top, the hours cap,
 * the scope, and the client rate.
 *
 * REVISED (2026-12-15): THE CLIENT RATE IS A TERM
 *
 * Until now the client rate was left out on the grounds that it was
 * never on the Builder's screen, so a change to it alone asked them
 * nothing and was written into a pending offer in place. Jamar
 * reversed the premise: everyone on an engagement sees the whole
 * engagement, the client rate, the contract value and what each
 * person earns. "We don't care if they see what other people are
 * earning. It's been a known on shared contracts the whole time and
 * we regularly make that information available." The 85/15 is in the
 * signed agreement, so the split was never private.
 *
 * And a signed rate is fixed: "Builders can't change their own rate
 * after the deal closes, that is an account owner decision. Once it's
 * signed that rate is fixed unless the scope changes." So a change to
 * the client rate is a new version of the terms the Builder accepts,
 * like any other change, never an edit under an offer they are
 * reading. See docs/handoff-engagement-transparency.md.
 *
 * Unchanged by that: reviews stay depersonalized, the client's tracker
 * shows the client nothing about what Builders are paid, a Builder
 * still cannot type a rate, and someone not on the engagement sees
 * nothing.
 * ─────────────────────────────────────────────────────────────
 */
import { suggestedClientHourlyRate } from "@/lib/quote-pricing";

export interface EngagementTermsSnapshot {
  title: string;
  scope: string;
  basis: "hourly" | "fixed";
  ceilingHours: number | null;
  /** Guaranteed on acceptable delivery. Per hour when hourly. */
  baseAmount: number;
  /** Earnable on top. Null when there is none. */
  bonusAmount: number | null;
  /**
   * What the client pays: per hour when hourly, the total when fixed.
   * A term since 2026-12-15. Null only where none was ever recorded.
   */
  clientRate: number | null;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** The terms on a project row: in force once accepted, on offer before. */
export function termsOfProject(p: {
  title: string;
  description: string;
  engagementScope: string | null;
  engagementBasis: string | null;
  engagementCeilingHours: string | null;
  talentBaseAmount: string | null;
  talentBonusAmount: string | null;
  engagementRate: string | null;
}): EngagementTermsSnapshot {
  return {
    title: p.title,
    scope: p.engagementScope ?? p.description,
    basis: p.engagementBasis === "fixed" ? "fixed" : "hourly",
    ceilingHours: num(p.engagementCeilingHours),
    baseAmount: num(p.talentBaseAmount) ?? 0,
    bonusAmount: num(p.talentBonusAmount),
    clientRate: num(p.engagementRate),
  };
}

/**
 * The terms on an engagement_terms row.
 *
 * `projectRate` is the project's engagement_rate. Rows written by the
 * 0063 backfill carry no client_rate; the rate that went with them is
 * the one on the project, so without this every edit to such an
 * engagement would read as a change to what the client pays.
 */
export function termsOfRow(
  r: {
  title: string;
  scope: string;
  basis: string;
  ceilingHours: string | null;
  baseAmount: string;
  bonusAmount: string | null;
  clientRate: string | null;
  },
  projectRate: string | null = null,
): EngagementTermsSnapshot {
  return {
    title: r.title,
    scope: r.scope,
    basis: r.basis === "fixed" ? "fixed" : "hourly",
    ceilingHours: num(r.ceilingHours),
    baseAmount: num(r.baseAmount) ?? 0,
    bonusAmount: num(r.bonusAmount),
    clientRate: num(r.clientRate) ?? num(projectRate),
  };
}

/** Column values for an engagement_terms row. */
export function termsRowValues(t: EngagementTermsSnapshot) {
  return {
    title: t.title,
    scope: t.scope,
    basis: t.basis,
    ceilingHours: t.ceilingHours === null ? null : String(t.ceilingHours),
    baseAmount: String(t.baseAmount),
    bonusAmount: t.bonusAmount && t.bonusAmount > 0 ? String(t.bonusAmount) : null,
    clientRate: t.clientRate === null ? null : String(t.clientRate),
  };
}

/**
 * Column values that put these terms in force on the project row.
 *
 * The client rate is not here: it reaches the project only together
 * with the basis it prices (PR 354 review), which the callers do.
 */
export function termsProjectValues(t: EngagementTermsSnapshot) {
  return {
    title: t.title,
    description: t.scope,
    engagementScope: t.scope,
    engagementBasis: t.basis,
    engagementCeilingHours: t.ceilingHours === null ? null : String(t.ceilingHours),
    talentBaseAmount: String(t.baseAmount),
    talentBonusAmount: t.bonusAmount && t.bonusAmount > 0 ? String(t.bonusAmount) : null,
  };
}

/**
 * What changed for the Builder between two sets of terms, in their
 * words. Empty means nothing they are asked to accept moved. The title
 * is the engagement's name, not a term.
 *
 * A CLIENT RATE CHANGE IS AN AMENDMENT, EITHER WAY (2026-12-17)
 *
 * The client rate is a term (2026-12-15, docs/handoff-engagement-
 * transparency.md): once signed it is fixed unless the scope changes,
 * and a change is a new offer the Builder accepts. That holds when the
 * rate goes UP too. A client renegotiating upward only helps the
 * margin, and the new rate still does not take effect until the
 * Builder accepts the amendment. This is deliberate, not a bug: do not
 * add a fast path that applies an increase without them. SwissSavage,
 * review of PR 370: "That is the honest reading of the rule and I am
 * not asking you to special-case it."
 */
export function builderTermChanges(
  from: EngagementTermsSnapshot,
  to: EngagementTermsSnapshot,
): string[] {
  const changes: string[] = [];
  if (from.basis !== to.basis) changes.push("hourly or fixed");
  if (from.baseAmount !== to.baseAmount) changes.push("your guaranteed pay");
  if ((from.bonusAmount ?? 0) !== (to.bonusAmount ?? 0)) changes.push("what you can earn on top");
  if (from.ceilingHours !== to.ceilingHours) changes.push("the hours cap");
  if (from.scope.trim() !== to.scope.trim()) changes.push("the scope");
  if (from.clientRate !== to.clientRate) changes.push("what the client pays");
  return changes;
}

/**
 * The rate rules on an edit, the same standard the composer holds a new
 * engagement to: the Builder's share is never more than the client
 * pays, and an hourly client rate under the standard for what the
 * Builder is guaranteed needs the override and a reason, on the record.
 *
 * Checked only when the client rate or the payout actually moved, so a
 * grandfathered engagement already under the standard can still have
 * its name or reference material changed without re-arguing its rate.
 */
export function editedRateProblem(input: {
  basis: "hourly" | "fixed";
  clientRate: number;
  payout: number;
  guaranteed: number;
  rateOverride: boolean;
  rateException: string;
}): string | null {
  const { basis, clientRate, payout, guaranteed } = input;
  if (!Number.isFinite(payout) || payout <= 0) {
    return basis === "hourly"
      ? "Enter what the Builder is paid per hour."
      : "Enter what the Builder is paid.";
  }
  if (payout > clientRate) {
    return `The Builder's pay ($${payout}) is more than the client pays ($${clientRate}).`;
  }
  if (basis === "hourly" && guaranteed > 0) {
    const floor = suggestedClientHourlyRate(guaranteed);
    if (clientRate < floor) {
      if (!input.rateOverride) {
        return `$${clientRate}/hr is under the $${floor} standard for a Builder guaranteed $${guaranteed}. Tick "Charge under the standard" and say why if that is the deal.`;
      }
      if (input.rateException.trim().length < 3) {
        return `$${clientRate}/hr is under the $${floor} standard. Say why in one line (grandfathered rate, prior arrangement, strategic) and it goes on the record.`;
      }
    }
  }
  return null;
}

/**
 * The Builder a set of terms is addressed to, or null when nobody can
 * say.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11, revised 2026-12-15)
 *
 * The decision used to be gated on being on the engagement's roster,
 * and the terms row did not say whose they were. A direct engagement
 * starts with one Builder, but the roster moves: an admin can add a
 * member, and a replacement is added beside the person benched. From
 * then on any of them could accept or decline terms composed for
 * somebody else, committing that person's hours at that person's rate.
 *
 * Rows written since drizzle/0068 name the Builder. Until 2026-12-15 a
 * row that named nobody fell back to the roster: a roster of exactly
 * one was taken to be that person. Bayu's review of PR 365 showed why
 * that is wrong. A accepts, an old amendment names nobody, A is
 * replaced by B, and once A is off the roster the rule hands B the
 * amendment that was put to A, with A's pay on it. A roster says who
 * is on the job now, not who an offer was made to.
 *
 * So the row's own talent_user_id is the only answer. drizzle/0070
 * fills it from the record where the record can say (the compose
 * audit entry, cross-checked against who accepted earlier versions),
 * and an admin attributes the rest explicitly
 * (attributeEngagementTerms), on the audit log, with a reason. A row
 * that names nobody stays locked until then.
 * ─────────────────────────────────────────────────────────────
 */
export function termsAddressee(terms: { talentUserId: string | null }): string | null {
  return terms.talentUserId ?? null;
}

/** Why an unattributed row cannot be decided, and what unlocks it. */
export const UNATTRIBUTED_TERMS_REFUSAL =
  "These terms do not name the Builder they are for, so nobody can accept or decline them yet. An admin has to say who they were offered to first.";

/**
 * Why this person may not accept or decline these terms, or null when
 * they may.
 *
 * The control and its guard are one function, called twice:
 * decideEngagementTerms refuses with this message, and the review page
 * shows the Accept and Decline buttons only when it is null. Still on
 * the roster as well as named, so taking a Builder off an engagement
 * takes the decision with them.
 */
export function termsDecisionRefusal(
  userId: string,
  terms: { talentUserId: string | null },
  assignedMemberIds: readonly string[],
): string | null {
  if (!assignedMemberIds.includes(userId)) return "These terms are not addressed to you.";
  const addressee = termsAddressee(terms);
  if (addressee === null) return UNATTRIBUTED_TERMS_REFUSAL;
  if (addressee !== userId) return "These terms are not addressed to you.";
  return null;
}

/** Who is reading the engagement panel, as far as its numbers go. */
export type EngagementPanelViewer = "admin" | "talent" | "teammate" | "other";

export interface EngagementPanelView {
  viewer: EngagementPanelViewer;
  /** What the client pays. Everyone on the engagement (2026-12-15). */
  showClientRate: boolean;
  /** The caption under the Builder's pay, or null when this reader is not shown the pay. */
  payCaption: string | null;
  /** Said to somebody else on the engagement: whose terms these are, and who decides them. */
  teammateNote: string | null;
  /** The line about a pending amendment, and the label of its link to the review screen when this reader gets one. */
  amendment: { text: string; linkLabel: string | null } | null;
}

/**
 * What the engagement panel shows this reader.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11)
 *
 * The panel used to pick its reader by roster membership, so after a
 * second Builder was added to an engagement both were told amended
 * terms were "waiting on you", both were sent to the review screen,
 * and both saw the addressed Builder's pay captioned "Paid to you".
 * Only one of them could act, by termsDecisionRefusal, and the other
 * was being shown somebody else's pay.
 *
 * So the panel decides by the same check the decision does: the
 * reader is the Builder only when termsDecisionRefusal lets them
 * decide these terms. Anyone else on the roster is told the terms are
 * with another Builder, and is not sent to decide them.
 *
 * REVISED (2026-12-15): WHO SEES WHICH NUMBER
 *
 * Everyone on the engagement sees the whole engagement: the client
 * rate, what the Builder is guaranteed and what they can earn on top.
 * Jamar: "We don't care if they see what other people are earning.
 * It's been a known on shared contracts the whole time." That used to
 * be admins only, then the addressed Builder's pay only to them; both
 * are reversed (docs/handoff-engagement-transparency.md). What did not
 * change is who may accept: that is still the one Builder the terms
 * name. Seeing is not deciding. Someone not on the engagement sees
 * nothing, and the client's own tracker is a different screen.
 *
 * `terms` is the latest version on the engagement, pending or not:
 * every version is addressed to the same Builder (updateEngagement),
 * and the pay on the project is theirs.
 *
 * NO TERMS TO READ (2026-12-17, review of PR 369)
 *
 * `terms: null` is its own case, not terms that name nobody. Every
 * engagement has a terms row: composeEngagement writes it in the same
 * transaction that sets engagement_state, and 0063 gave every older
 * engagement version 1. So on the project page null means the read
 * failed. Telling someone the terms "do not say yet which Builder they
 * are for" would be false. The figures are the project's, and since the
 * 2026-12-15 revision everyone on the engagement sees them, so they are
 * still shown, captioned for the Builder rather than "you". What is not
 * known is who may decide, so nobody is sent to decide, and the note
 * says the terms could not be read.
 * ─────────────────────────────────────────────────────────────
 */
/** Said when the engagement's terms could not be read, so who they are with is not known. */
export const TERMS_UNREADABLE_NOTE =
  "The terms for this engagement could not be read just now, so who they are with is not shown. Reload the page. If it stays like this, tell an admin.";

export function engagementPanelView(input: {
  userId: string | null;
  isAdmin: boolean;
  assignedMemberIds: readonly string[];
  terms: { talentUserId: string | null } | null;
  amendmentPending: boolean;
}): EngagementPanelView {
  const { userId, isAdmin, assignedMemberIds, amendmentPending } = input;
  if (isAdmin) {
    return {
      viewer: "admin",
      showClientRate: true,
      payCaption: "Builder is paid",
      teammateNote: null,
      amendment: amendmentPending
        ? {
            text: "An amendment is waiting on the Builder. These are the terms in force until they accept it.",
            linkLabel: "See what the Builder sees",
          }
        : null,
    };
  }
  if (!userId || !assignedMemberIds.includes(userId)) {
    return { viewer: "other", showClientRate: false, payCaption: null, teammateNote: null, amendment: null };
  }
  if (input.terms === null) {
    return {
      viewer: "teammate",
      showClientRate: true,
      payCaption: "Builder is paid",
      teammateNote: TERMS_UNREADABLE_NOTE,
      amendment: null,
    };
  }
  const terms = input.terms;
  if (termsDecisionRefusal(userId, terms, assignedMemberIds) === null) {
    return {
      viewer: "talent",
      showClientRate: true,
      payCaption: "Paid to you",
      teammateNote: null,
      amendment: amendmentPending
        ? {
            text: "Amended terms are waiting on you. These are the terms in force until you accept them.",
            linkLabel: "Review the change",
          }
        : null,
    };
  }
  const named = termsAddressee(terms) !== null;
  return {
    viewer: "teammate",
    showClientRate: true,
    payCaption: "Builder is paid",
    teammateNote: named
      ? "These terms are with another Builder on this engagement. Only they can accept or decline them."
      : "These terms do not say yet which Builder on this engagement they are for. An admin can settle it.",
    amendment: amendmentPending
      ? {
          text: named
            ? "Amended terms are with another Builder on this engagement. These are the terms in force until they answer."
            : "Amended terms are waiting, but they do not say yet which Builder they are for. These are the terms in force until an admin settles it.",
          linkLabel: null,
        }
      : null,
  };
}
