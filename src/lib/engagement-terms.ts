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
 * what they are guaranteed, what they can earn on top, the hours cap
 * and the scope. The client rate is never on their screen, so changing
 * it alone does not ask them anything.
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
}): EngagementTermsSnapshot {
  return {
    title: p.title,
    scope: p.engagementScope ?? p.description,
    basis: p.engagementBasis === "fixed" ? "fixed" : "hourly",
    ceilingHours: num(p.engagementCeilingHours),
    baseAmount: num(p.talentBaseAmount) ?? 0,
    bonusAmount: num(p.talentBonusAmount),
  };
}

/** The terms on an engagement_terms row. */
export function termsOfRow(r: {
  title: string;
  scope: string;
  basis: string;
  ceilingHours: string | null;
  baseAmount: string;
  bonusAmount: string | null;
}): EngagementTermsSnapshot {
  return {
    title: r.title,
    scope: r.scope,
    basis: r.basis === "fixed" ? "fixed" : "hourly",
    ceilingHours: num(r.ceilingHours),
    baseAmount: num(r.baseAmount) ?? 0,
    bonusAmount: num(r.bonusAmount),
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
  };
}

/** Column values that put these terms in force on the project row. */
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
  /** What the client pays. Admins only. */
  showClientRate: boolean;
  /** The caption under the Builder's pay, or null when this reader is not shown the pay. */
  payCaption: string | null;
  /** Said to somebody else on the engagement in place of the pay. */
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
 * with another Builder and is not shown the amount. Under-exposed on
 * purpose: another Builder's pay is not theirs to see.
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
 * are for" would be false, and showing them the pay would fail open.
 * They are told the terms could not be read, and shown no figure.
 * ─────────────────────────────────────────────────────────────
 */
/** Said in place of the pay when the engagement's terms could not be read. */
export const TERMS_UNREADABLE_NOTE =
  "The terms for this engagement could not be read just now, so the pay is not shown. Reload the page. If it stays like this, tell an admin.";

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
      showClientRate: false,
      payCaption: null,
      teammateNote: TERMS_UNREADABLE_NOTE,
      amendment: null,
    };
  }
  const terms = input.terms;
  if (termsDecisionRefusal(userId, terms, assignedMemberIds) === null) {
    return {
      viewer: "talent",
      showClientRate: false,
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
    showClientRate: false,
    payCaption: null,
    teammateNote: named
      ? "These terms are with another Builder on this engagement. Their pay is not shown here."
      : "These terms do not say yet which Builder on this engagement they are for, so the pay is not shown here. An admin can settle it.",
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
