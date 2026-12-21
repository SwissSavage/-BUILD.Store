/**
 * Compose an engagement directly, with the lift on the admin and one
 * click on the Builder.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-08)
 *
 * Every path into work ran through an RFP: post it, dispatch it, take
 * bids, compile a quote, have the client choose. That is the right
 * shape for cold acquisition and the wrong shape for most of how FM
 * sells. A returning client asking for the person they worked with last
 * time had no route at all.
 *
 * What actually happens is a deal, a stage of closed-won, and work
 * starting. That is fine, and it is not the problem. The problem is
 * that the only record of what was agreed is a text message, which is
 * acceptable for a solo shop and a liability for the enterprise one FM
 * is building toward.
 *
 * So this does not slow the motion down. It produces the record at the
 * speed the motion already moves, from one screen, entered once.
 *
 * WHY THERE IS NO HOT START
 *
 * The first cut had one button: Start engagement. It created the deal,
 * set the project running, assigned the Builder and notified them, in
 * one press, off terms the Builder had never seen. Jamar: "I don't
 * think a raw hot start should be an option. That leaves open principal
 * agent problems and all that's needed really is one review and click
 * from talent."
 *
 * He is right, and the specific exposure is worth naming: FM would be
 * committing someone else's hours, at a rate they had not confirmed, to
 * a not-to-exceed ceiling they had never seen, to a client who was
 * already being told work had started. Every one of those is FM
 * speaking for the Builder. One review and one click closes all of it,
 * and the engagement being composed right now is the case in point:
 * the ceiling is unknown until Ozy says how long she needs.
 *
 * THE LIFT IS STILL ONE-SIDED
 *
 * The admin enters everything. The Builder is assigned rather than
 * asked to apply, and fills in nothing: they read one screen and press
 * Accept. The client is not asked to write a brief or post a contract.
 * The agreement is generated from what the admin already typed.
 * ─────────────────────────────────────────────────────────────
 */
"use server";

import { engagementHref } from "@/lib/notification-href";
import { brandedEmail } from "@/lib/email-shell";
import { randomUUID } from "crypto";
import { revalidatePath } from "next/cache";
import { and, desc, eq, isNull, max, ne } from "drizzle-orm";
import { db } from "@/db/client";
import { clients, engagementTerms, projects } from "@/db/schema";
import { getCurrentUser, requireAdmin } from "@/lib/auth-stub";
import { getUserById } from "@/lib/readers/users";
import {
  getHubspotDeal,
  createHubspotEngagementDeal,
  getHubspotCompany,
} from "@/lib/crm-stub";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { notify } from "@/lib/writers/notifications";
import { sendTransactionalEmail } from "@/lib/email";
import { suggestedClientHourlyRate } from "@/lib/quote-pricing";
import { deriveSplit } from "@/lib/bonus-reconciliation";
import {
  parseHubspotCompanyId,
  parseHubspotDealId,
  readEngagementFiles,
  readEngagementLinks,
  type EngagementFile,
  type EngagementLink,
} from "@/lib/engagement-references";
import { publicName, type Industry } from "@/lib/types";
import { pushDealWon } from "@/lib/sow-documents";
import {
  builderTermChanges,
  editedRateProblem,
  termsOfProject,
  termsOfRow,
  termsAddressee,
  termsDecisionRefusal,
  termsProjectValues,
  termsRowValues,
  type EngagementTermsSnapshot,
} from "@/lib/engagement-terms";

export type ComposeEngagementResult =
  | { ok: true; projectId: string; talentName: string; emailed: boolean }
  | { ok: false; error: string };

export type EngagementDecisionResult =
  | { ok: true; state: "accepted" | "declined" }
  | { ok: false; error: string };

function appBaseUrl(): string {
  return (process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "").replace(/\/$/, "");
}

/**
 * Find or create the client record.
 *
 * Keyed on the HubSpot company when there is one, so picking the same
 * company twice links to one row rather than making a second. A
 * relationship with no CRM record yet still gets a row, because
 * refusing to record one until HubSpot knows about it would recreate
 * the blank-form problem this exists to remove.
 */
async function resolveClient(input: {
  clientId: string;
  hubspotCompanyId: string;
  displayName: string;
  contactName: string;
  contactEmail: string;
  adminId: string;
}): Promise<{ id: string; displayName: string } | null> {
  if (input.clientId) {
    const [existing] = await db
      .select({ id: clients.id, displayName: clients.displayName })
      .from(clients)
      .where(eq(clients.id, input.clientId))
      .limit(1);
    if (existing) return existing;
  }

  if (input.hubspotCompanyId) {
    const [linked] = await db
      .select({ id: clients.id, displayName: clients.displayName })
      .from(clients)
      .where(eq(clients.hubspotCompanyId, input.hubspotCompanyId))
      .limit(1);
    if (linked) return linked;
  }

  // The name HubSpot holds beats the one typed into the box, when both
  // exist, so the record matches the CRM rather than drifting from it.
  let displayName = input.displayName.trim();
  if (input.hubspotCompanyId) {
    const company = await getHubspotCompany(input.hubspotCompanyId);
    if (company?.name) displayName = company.name;
  }
  if (displayName.length < 2) return null;

  const row = {
    id: `cl_${randomUUID()}`,
    displayName,
    hubspotCompanyId: input.hubspotCompanyId || null,
    primaryContactName: input.contactName.trim() || null,
    primaryContactEmail: input.contactEmail.trim().toLowerCase() || null,
    status: "active" as const,
    notes: null,
    createdAt: new Date().toISOString(),
    createdByUserId: input.adminId,
  };
  await db.insert(clients).values(row);
  return { id: row.id, displayName };
}

/** Plain text, because this is read on a phone between two other jobs. */
function reviewEmailBody(input: {
  talentName: string;
  clientDisplayName: string;
  title: string;
  scope: string;
  terms: string;
  links: EngagementLink[];
  files: EngagementFile[];
  reviewUrl: string;
}): string {
  const refs = [
    ...input.links.map((l) => `  ${l.label}: ${l.url}`),
    ...input.files.map((f) => `  ${f.name} (attached on the review page)`),
  ];
  return [
    `${input.talentName},`,
    ``,
    `${input.clientDisplayName} wants you on this. Nothing is committed until you say yes.`,
    ``,
    `${input.title}`,
    `${input.scope}`,
    ``,
    `Terms: ${input.terms}`,
    ...(refs.length ? [``, `Reference material:`, ...refs] : []),
    ``,
    `Read it and accept or decline here:`,
    input.reviewUrl,
    ``,
    `If the rate or the hours are wrong, decline and say why. Nobody has`,
    `told the client work has started.`,
    ``,
    `Future Modern`,
  ].join("\n");
}

/** One line, the way it reads on the review screen and in the email. */
function describeTerms(input: {
  basis: string;
  clientRate: number;
  payout: number;
  ceiling: number | null;
}): string {
  if (input.basis === "fixed") {
    return `Fixed price. You are paid $${input.payout.toLocaleString()}.`;
  }
  const ceiling = input.ceiling
    ? ` Not to exceed ${input.ceiling} hours.`
    : " No hours cap set; tell us what you need and it goes in.";
  return `$${input.payout}/hr to you.${ceiling}`;
}

/**
 * Create the engagement in the awaiting-talent state and email the
 * Builder.
 *
 * Returns a result rather than throwing. Next redacts server action
 * errors in production and a thrown error re-renders the page from
 * server state, which on a form this long means losing everything
 * typed. That happened on the quote compiler and cost an afternoon.
 *
 * No HubSpot deal is created here. A deal for terms that get declined
 * is junk in the CRM that somebody has to go and close as lost, and the
 * deal is the record of work agreed, so it is created on acceptance.
 */
export async function composeEngagement(
  _prev: ComposeEngagementResult | null,
  formData: FormData,
): Promise<ComposeEngagementResult> {
  const admin = await requireAdmin();

  const title = String(formData.get("title") ?? "").trim();
  const scope = String(formData.get("engagementScope") ?? "").trim();
  const talentUserId = String(formData.get("talentUserId") ?? "").trim();
  const industryRaw = String(formData.get("industry") ?? "").trim();
  const basis = String(formData.get("engagementBasis") ?? "hourly").trim();
  const payoutRaw = String(formData.get("builderPayoutRate") ?? "").trim();
  const clientRateRaw = String(formData.get("engagementRate") ?? "").trim();
  const ceilingRaw = String(formData.get("engagementCeilingHours") ?? "").trim();
  const rateException = String(formData.get("rateExceptionReason") ?? "").trim();
  const rateOverride = formData.get("rateOverride") != null;

  if (title.length < 3) {
    return { ok: false, error: "Give the engagement a name the client would recognise." };
  }
  if (scope.length < 10) {
    return { ok: false, error: "Write a line or two of scope. It is what the agreement is generated from." };
  }
  if (basis !== "hourly" && basis !== "fixed") {
    return { ok: false, error: "Pick hourly or fixed." };
  }

  const talent = talentUserId ? await getUserById(talentUserId) : null;
  if (!talent) {
    return { ok: false, error: "Pick the Builder doing the work." };
  }
  if (!talent.email) {
    return {
      ok: false,
      error: `${publicName(talent)} has no email address on file, so there is nobody to send the terms to.`,
    };
  }

  // The standing rules apply here exactly as they do on a quote: $10
  // over a Builder's own number, never under a $50/hr payout. An
  // engagement started directly must not quietly pay worse than one
  // won through a bid.
  const payout = Number(payoutRaw.replace(/[$,\s]/g, ""));
  const typedClientRate = Number(clientRateRaw.replace(/[$,\s]/g, ""));
  let clientRate = typedClientRate;
  if (basis === "hourly") {
    if (!Number.isFinite(payout) || payout <= 0) {
      return { ok: false, error: "Enter what the Builder is asking per hour." };
    }
    const floor = suggestedClientHourlyRate(payout);
    if (!Number.isFinite(clientRate) || clientRate <= 0) clientRate = floor;
    // Below the standing rate is allowed and has to be, because the
    // first real engagement through this screen is a grandfathered
    // client on a rate negotiated before the rules existed. Jamar:
    // "We're just going with the previously negotiated arrangement.
    // They're grandfathered in hence the pricing." Same correction the
    // three-bid minimum needed: a standard, not a requirement.
    //
    // What it does ask for is a reason, in writing, once. That is the
    // difference between a priced exception and a margin quietly
    // eroding one deal at a time, and it is the only record of why this
    // client pays less when somebody looks at it in a year.
    if (clientRate < floor) {
      // The override has to be turned on deliberately, here as well as
      // in the form. A server action is a public POST endpoint whose id
      // is a content hash: the checkbox protects the screen and nothing
      // behind it, so a posted rate under the standard with no override
      // flag is refused rather than quietly honoured.
      if (!rateOverride) {
        clientRate = floor;
      } else if (rateException.length < 3) {
        return {
          ok: false,
          error: `$${clientRate}/hr is under the $${floor} standard for a Builder asking $${payout}. Charge it if that is the deal. Say why in one line (grandfathered rate, prior arrangement, strategic) and it goes on the record.`,
        };
      }
    }
  } else if (!Number.isFinite(typedClientRate) || typedClientRate <= 0) {
    return { ok: false, error: "Enter the fixed price." };
  } else if (Number.isFinite(payout) && payout > typedClientRate) {
    return {
      ok: false,
      error: `The Builder's share ($${payout}) is more than the client is paying ($${typedClientRate}).`,
    };
  }

  const ceiling = Number(ceilingRaw.replace(/[,\s]/g, ""));
  const hasCeiling = Number.isFinite(ceiling) && ceiling > 0;

  const { links, error: linkError } = readEngagementLinks(formData);
  if (linkError) return { ok: false, error: linkError };
  const { files, error: fileError } = await readEngagementFiles(formData);
  if (fileError) return { ok: false, error: fileError };

  const client = await resolveClient({
    clientId: String(formData.get("clientId") ?? "").trim(),
    hubspotCompanyId: parseHubspotCompanyId(
      String(formData.get("hubspotCompanyId") ?? ""),
    ),
    displayName: String(formData.get("clientDisplayName") ?? "").trim(),
    contactName: String(formData.get("clientContactName") ?? "").trim(),
    contactEmail: String(formData.get("clientContactEmail") ?? "").trim(),
    adminId: admin.id,
  });
  if (!client) {
    return { ok: false, error: "Pick an existing client or give the company a name." };
  }

  // status "open" rather than "in_progress": nobody has agreed to do
  // this yet. Safe against the two surfaces that list open projects —
  // one requires isRfp, the other kind "internal" — so a pending
  // engagement does not surface as work available to apply for.
  const now = new Date().toISOString();
  const projectId = `prj_${randomUUID()}`;
  // What the Builder is paid, persisted rather than re-derived, because
  // the review screen shows the Builder their own number and must never
  // show them the client rate. Hourly comes off the 85/15 split; fixed
  // takes the admin's figure when they gave one and the same split when
  // they did not.
  const builderPayout =
    basis === "hourly"
      ? Math.round(clientRate * 0.85)
      : Number.isFinite(payout) && payout > 0
        ? payout
        : Math.round(typedClientRate * 0.85);

  // ── Guaranteed vs earned ───────────────────────────────────
  //
  // This used to write the WHOLE payout into talentBaseAmount and
  // leave talentBonusAmount null, which told every downstream surface
  // that all of it was already theirs. The Builder's own asking rate —
  // collected right above as `payout`, the field labelled "what the
  // Builder is asking per hour" — was used to work out the client
  // price and then thrown away.
  //
  // So Bayu asks $30, we bill $59, and the record said $50 guaranteed.
  // Nothing was contingent, the reconciliation read a null margin and
  // concluded the full margin was earned, and the dashboard told him
  // "$50/hr to you".
  //
  // The split is what we actually agreed: their ask is guaranteed on
  // acceptable delivery, and the lift we negotiated above it is earned
  // on the work. Neither number is new money and neither is a cut —
  // see the header on bonus-reconciliation.
  //
  // Hourly only. A fixed price is quoted against a scope, so there is
  // no ask to lift from and no derived margin; quote-pricing says the
  // same about the floor and the hedge.
  const split =
    basis === "hourly"
      ? deriveSplit({
          askCents: Math.round(payout * 100),
          basis: "hourly",
        })
      : null;
  // Guard: deriveSplit re-derives the payout from the ask through
  // quote-pricing, and the client rate here may be an admin override
  // that went under the standard. The agreed payout wins; the split
  // only decides how it divides.
  const baseAmount =
    split && split.payoutCents > 0
      ? Math.min(builderPayout, Math.round(split.baseCents / 100))
      : builderPayout;
  const bonusAmount = Math.max(0, builderPayout - baseAmount);

  const offered: EngagementTermsSnapshot = {
    title,
    scope,
    basis: basis as "hourly" | "fixed",
    ceilingHours: hasCeiling ? ceiling : null,
    baseAmount,
    bonusAmount: bonusAmount > 0 ? bonusAmount : null,
    // What the client pays is a term the Builder sees (2026-12-15).
    clientRate: basis === "hourly" ? clientRate : typedClientRate,
  };

  // The project and version 1 of the terms, together: the Builder's
  // decision lands on that row (contract flow PR 4).
  await db.transaction(async (tx) => {
    await tx.insert(projects).values({
      id: projectId,
      title,
      description: scope,
      industry: (industryRaw || "professional-services") as Industry,
      skillsRequired: [],
      budget: basis === "fixed" ? String(typedClientRate) : "0",
      status: "open",
      clientId: client.displayName,
      clientRefId: client.id,
      assignedMemberIds: [talent.id],
      // ── The composer, and only the composer ────────────────────
      //
      // Deliberate, not a gap. Jamar: "A multi admin deal should only
      // start with the composer until another admin is added."
      //
      // I flagged this as a possible bug because a multi-admin deal
      // starts with one name on it. That is the right starting state:
      // this list splits the 12% executive pool evenly at settlement,
      // so seeding it with anyone who has not yet agreed to be on the
      // deal would be assigning them money by default. Somebody is
      // added when somebody adds them, on the contract page.
      //
      // It also means the composer hears back about the accept or
      // decline, which would otherwise land in nobody's notifications.
      adminUserIds: [admin.id],
      kind: "contract",
      isRfp: false,
      hubspotDealId: null,
      engagementBasis: basis,
      engagementRate: basis === "hourly" ? String(clientRate) : String(typedClientRate),
      engagementCeilingHours: hasCeiling ? String(ceiling) : null,
      engagementScope: scope,
      talentBaseAmount: String(baseAmount),
      talentBonusAmount: bonusAmount > 0 ? String(bonusAmount) : null,
      engagementState: "awaiting_talent",
      engagementSentAt: now,
      engagementLinks: links,
      engagementAttachments: files,
      createdAt: now,
      updatedAt: now,
    } as typeof projects.$inferInsert);
    await tx.insert(engagementTerms).values({
      id: `et_${projectId}_1`,
      projectId,
      version: 1,
      // Addressed to this Builder by name, not to whoever is on the
      // roster when the decision comes (drizzle/0068).
      talentUserId: talent.id,
      ...termsRowValues(offered),
      clientRate: basis === "hourly" ? String(clientRate) : String(typedClientRate),
      status: "pending",
      proposedAt: now,
      proposedByUserId: admin.id,
    });
  });

  const terms = describeTerms({ basis, clientRate, payout: builderPayout, ceiling: hasCeiling ? ceiling : null });

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    before: {},
    after: {
      composedDirectly: true,
      engagementState: "awaiting_talent",
      clientRefId: client.id,
      talentUserId: talent.id,
      basis,
      clientRate,
      builderPayout,
      // Null on a normal deal. Present means somebody signed off on a
      // rate under the standard and said why.
      rateOverride,
      rateException: rateException ? rateException.slice(0, 500) : null,
      ceilingHours: hasCeiling ? ceiling : null,
      referenceLinks: links.length,
      referenceFiles: files.length,
    },
  });

  // Its own kind. This had been borrowing project_application_decision,
  // which renders as "Project decision" and reads like the outcome of
  // something they applied for. Jamar: "It should be obvious she got a
  // contract."
  await notify({
    userId: talent.id,
    kind: "engagement_terms_review",
    title: `${client.displayName} wants you on ${title}`,
    body: `${terms} Read the terms and accept or decline. Nothing starts until you do.`,
    href: `/contracts/${projectId}/terms`,
  });

  // Best-effort. The in-app notification is already written, so a mail
  // outage delays the nudge rather than losing the engagement, and the
  // admin is told which of the two happened.
  let emailed = false;
  try {
    const reviewUrl = `${appBaseUrl()}/contracts/${projectId}/terms`;
    // Through the house shell, like every other transactional
    // message. This was the one a Builder reads before agreeing to
    // terms, and it was going out as unstyled plain text.
    const composed = brandedEmail({
      greeting: `${talent.firstName ?? publicName(talent)},`,
      heading: `Review and accept: ${title}`,
      paragraphs: reviewEmailBody({
        talentName: talent.firstName ?? publicName(talent),
        clientDisplayName: client.displayName,
        title,
        scope,
        terms,
        links,
        files,
        reviewUrl,
      })
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0 && !p.includes(reviewUrl)),
      action: { label: "Review the terms", url: reviewUrl },
    });
    await sendTransactionalEmail({
      to: talent.email,
      subject: `${client.displayName} — review and accept: ${title}`,
      text: composed.text,
      html: composed.html,
    });
    emailed = true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[engagement] review email failed", err);
  }

  revalidatePath("/admin/projects");
  revalidatePath(`/projects/${projectId}`);
  return { ok: true, projectId, talentName: talent.firstName ?? publicName(talent), emailed };
}

/**
 * The Builder's one click.
 *
 * Gated on being the assigned Builder, not on holding a link. This is a
 * server action, which is a public POST endpoint whose id is a content
 * hash: the gate on the review page protects the page and nothing else.
 *
 * ─────────────────────────────────────────────────────────────
 * WHAT THE CLICK RECORDS (contract flow PR 4, 2026-12-11)
 *
 * The acceptance is the Builder's record of confirmation; they sign
 * nothing else (decision 2). So it is posted with the version of the
 * terms they read and lands on that engagement_terms row only, inside
 * a transaction holding the project row. If the admin changed the
 * terms while the page was open, the click is refused and they are
 * shown the current ones, instead of "accepted" landing on terms they
 * never saw.
 *
 * Accepting no longer starts the work. The engagement moves to
 * "awarded", the same "Awarded, awaiting SOW" an RFP reaches when the
 * client picks a crew: work waits on the client's SOW (decision 4), and
 * the HubSpot deal opens at contractsent and closes when the SOW is
 * executed.
 *
 * An amendment to a running engagement is decided the same way.
 * Accepting puts the new terms in force; declining leaves the
 * engagement running on the terms already agreed.
 * ─────────────────────────────────────────────────────────────
 */
export async function decideEngagementTerms(
  _prev: EngagementDecisionResult | null,
  formData: FormData,
): Promise<EngagementDecisionResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, error: "Sign in to respond to these terms." };

  const projectId = String(formData.get("projectId") ?? "").trim();
  const decision = String(formData.get("decision") ?? "").trim();
  const reason = String(formData.get("declineReason") ?? "").trim();
  const postedVersion = Number(String(formData.get("termsVersion") ?? "").trim() || NaN);

  if (decision !== "accept" && decision !== "decline") {
    return { ok: false, error: "Accept or decline." };
  }
  if (decision === "decline" && reason.length < 3) {
    return { ok: false, error: "Say what is wrong with it, even briefly. That is what gets fixed." };
  }

  const now = new Date().toISOString();
  type Decided = {
    ok: true;
    amendment: boolean;
    project: typeof projects.$inferSelect;
    version: number;
    terms: EngagementTermsSnapshot;
  };
  const outcome: Decided | { ok: false; error: string } = await db.transaction(async (tx) => {
    const [project] = await tx
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    if (!project) return { ok: false as const, error: "That engagement no longer exists." };

    const assigned = (project.assignedMemberIds ?? []) as string[];
    if (!assigned.includes(user.id)) {
      return { ok: false as const, error: "These terms are not addressed to you." };
    }

    const [pending] = await tx
      .select()
      .from(engagementTerms)
      .where(
        and(eq(engagementTerms.projectId, projectId), eq(engagementTerms.status, "pending")),
      )
      .limit(1);
    // Being on the roster is not enough: the terms are addressed to one
    // Builder (drizzle/0068). The same check decides whether the review
    // page shows the buttons at all.
    const refusal = pending ? termsDecisionRefusal(user.id, pending, assigned) : null;
    if (refusal) return { ok: false as const, error: refusal };
    const amendment = project.engagementState === "accepted";
    if (
      !pending ||
      (project.engagementState !== "awaiting_talent" && !amendment)
    ) {
      return {
        ok: false as const,
        error: amendment
          ? "You already accepted this one, and there is nothing new to decide."
          : "This engagement is no longer open for a decision. Talk to your admin.",
      };
    }
    if (pending.version !== postedVersion) {
      return {
        ok: false as const,
        error:
          "These terms changed while you had this page open. Reload it and read the current ones before you decide.",
      };
    }

    // Lands on the version they read, and only while it is still open.
    const [decided] = await tx
      .update(engagementTerms)
      .set({
        status: decision === "accept" ? "accepted" : "declined",
        // termsDecisionRefusal let only the Builder the row names get
        // here, so it already says who it was for.
        talentUserId: pending.talentUserId,
        decidedAt: now,
        decidedByUserId: user.id,
        declineReason: decision === "decline" ? reason.slice(0, 2000) : null,
      })
      .where(and(eq(engagementTerms.id, pending.id), eq(engagementTerms.status, "pending")))
      .returning({ id: engagementTerms.id });
    if (!decided) {
      return { ok: false as const, error: "These terms were already decided. Reload the page." };
    }

    const terms = termsOfRow(pending, project.engagementRate);
    if (decision === "accept" && amendment) {
      await tx
        .update(engagementTerms)
        .set({ status: "superseded" })
        .where(
          and(
            eq(engagementTerms.projectId, projectId),
            eq(engagementTerms.status, "accepted"),
            ne(engagementTerms.id, pending.id),
          ),
        );
      const { title: _name, ...inForce } = termsProjectValues(terms);
      void _name; // the name is not a term; an admin's rename stands
      // The client rate arrives with the basis it prices (PR 354
      // review), never before it.
      await tx
        .update(projects)
        .set({
          ...inForce,
          ...(pending.clientRate !== null ? { engagementRate: pending.clientRate } : {}),
          engagementDecidedAt: now,
          updatedAt: now,
        })
        .where(eq(projects.id, projectId));
    } else if (decision === "accept") {
      await tx
        .update(projects)
        .set({
          engagementState: "accepted",
          engagementDecidedAt: now,
          status: "awarded",
          hubspotStage: "proposal_sent",
          updatedAt: now,
        })
        .where(
          and(eq(projects.id, projectId), eq(projects.engagementState, "awaiting_talent")),
        );
    } else if (!amendment) {
      await tx
        .update(projects)
        .set({
          engagementState: "declined",
          engagementDecidedAt: now,
          engagementDeclineReason: reason.slice(0, 2000),
          status: "cancelled",
          updatedAt: now,
        })
        .where(
          and(eq(projects.id, projectId), eq(projects.engagementState, "awaiting_talent")),
        );
    }
    // A declined amendment changes nothing on the project: it keeps
    // running on the terms already agreed.
    return { ok: true as const, amendment, project, version: pending.version, terms };
  });

  if (!outcome.ok) return outcome;
  const { project, amendment, version } = outcome;

  await logAuditEvent({
    actorUserId: user.id,
    actorRoleSnapshot: snapshotActorRole(user),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    before: {
      engagementState: project.engagementState,
      status: project.status,
      termsVersion: version,
    },
    after: {
      termsVersion: version,
      decision,
      amendment,
      ...(amendment
        ? {}
        : decision === "accept"
          ? { engagementState: "accepted", status: "awarded" }
          : { engagementState: "declined", status: "cancelled" }),
      ...(decision === "decline" ? { reason: reason.slice(0, 2000) } : {}),
    },
  });

  const admins = project.adminUserIds as string[];
  if (decision === "decline") {
    await notifyComposingAdmins(admins, {
      kind: "engagement_terms_declined",
      title: amendment ? `Amendment declined: ${project.title}` : `Declined: ${project.title}`,
      body: amendment
        ? `${publicName(user)}: ${reason.slice(0, 160)}. The engagement continues on the terms already agreed.`
        : `${publicName(user)}: ${reason.slice(0, 160)}`,
      href: amendment ? engagementHref(project) : `/admin/projects`,
    });
    revalidateEngagement(projectId);
    return { ok: true, state: "declined" };
  }

  if (amendment) {
    await notifyComposingAdmins(admins, {
      kind: "engagement_terms_accepted",
      title: `Amendment accepted: ${project.title}`,
      body: `${publicName(user)} accepted the amended terms. They are in force now.`,
      href: engagementHref(project),
    });
    revalidateEngagement(projectId);
    return { ok: true, state: "accepted" };
  }

  // First acceptance. Now the deal exists, because now there is
  // something agreed for it to represent. It opens at contractsent:
  // the client's SOW is still to come, and recordExecutedSow moves
  // it to closedwon when that is executed.
  //
  // Associated to the company, carrying the amount. The first version
  // called createHubspotLead, which builds a contact first and is
  // refused by HubSpot when the client row has no contact email, which
  // is every client that came through the legacy backfill. No deal
  // appeared and nothing said so.
  let dealError: string | null = null;
  if (!project.hubspotDealId) {
    try {
      const [clientRow] = project.clientRefId
        ? await db
            .select({
              displayName: clients.displayName,
              hubspotCompanyId: clients.hubspotCompanyId,
            })
            .from(clients)
            .where(eq(clients.id, project.clientRefId))
            .limit(1)
        : [];
      const companyName = clientRow?.displayName ?? project.clientId;
      const rate = Number(project.engagementRate ?? 0);
      const ceiling = Number(project.engagementCeilingHours ?? 0);
      // Hourly with a cap has a knowable maximum value; hourly without
      // one does not, and a guessed amount on a deal is worse than a
      // blank one because it goes straight into revenue reporting.
      const amount =
        project.engagementBasis === "fixed"
          ? rate
          : ceiling > 0
            ? rate * ceiling
            : null;

      const deal = await createHubspotEngagementDeal({
        dealName: `${companyName}: ${project.title}`,
        amount,
        description: project.engagementScope ?? project.description,
        hubspotCompanyId: clientRow?.hubspotCompanyId ?? null,
        stage: "contractsent",
      });
      await db
        .update(projects)
        .set({ hubspotDealId: deal.dealId, updatedAt: new Date().toISOString() })
        .where(and(eq(projects.id, projectId), isNull(projects.hubspotDealId)));
    } catch (err) {
      // A CRM outage must not stop agreed work from moving, so this
      // stays best-effort. It does not stay silent: the last version
      // logged to console and the only way anyone found out was Jamar
      // opening HubSpot and not seeing a deal.
      dealError = err instanceof Error ? err.message : String(err);
      // eslint-disable-next-line no-console
      console.error("[engagement] HubSpot deal creation failed", err);
    }
  }

  await notifyComposingAdmins(admins, {
    kind: "engagement_terms_accepted",
    title: `Accepted: ${project.title}`,
    body: dealError
      ? `${publicName(user)} accepted the terms. The HubSpot deal was NOT created: ${dealError.slice(0, 180)}. Link it by hand. Next is the client's SOW: send it from Documenso and attach it on the contract.`
      : `${publicName(user)} accepted the terms. Next is the client's SOW: send it from Documenso and attach it on the contract.`,
    href: `/admin/contracts/${projectId}`,
  });

  revalidateEngagement(projectId);
  return { ok: true, state: "accepted" };
}

function revalidateEngagement(projectId: string) {
  revalidatePath("/admin/projects");
  revalidatePath("/admin/contracts");
  revalidatePath(`/admin/contracts/${projectId}`);
  revalidatePath(`/projects/${projectId}`);
  revalidatePath(`/contracts/${projectId}/terms`);
}

/**
 * Create the HubSpot deal for an engagement that does not have one.
 *
 * Deal creation is best-effort at acceptance, which means an engagement
 * can be running with no deal behind it. Without this the only remedy
 * is building the deal by hand in HubSpot and then having no link back,
 * which is how the app and the CRM drift apart.
 *
 * Admin-only and idempotent on the stored id: it refuses when a deal is
 * already linked rather than making a second one.
 */
export async function createMissingEngagementDeal(
  _prev: { ok: boolean; message: string } | null,
  formData: FormData,
): Promise<{ ok: boolean; message: string }> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return { ok: false, message: "No such engagement." };
  if (project.hubspotDealId) {
    return { ok: false, message: "A deal is already linked to this one." };
  }
  if (project.engagementState !== "accepted") {
    return {
      ok: false,
      message: "The Builder has not accepted yet. No deal until they do.",
    };
  }

  const [clientRow] = project.clientRefId
    ? await db
        .select({
          displayName: clients.displayName,
          hubspotCompanyId: clients.hubspotCompanyId,
        })
        .from(clients)
        .where(eq(clients.id, project.clientRefId))
        .limit(1)
    : [];

  const rate = Number(project.engagementRate ?? 0);
  const ceiling = Number(project.engagementCeilingHours ?? 0);
  const amount =
    project.engagementBasis === "fixed" ? rate : ceiling > 0 ? rate * ceiling : null;

  let dealId: string;
  try {
    const deal = await createHubspotEngagementDeal({
      dealName: `${clientRow?.displayName ?? project.clientId}: ${project.title}`,
      amount,
      description: project.engagementScope ?? project.description,
      hubspotCompanyId: clientRow?.hubspotCompanyId ?? null,
      // Won once the SOW is executed (recordExecutedSow), not before.
      stage: project.hubspotStage === "closed_won" ? "closedwon" : "contractsent",
    });
    dealId = deal.dealId;
  } catch (err) {
    return {
      ok: false,
      message: `HubSpot refused it: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // Opened at closed won only when the SOW is already executed, and
  // then HubSpot has the win from the start (PR 354 review).
  const createdWon = project.hubspotStage === "closed_won";
  await db
    .update(projects)
    .set({
      hubspotDealId: dealId,
      ...(createdWon ? { hubspotWonSyncedAt: new Date().toISOString(), hubspotSyncError: null } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(projects.id, projectId));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    before: { hubspotDealId: null },
    after: { hubspotDealId: dealId, linkedManually: true },
  });

  revalidatePath("/admin/contracts");
  revalidatePath(`/projects/${projectId}`);
  return { ok: true, message: `Deal ${dealId} created and linked.` };
}


/**
 * Attach a deal that already exists in HubSpot.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-19)
 *
 * Jamar, looking at the repair surface: "I made a deal for this one in
 * Hubspot, but it's asking me to create one instead."
 *
 * Deal creation at acceptance is best-effort by design — a CRM outage
 * must not stop agreed work from starting — and the first engagement
 * found the cost of that: no deal, so he made one by hand. The repair
 * surface then offered exactly one action, "Create the deal", which
 * would have produced a second one for the same work and split the
 * revenue across two records in the CRM.
 *
 * WHY THE ID IS VERIFIED AND NOT JUST STORED
 *
 * A pasted id is a typed string, and a wrong one fails silently: the
 * engagement reads as linked, the link 404s, and nobody notices until
 * someone goes looking for the revenue. One read confirms the deal is
 * real and lets the admin see its name before it is written down.
 *
 * WHY THE SAME DEAL CANNOT BE ATTACHED TWICE
 *
 * Two engagements pointing at one deal quietly merges two pieces of
 * work in the CRM, and the error shows up as a number that is too big
 * rather than as a failure. Checked here because nothing downstream
 * would catch it.
 * ─────────────────────────────────────────────────────────────
 */
export async function linkExistingEngagementDeal(
  _prev: { ok: boolean; message: string } | null,
  formData: FormData,
): Promise<{ ok: boolean; message: string }> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const pasted = String(formData.get("hubspotDeal") ?? "").trim();

  if (!pasted) {
    return { ok: false, message: "Paste the HubSpot deal link or its id." };
  }
  const dealId = parseHubspotDealId(pasted);
  if (!dealId) {
    return {
      ok: false,
      message:
        "No deal id in that. Paste the whole HubSpot URL, or just the number from the end of it.",
    };
  }

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return { ok: false, message: "No such engagement." };
  if (project.hubspotDealId) {
    return {
      ok: false,
      message: `Already linked to deal ${project.hubspotDealId}.`,
    };
  }

  // Not on another engagement. See the WHY above: this is the failure
  // that reads as a plausible number rather than as an error.
  const [taken] = await db
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(eq(projects.hubspotDealId, dealId))
    .limit(1);
  if (taken) {
    return {
      ok: false,
      message: `Deal ${dealId} is already on "${taken.title}". One deal per engagement.`,
    };
  }

  const deal = await getHubspotDeal(dealId);
  if (!deal) {
    return {
      ok: false,
      message: `HubSpot has no deal with id ${dealId}, or the token cannot read it.`,
    };
  }

  await db
    .update(projects)
    .set({ hubspotDealId: dealId, updatedAt: new Date().toISOString() })
    .where(eq(projects.id, projectId));
  // A deal linked after the SOW was executed is moved to closed won
  // like any other (PR 354 review).
  await pushDealWon(projectId);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    before: { hubspotDealId: null },
    after: { hubspotDealId: dealId, dealName: deal.name, linkedExisting: true },
    reason: "Existing HubSpot deal attached by an admin.",
  });

  revalidatePath("/admin/contracts");
  revalidatePath(`/projects/${projectId}`);
  return { ok: true, message: `Linked to "${deal.name}".` };
}

async function notifyComposingAdmins(
  adminUserIds: string[],
  input: {
    kind: "engagement_terms_accepted" | "engagement_terms_declined";
    title: string;
    body: string;
    href: string;
  },
) {
  for (const id of adminUserIds ?? []) {
    await notify({
      userId: id,
      kind: input.kind,
      title: input.title,
      body: input.body,
      href: input.href,
    });
  }
}

/**
 * Client suggestions for the picker.
 *
 * Local rows first, because a client already recorded here is the one
 * an admin means nine times out of ten and needs no network call.
 */
export async function suggestClients(
  query: string,
): Promise<{ id: string; displayName: string; hubspotCompanyId: string | null }[]> {
  await requireAdmin();
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const rows = await db
    .select({
      id: clients.id,
      displayName: clients.displayName,
      hubspotCompanyId: clients.hubspotCompanyId,
    })
    .from(clients)
    .where(and(eq(clients.status, "active"))!);
  return rows
    .filter((r) => r.displayName.toLowerCase().includes(q))
    .slice(0, 10);
}

export type UpdateEngagementResult =
  | { ok: true; reAccepted: boolean; message: string }
  | { ok: false; error: string };

/**
 * Why an edit that would send the Builder new terms is refused when the
 * terms do not say which Builder they are for (a row from before
 * drizzle/0068) and the roster cannot say either.
 */
const UNADDRESSED_TERMS_EDIT =
  "Not saved. These terms do not name the Builder they are for, so the change would reach nobody. Say who they were offered to (Who these terms are for, above the form) and save again, or compose new terms for the Builder you mean.";

export type AttributeEngagementTermsResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

/**
 * Say which Builder terms that name nobody were offered to.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-15)
 *
 * A row from before drizzle/0068 that the record could not attribute
 * (drizzle/0070) is locked: nobody may decide it and updateEngagement
 * will not write a version after it. The way out used to be the
 * roster: leave one Builder on the engagement and they became the
 * addressee. Bayu's review of PR 365 showed that a roster can change
 * underneath that rule, so a replacement inherited an offer made to
 * the person they replaced.
 *
 * So the way out is an admin saying so, on the record. Only a row that
 * still names nobody, only while it is pending, only to somebody on the
 * engagement now (anybody else could not decide it anyway), and with a
 * reason, which goes on the audit log with who was chosen. The guarded
 * update means a second click, or a row the migration already filled,
 * changes nothing.
 *
 * RE-ADDRESSING A ROW THAT ALREADY NAMES SOMEONE (2026-12-18)
 *
 * This used to act only on rows that name nobody. That left one kind
 * of row nobody could correct: a pending row that keeps a name nothing
 * on record vouches for (0068 named it from a roster of one, 0070
 * could not confirm it and left it). Jamar, after #369: "Relax that
 * guard so an admin can re-address a pending row that already names
 * someone, with a reason, same audit entry."
 *
 * So a named row can be re-addressed under every rule above: pending,
 * this engagement, somebody on it now, a reason. The audit entry is
 * the same contract.terms_attributed, and its before carries the name
 * it replaced. The new addressee is told; the old one is not.
 *
 * The form carries the addressee it showed (currentTalentUserId) and
 * the update is guarded on the row still naming exactly that. A second
 * click, or a form opened before someone else changed the row, finds a
 * different addressee and changes nothing, so re-addressing cannot
 * undo a correction it never saw. Naming the person already named is
 * refused rather than logged as a change.
 * ─────────────────────────────────────────────────────────────
 */
export async function attributeEngagementTerms(
  _prev: AttributeEngagementTermsResult | null,
  formData: FormData,
): Promise<AttributeEngagementTermsResult> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();
  const termsId = String(formData.get("termsId") ?? "").trim();
  const talentUserId = String(formData.get("talentUserId") ?? "").trim();
  // Who the form showed the terms addressed to: blank for a row that
  // named nobody. The update only applies if that is still true.
  const shownTalentUserId = String(formData.get("currentTalentUserId") ?? "").trim() || null;
  const reason = String(formData.get("reason") ?? "").trim();

  if (!talentUserId) return { ok: false, error: "Pick the Builder these terms were offered to." };
  if (reason.length < 10) {
    return {
      ok: false,
      error: "Say how you know, in a line: who you checked with, or where it is written down. It goes on the record.",
    };
  }

  const outcome = await db.transaction(async (tx) => {
    const [project] = await tx
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    if (!project) return { error: "That engagement no longer exists." };
    const assigned = (project.assignedMemberIds ?? []) as string[];
    if (!assigned.includes(talentUserId)) {
      return {
        error:
          "That person is not on this engagement, so they could not decide these terms anyway. If the offer was theirs and they have left, compose new terms for whoever is doing the work.",
      };
    }
    if (talentUserId === shownTalentUserId) {
      return { error: "These terms are already addressed to that Builder. Nothing changed." };
    }
    const [row] = await tx
      .update(engagementTerms)
      .set({ talentUserId })
      .where(
        and(
          eq(engagementTerms.id, termsId),
          eq(engagementTerms.projectId, projectId),
          eq(engagementTerms.status, "pending"),
          shownTalentUserId === null
            ? isNull(engagementTerms.talentUserId)
            : eq(engagementTerms.talentUserId, shownTalentUserId),
        ),
      )
      .returning({ version: engagementTerms.version });
    if (!row) {
      return {
        error:
          "These terms changed since this page was opened: they name someone else now, or they are no longer waiting. Nothing was saved. Reload to see where they stand.",
      };
    }
    return { version: row.version, title: project.title };
  });
  if ("error" in outcome) return { ok: false, error: outcome.error ?? "Not saved." };

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "contract.terms_attributed",
    resourceKind: "project",
    resourceId: projectId,
    before: { termsId, termsVersion: outcome.version, talentUserId: shownTalentUserId },
    after: { termsId, termsVersion: outcome.version, talentUserId, attributedBy: "admin" },
    reason: reason.slice(0, 500),
  });

  const talent = await getUserById(talentUserId);
  const previous = shownTalentUserId ? await getUserById(shownTalentUserId) : null;
  await notify({
    userId: talentUserId,
    kind: "engagement_terms_review",
    title: `Terms waiting on you: ${outcome.title}`,
    body: "An admin confirmed these terms are yours to accept or decline. Have a look.",
    href: `/contracts/${projectId}/terms`,
  });

  revalidateEngagement(projectId);
  revalidatePath(`/admin/engagements/${projectId}/edit`);
  return {
    ok: true,
    message: shownTalentUserId
      ? `Recorded. These terms are now addressed to ${talent ? publicName(talent) : "that Builder"} instead of ${previous ? publicName(previous) : "the Builder they named"}, and ${talent ? publicName(talent) : "they"} has been told.`
      : `Recorded. These terms are now addressed to ${talent ? publicName(talent) : "that Builder"}, and they have been told.`,
  };
}

/**
 * Change an engagement after it has been sent.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-14)
 *
 * Once composed, the only way to change a term was for the Builder to
 * decline it. That is wrong for the most common case in this motion,
 * and the first live engagement proved it: the ceiling is deliberately
 * left blank until the Builder says how long the work takes, so filling
 * that number in is the normal next step, not an exception. Having the
 * only route be "decline and resend" means the record either stays
 * wrong or the Builder has to reject terms they already agreed to.
 *
 * WHY TERMS AND MATERIAL ARE TREATED DIFFERENTLY
 *
 * Reference links and attachments are supporting material. The second
 * document on the live engagement arrived after it was sent, and adding
 * it changes nothing about what was agreed. Those edit freely, and so
 * does the engagement's name.
 *
 * Pay, basis, the hours cap, the scope and the client rate are the
 * agreement.
 *
 * AMENDMENTS, NOT OVERWRITES (contract flow PR 4, 2026-12-11)
 *
 * This used to write the new terms over the old ones and put an
 * accepted engagement back to "awaiting the Builder" and "open", so a
 * running engagement read as not started while the Builder considered
 * a change, and declining the change cancelled the whole engagement.
 * It also recomputed the Builder's pay as 85% of the client rate on
 * every save, discarding a payout set at compose, and left pay out of
 * what counted as a change, so the Builder was never asked about it.
 *
 * Now:
 *   - Before the first acceptance nothing is agreed, so a change
 *     replaces the offer: the old version is superseded and the Builder
 *     is asked about the new one.
 *   - After it, a change is an amendment: a new version waiting on the
 *     Builder. The terms in force do not move until they accept it,
 *     and declining it leaves the engagement running.
 *   - The Builder's pay is what the form says, defaulting to what it
 *     already is. Their guaranteed part does not move up on an edit.
 *   - The client rate is held to the composer's rules, checked only
 *     when the rate or the pay moved.
 *   - The client rate is a term (2026-12-15,
 *     docs/handoff-engagement-transparency.md). The Builder sees it,
 *     so changing it is a new version they accept, like any other
 *     term. It used to be written into a pending offer in place
 *     (repriceWaiting), on the grounds that they never saw it, which
 *     would now change a number between them reading an offer and
 *     accepting it.
 *   - That includes a rate INCREASE. A client paying more only helps
 *     the margin, and it still waits on the Builder accepting the
 *     amendment before it takes effect. Deliberate, not a bug; there
 *     is no fast path for increases (builderTermChanges says why).
 * ─────────────────────────────────────────────────────────────
 */
export async function updateEngagement(
  _prev: UpdateEngagementResult | null,
  formData: FormData,
): Promise<UpdateEngagementResult> {
  const admin = await requireAdmin();
  const projectId = String(formData.get("projectId") ?? "").trim();

  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return { ok: false, error: "That engagement no longer exists." };
  if (!project.engagementState) {
    return { ok: false, error: "That project did not come through the direct motion." };
  }
  if (project.engagementState === "declined") {
    return {
      ok: false,
      error: "This one was sent back. Compose a new engagement rather than editing a declined record.",
    };
  }

  const title = String(formData.get("title") ?? "").trim();
  const scope = String(formData.get("engagementScope") ?? "").trim();
  const basis = String(formData.get("engagementBasis") ?? "hourly").trim();
  const clientRateRaw = String(formData.get("engagementRate") ?? "").trim();
  const ceilingRaw = String(formData.get("engagementCeilingHours") ?? "").trim();
  const payoutRaw = String(formData.get("builderPayout") ?? "").trim();
  const rateOverride = formData.get("rateOverride") != null;
  const rateException = String(formData.get("rateExceptionReason") ?? "").trim();

  if (title.length < 3) {
    return { ok: false, error: "Give the engagement a name the client would recognise." };
  }
  if (scope.length < 10) {
    return { ok: false, error: "Write a line or two of scope." };
  }
  if (basis !== "hourly" && basis !== "fixed") {
    return { ok: false, error: "Pick hourly or fixed." };
  }

  const clientRate = Number(clientRateRaw.replace(/[$,\s]/g, ""));
  if (!Number.isFinite(clientRate) || clientRate <= 0) {
    return { ok: false, error: "Enter what the client pays." };
  }
  const ceilingNum = Number(ceilingRaw.replace(/[,\s]/g, ""));
  const ceiling = basis === "hourly" && Number.isFinite(ceilingNum) && ceilingNum > 0 ? ceilingNum : null;

  const { links, error: linkError } = readEngagementLinks(formData);
  if (linkError) return { ok: false, error: linkError };
  const { files, error: fileError } = await readEngagementFiles(formData);
  if (fileError) return { ok: false, error: fileError };
  // Files are replaced wholesale only when the form actually carried
  // some. An edit that touches the ceiling must not silently drop the
  // attachments that were already there.
  const keepExistingFiles = files.length === 0;

  // What the form was showing: the pending amendment when there is one,
  // otherwise the terms on the project.
  const [pendingNow] = await db
    .select()
    .from(engagementTerms)
    .where(and(eq(engagementTerms.projectId, projectId), eq(engagementTerms.status, "pending")))
    .limit(1);
  const shown = pendingNow ? termsOfRow(pendingNow, project.engagementRate) : termsOfProject(project);
  const shownPayout = shown.baseAmount + (shown.bonusAmount ?? 0);
  // The client rate that goes with those terms. It travels on the terms
  // row because it prices the basis there (PR 354 review).
  const shownRate = Number(pendingNow?.clientRate ?? project.engagementRate ?? 0);

  const payout = payoutRaw === "" ? shownPayout : Number(payoutRaw.replace(/[$,\s]/g, ""));
  // Their guaranteed part is their own ask, agreed at compose. An edit
  // does not raise it; it only comes down if the whole pay does.
  // Switching hourly and fixed changes what the numbers mean, so there
  // the whole pay is guaranteed.
  const base =
    basis !== shown.basis || !(shown.baseAmount > 0)
      ? payout
      : Math.min(shown.baseAmount, payout);
  const bonus = Math.max(0, Math.round((payout - base) * 100) / 100);

  const rateOrPayMoved =
    clientRate !== shownRate ||
    payout !== shownPayout ||
    basis !== shown.basis;
  if (rateOrPayMoved) {
    const problem = editedRateProblem({
      basis,
      clientRate,
      payout,
      guaranteed: base,
      rateOverride,
      rateException,
    });
    if (problem) return { ok: false, error: problem };
  }

  const next: EngagementTermsSnapshot = {
    title,
    scope,
    basis,
    ceilingHours: ceiling,
    baseAmount: base,
    bonusAmount: bonus > 0 ? bonus : null,
    clientRate,
  };

  const now = new Date().toISOString();
  type Saved = {
    outcome: "saved" | "reoffered" | "amendment" | "withdrawn";
    changes: string[];
    version: number | null;
    wasAccepted: boolean;
    /** Who the terms are addressed to, and so who hears about the change. */
    talentUserId: string | null;
  };
  const saved: Saved | { error: string } = await db.transaction(async (tx) => {
    // The Builder may be deciding right now. Holding the project row
    // puts this save and their click in order.
    const [locked] = await tx
      .select()
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    if (!locked || locked.engagementState === "declined" || !locked.engagementState) {
      return { error: "This engagement was decided while you were editing. Reload it." };
    }
    const [pending] = await tx
      .select()
      .from(engagementTerms)
      .where(
        and(eq(engagementTerms.projectId, projectId), eq(engagementTerms.status, "pending")),
      )
      .limit(1);
    if ((pending?.id ?? null) !== (pendingNow?.id ?? null)) {
      return {
        error:
          "The Builder answered, or someone else changed these terms, while you were editing. Reload to see where it stands.",
      };
    }

    const accepted = locked.engagementState === "accepted";
    const inForce = termsOfProject(locked);
    const vsShown = builderTermChanges(pending ? termsOfRow(pending, locked.engagementRate) : inForce, next);
    const vsInForce = builderTermChanges(inForce, next);

    const [{ last }] = await tx
      .select({ last: max(engagementTerms.version) })
      .from(engagementTerms)
      .where(eq(engagementTerms.projectId, projectId));
    // Every version of the terms is addressed to the same Builder as
    // the one before it, never to whoever is on the roster now. A row
    // from before drizzle/0068 that the record could not attribute
    // names nobody, and the roster does not get to guess
    // (termsAddressee): an admin says who it was for first.
    const [latest] = await tx
      .select({ talentUserId: engagementTerms.talentUserId })
      .from(engagementTerms)
      .where(eq(engagementTerms.projectId, projectId))
      .orderBy(desc(engagementTerms.version))
      .limit(1);
    const talentUserId = termsAddressee(latest ?? { talentUserId: null });
    // A new version that names nobody could be accepted by nobody, and
    // the notice below would go to nobody, so the change would sit
    // unseen. Refused before anything is written, with what to do.
    const writesVersion = accepted
      ? vsInForce.length > 0 && vsShown.length > 0
      : vsShown.length > 0;
    if (writesVersion && talentUserId === null) {
      return { error: UNADDRESSED_TERMS_EDIT };
    }
    const propose = async () => {
      if (pending) {
        await tx
          .update(engagementTerms)
          .set({ status: "superseded" })
          .where(and(eq(engagementTerms.id, pending.id), eq(engagementTerms.status, "pending")));
      }
      const version = (last ?? 0) + 1;
      await tx.insert(engagementTerms).values({
        id: `et_${projectId}_${version}`,
        projectId,
        version,
        talentUserId,
        ...termsRowValues(next),
        clientRate: String(clientRate),
        status: "pending",
        proposedAt: now,
        proposedByUserId: admin.id,
      });
      return version;
    };
    // Never part of what the Builder accepts: always applied. The client
    // rate is not here. It prices a basis, so it reaches the project
    // only together with that basis (PR 354 review): an hourly
    // engagement with a pending change to a fixed price used to carry
    // the fixed price as its hourly rate, and invoices read the two
    // together.
    const material = {
      title,
      engagementLinks: links,
      ...(keepExistingFiles ? {} : { engagementAttachments: files }),
      updatedAt: now,
    };

    if (!accepted) {
      // Nothing agreed yet: a change replaces the offer itself.
      // The client rate is a term (2026-12-15), so a rate-only change
      // is a new version the Builder reads and accepts, never a number
      // changed under an offer they may be reading.
      const version = vsShown.length > 0 ? await propose() : null;
      const { title: _name, ...offer } = termsProjectValues(next);
      void _name;
      await tx
        .update(projects)
        .set({
          ...material,
          ...offer,
          engagementRate: String(clientRate),
          ...(version ? { engagementSentAt: now } : {}),
        } as Partial<typeof projects.$inferInsert>)
        .where(eq(projects.id, projectId));
      return {
        outcome: version ? ("reoffered" as const) : ("saved" as const),
        changes: vsShown,
        version,
        wasAccepted: false,
        talentUserId,
      };
    }

    // Running. The terms in force stay on the project; a change waits
    // on the Builder as an amendment.
    await tx
      .update(projects)
      .set(material as Partial<typeof projects.$inferInsert>)
      .where(eq(projects.id, projectId));
    if (vsInForce.length === 0) {
      // The terms in force stand, so the rate goes with their basis.
      await tx
        .update(projects)
        .set({ engagementRate: String(clientRate) })
        .where(eq(projects.id, projectId));
      if (!pending) {
        return { outcome: "saved" as const, changes: [], version: null, wasAccepted: true, talentUserId };
      }
      // Back to what was agreed: the amendment is withdrawn.
      await tx
        .update(engagementTerms)
        .set({ status: "superseded" })
        .where(and(eq(engagementTerms.id, pending.id), eq(engagementTerms.status, "pending")));
      return {
        outcome: "withdrawn" as const,
        changes: [],
        version: pending.version,
        wasAccepted: true,
        talentUserId,
      };
    }
    if (vsShown.length === 0) {
      return {
        outcome: "saved" as const,
        changes: [],
        version: pending?.version ?? null,
        wasAccepted: true,
        talentUserId,
      };
    }
    const version = await propose();
    return { outcome: "amendment" as const, changes: vsInForce, version, wasAccepted: true, talentUserId };
  });

  if ("error" in saved) return { ok: false, error: saved.error };

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "project.member_assigned",
    resourceKind: "project",
    resourceId: projectId,
    before: {
      basis: shown.basis,
      clientRate: project.engagementRate,
      ceilingHours: shown.ceilingHours,
      guaranteed: shown.baseAmount,
      earnable: shown.bonusAmount,
      scope: shown.scope,
    },
    after: {
      basis,
      clientRate,
      ceilingHours: ceiling,
      guaranteed: base,
      earnable: bonus > 0 ? bonus : null,
      scope,
      outcome: saved.outcome,
      termsVersion: saved.version,
      changed: saved.changes,
      // Null on a normal edit. Present means somebody signed off on a
      // rate under the standard and said why.
      rateOverride: rateOrPayMoved && rateOverride ? true : null,
      rateException: rateOrPayMoved && rateException ? rateException.slice(0, 500) : null,
    },
  });

  // The Builder hears about every change to what they are asked to
  // accept. Silent edits to an agreement somebody else is working under
  // are how trust goes.
  // The Builder the terms are addressed to, not the first name on the
  // roster, which after an addition or a replacement can be someone else.
  const talentId = saved.talentUserId;
  const changed = saved.changes.join(", ");
  if (talentId && saved.outcome !== "saved") {
    await notify({
      userId: talentId,
      kind: saved.outcome === "withdrawn" ? "engagement_terms_accepted" : "engagement_terms_review",
      title:
        saved.outcome === "amendment"
          ? `Amended terms: ${title}`
          : saved.outcome === "withdrawn"
            ? `Amendment withdrawn: ${title}`
            : `Updated: ${title}`,
      body:
        saved.outcome === "amendment"
          ? `A change to ${changed}. You keep working on the terms you accepted until you accept this.`
          : saved.outcome === "withdrawn"
            ? "The proposed change was taken back. The terms you accepted stand."
            : `The terms changed before you responded: ${changed}. Have another look.`,
      href: `/contracts/${projectId}/terms`,
    });
  }

  revalidateEngagement(projectId);
  revalidatePath(`/admin/engagements/${projectId}/edit`);

  return {
    ok: true,
    reAccepted: saved.outcome === "amendment",
    message:
      saved.outcome === "amendment"
        ? "Saved. The amended terms went to the Builder. The engagement runs on the terms already agreed until they accept."
        : saved.outcome === "withdrawn"
          ? "Saved. The pending amendment is withdrawn; the agreed terms stand."
          : saved.outcome === "reoffered"
            ? "Saved. The Builder has been sent the new terms."
            : "Saved.",
  };
}
