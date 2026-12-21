"use server";

/**
 * Configure a review round, then open it for everybody at once.
 *
 * ─────────────────────────────────────────────────────────────
 * NOTHING IS REVIEWED UNTIL THIS SAYS SO (2026-11-25)
 *
 * Jamar: "If I'm not configuring a review to reach the customer and
 * related parties there shouldn't be any reviewing happening at all",
 * and no reviewing "until everyone has the review link/page."
 *
 * What was built before this: review forms rendered on the deal page
 * the moment a contract hit completed. No configuration, no send, and
 * nothing making the evaluations simultaneous. One Builder could be
 * rated on Monday by whoever opened the deal and on Friday by someone
 * else, against roles that changed in between — and roles decide
 * which questions are asked while slots decide whose answer counts.
 * The blend that comes out of that decides money.
 *
 * So: draft, open, closed. Opening is the single deliberate act, and
 * it is not complete until the last person holds the link.
 * ─────────────────────────────────────────────────────────────
 */
import { randomUUID } from "crypto";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import {
  clients as clientsTable,
  engagementReviewRecipients,
  engagementReviewRounds,
  projects,
} from "@/db/schema";
import { getCurrentUser } from "@/lib/auth-stub";
import { getAllUsers } from "@/lib/readers/users";
import { getEngagementRoles, getReviewSlots, safely } from "@/lib/readers";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { sendTransactionalEmail } from "@/lib/email";
import { reviewInviteEmail } from "@/lib/review-emails";
import { issueFeedbackToken } from "@/lib/feedback-link-tokens";
import { markDelivery } from "@/lib/writers/feedback-dispatch";
import { publicName } from "@/lib/types";

export interface RoundResult {
  ok: boolean;
  message: string;
}

/** Create the draft if there isn't one, so configuring has somewhere to live. */
export async function ensureReviewRound(
  formData: FormData,
): Promise<RoundResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Sign in first." };
  if (!user.isAdmin) {
    return { ok: false, message: "Only a member admin opens a review round." };
  }
  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) return { ok: false, message: "Missing engagement." };

  const [existing] = await db
    .select({ id: engagementReviewRounds.id })
    .from(engagementReviewRounds)
    .where(eq(engagementReviewRounds.projectId, projectId))
    .limit(1);
  if (existing) return { ok: true, message: "Draft already open." };

  await db.insert(engagementReviewRounds).values({
    id: `rnd_${randomUUID()}`,
    projectId,
    status: "draft",
  });
  revalidatePath(`/admin/contracts/${projectId}/reviews`);
  return { ok: true, message: "Draft started. Configure, then open it." };
}

/**
 * Open the round: record the configuration, write a recipient row per
 * person who must be reached, and send to all of them in one pass.
 *
 * ─────────────────────────────────────────────────────────────
 * THE CONFIGURATION IS RECORDED, NOT FROZEN
 *
 * I built this to freeze roles and slots at open, reasoning that
 * otherwise an admin could watch an unflattering rating land and move
 * the rater out of the peer slot.
 *
 * Jamar: "we should be able to take people out of slots if they're
 * performing badly", and "scores are dynamic and depersonalized.
 * Who's to say if a negative review is coming from clients or peers?"
 *
 * Which dismantles the reasoning. The blend is three averaged slots
 * and the ratings are unattributed, so nobody can see which rating to
 * suppress — moving a person between slots is not a precision
 * instrument, it is a blunt one aimed at a number you cannot
 * decompose. Depersonalisation is what protects the integrity here,
 * not immutability.
 *
 * Meanwhile the freeze blocked something real: taking somebody out of
 * a slot when they are performing badly is a legitimate call that
 * does not stop being legitimate because a round is open.
 *
 * So `configuration` is a record of how the round went out, kept for
 * the audit trail. The blend reads the LIVE roles and slots.
 * ─────────────────────────────────────────────────────────────
 */
export async function openReviewRound(
  formData: FormData,
): Promise<RoundResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Sign in first." };
  if (!user.isAdmin) {
    return { ok: false, message: "Only a member admin opens a review round." };
  }
  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) return { ok: false, message: "Missing engagement." };

  const [project] = await db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      assigned: projects.assignedMemberIds,
      admins: projects.adminUserIds,
      clientRefId: projects.clientRefId,
    })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) return { ok: false, message: "Engagement not found." };
  if (project.status !== "completed") {
    return {
      ok: false,
      message: "Open the round once the engagement is marked complete.",
    };
  }

  const [round] = await db
    .select()
    .from(engagementReviewRounds)
    .where(eq(engagementReviewRounds.projectId, projectId))
    .limit(1);
  if (!round) return { ok: false, message: "Start a draft first." };
  if (round.status !== "draft") {
    return { ok: false, message: `This round is already ${round.status}.` };
  }

  // ── Freeze what it runs under ───────────────────────────────
  const roles = await safely(
    () => getEngagementRoles(projectId),
    new Map<string, string[]>(),
  );
  const slots = await safely(
    () => getReviewSlots(projectId),
    new Map<string, "peer" | "pm">(),
  );

  const memberIds = [
    ...new Set([...(project.assigned ?? []), ...(project.admins ?? [])]),
  ];
  if (memberIds.length === 0) {
    return { ok: false, message: "Nobody is on this engagement." };
  }

  const { users: roster } = await safely(() => getAllUsers(), {
    users: [],
    source: "postgres" as const,
  });
  const byId = new Map(roster.map((u) => [u.id, u]));

  // ── Who must be reached ─────────────────────────────────────
  //
  // Members and the client together, because "everyone involved
  // should be getting signaled to leave a review at the same time."
  const targets: {
    userId: string | null;
    email: string;
    kind: "member" | "client";
    name: string;
  }[] = [];

  for (const id of memberIds) {
    const u = byId.get(id);
    const email = u?.email?.trim();
    if (!email) continue;
    targets.push({
      userId: id,
      email,
      kind: "member",
      name: u ? publicName(u) : "there",
    });
  }

  if (project.clientRefId) {
    const [client] = await db
      .select({
        email: clientsTable.primaryContactEmail,
        hubspotCompanyId: clientsTable.hubspotCompanyId,
      })
      .from(clientsTable)
      .where(eq(clientsTable.id, project.clientRefId))
      .limit(1);

    const clientEmails = new Set<string>();
    if (client?.hubspotCompanyId) {
      try {
        const { contactEmailsForCompany } = await import("@/lib/crm-stub");
        for (const e of await contactEmailsForCompany(client.hubspotCompanyId)) {
          clientEmails.add(e);
        }
      } catch {
        // HubSpot being unreachable must not stop the round. The
        // local contact below carries it, and a missing recipient
        // shows as undelivered rather than vanishing.
      }
    }
    const local = client?.email?.trim().toLowerCase();
    if (local) clientEmails.add(local);
    for (const email of clientEmails) {
      targets.push({ userId: null, email, kind: "client", name: "there" });
    }
  }

  if (targets.length === 0) {
    return {
      ok: false,
      message:
        "Nobody has an address on file, so opening the round would signal no one.",
    };
  }

  const now = new Date().toISOString();
  await db
    .update(engagementReviewRounds)
    .set({
      status: "open",
      configuration: {
        roles: Object.fromEntries(roles),
        slots: Object.fromEntries(slots),
      },
      openedByUserId: user.id,
      openedAt: now,
    })
    .where(eq(engagementReviewRounds.id, round.id));

  // ── Signal everyone, in one pass ────────────────────────────
  //
  // Each send records its own outcome. Reviewing stays shut until
  // every row is delivered, so a failure here is visible and
  // chaseable rather than a person quietly never being asked.
  const origin = (
    process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ""
  ).replace(/\/$/, "");

  for (const t of targets) {
    const id = `rcp_${randomUUID()}`;
    let status: "delivered" | "failed" = "delivered";
    let error: string | null = null;
    // Kept out here so the catch can mark it failed too.
    let mintedToken: string | null = null;
    let url = `${origin}/contracts/${projectId}/reviews`;
    try {
      // ── The client's link needs a token (2026-12-18) ─────────
      //
      // This sent /contracts/<id>/feedback with nothing after it. That
      // page resolves a token from the query string and shows "This
      // link isn't valid" without one, so every client who followed
      // the invitation hit a dead end, and the recipient row said
      // delivered.
      //
      // Which is worse than a broken link. The gate opens once every
      // row is delivered, so reviewing started, the client could never
      // answer, and their slot carries 0.4 of the blend. The margin
      // was then decided on the two slots that could reply.
      //
      // Nobody saw it because until the round panel shipped there was
      // no caller for this function at all. The first real round is
      // the first time this email goes out.
      //
      // Minted per recipient, so each contact gets their own link and
      // a reply stays attributable. issueFeedbackToken revokes
      // narrowly, so one client contact's link does not kill another's.
      if (t.kind !== "member") {
        const { token } = await issueFeedbackToken({
          contextId: projectId,
          contextKind: "contract",
          issuedByUserId: user.id,
          recipientEmail: t.email,
        });
        mintedToken = token;
        url = `${origin}/contracts/${projectId}/feedback?token=${encodeURIComponent(token)}`;
      }
      // The words come from review-emails.ts, which is also what the
      // configure screen previews. Writing them inline here is how a
      // preview and a send drift apart, and a preview that drifts is
      // worse than none: it shows an admin something reassuring and
      // puts something else in the recipient's inbox.
      const message = reviewInviteEmail({
        audience: t.kind,
        projectTitle: project.title,
        url,
        recipientName: t.kind === "member" ? t.name : null,
      });
      await sendTransactionalEmail({
        to: t.email,
        subject: message.subject,
        text: message.text,
        html: message.html,
      });
      // ── Tell the token it was sent (2026-12-21) ──────────────
      //
      // A minted token starts at "pending", and only the milestone
      // dispatch ever marked one. This path minted and sent and said
      // nothing, so the row sat pending with zero attempts forever
      // and /admin/contracts/[id]/reviews listed the client under
      // "did not arrive" for an invitation that did arrive.
      //
      // Jamar: "why does it say Brian's request didn't arrive?" It
      // had not failed. Nothing had told it that it worked.
      if (mintedToken) await markDelivery(mintedToken, { ok: true });
    } catch (err) {
      status = "failed";
      error = err instanceof Error ? err.message : String(err);
      if (mintedToken) {
        await markDelivery(mintedToken, { ok: false, error });
      }
    }
    await db.insert(engagementReviewRecipients).values({
      id,
      roundId: round.id,
      userId: t.userId,
      email: t.email,
      kind: t.kind,
      deliveryStatus: status,
      deliveryError: error,
      deliveredAt: status === "delivered" ? new Date().toISOString() : null,
    });
  }

  await logAuditEvent({
    actorUserId: user.id,
    actorRoleSnapshot: snapshotActorRole(user),
    action: "contract.review_round_opened",
    resourceKind: "project",
    resourceId: projectId,
    after: { recipients: targets.length },
    reason: "Review round opened; everyone signalled together.",
  });

  revalidatePath(`/admin/contracts/${projectId}/reviews`);
  revalidatePath(`/projects/${projectId}`);
  return {
    ok: true,
    message: `Opened. ${targets.length} people signalled. Reviewing stays shut until every one of them has it.`,
  };
}

/**
 * Record that somebody was reached another way.
 *
 * A client address that bounces forever would otherwise freeze a
 * round permanently. This takes a name and a reason, because it is a
 * statement that somebody has the link — and without it the honest
 * move would be to lie to the system.
 */
export async function markReachedManually(
  formData: FormData,
): Promise<RoundResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Sign in first." };
  if (!user.isAdmin) return { ok: false, message: "Admins only." };

  const recipientId = String(formData.get("recipientId") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  if (!recipientId) return { ok: false, message: "Missing recipient." };
  if (reason.length < 12) {
    return {
      ok: false,
      message: "Say how they got it. This is a statement that they have it.",
    };
  }

  await db
    .update(engagementReviewRecipients)
    .set({
      deliveryStatus: "delivered",
      deliveredAt: new Date().toISOString(),
      reachedManuallyByUserId: user.id,
      reachedManuallyReason: reason,
    })
    .where(eq(engagementReviewRecipients.id, recipientId));

  return { ok: true, message: "Recorded." };
}

/**
 * Close the round. The moment scores stop moving.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-12-14)
 *
 * engagement_review_rounds has carried `status: closed`,
 * `closedByUserId` and `closedAt` since drizzle/0059, and
 * reviewGateState has always answered `reason: "closed"` for it. No
 * code ever wrote any of the three. Columns with a reader and no
 * writer, which is the shape of a rule nobody can actually invoke.
 *
 * It matters now because reviews became editable while a round is
 * open. "Editable until closeout" needs a closeout, and without one
 * the honest reading is that a score can be revised forever —
 * including after it has already moved somebody's pay.
 *
 * ─────────────────────────────────────────────────────────────
 * ONE WAY, AND NOT BACK
 *
 * open → closed only. A draft has collected nothing worth freezing,
 * and reopening a closed round would let a blend that has already
 * reconciled a Bonus Margin move underneath it. If a round was closed
 * early the answer is a new round, which is a record of what
 * happened, rather than quietly unlocking the old one.
 *
 * The guard is in the WHERE rather than a read-then-write, so two
 * admins pressing it together produce one close and one no-op instead
 * of two audit entries claiming the same event.
 */
export async function closeReviewRound(
  formData: FormData,
): Promise<RoundResult> {
  const user = await getCurrentUser();
  if (!user) return { ok: false, message: "Sign in first." };
  if (!user.isAdmin) {
    return { ok: false, message: "Only a member admin closes a round." };
  }
  const projectId = String(formData.get("projectId") ?? "").trim();
  if (!projectId) return { ok: false, message: "Missing engagement." };

  const [round] = await db
    .select()
    .from(engagementReviewRounds)
    .where(eq(engagementReviewRounds.projectId, projectId))
    .limit(1);
  if (!round) return { ok: false, message: "No round on this engagement." };
  if (round.status === "closed") {
    return { ok: false, message: "This round is already closed." };
  }
  if (round.status !== "open") {
    return {
      ok: false,
      message: "A round has to be open before it can be closed.",
    };
  }

  const now = new Date().toISOString();
  const [claimed] = await db
    .update(engagementReviewRounds)
    .set({ status: "closed", closedByUserId: user.id, closedAt: now })
    .where(
      and(
        eq(engagementReviewRounds.id, round.id),
        eq(engagementReviewRounds.status, "open"),
      ),
    )
    .returning({ id: engagementReviewRounds.id });
  if (!claimed) {
    return { ok: false, message: "Somebody else closed it first." };
  }

  await logAuditEvent({
    actorUserId: user.id,
    actorRoleSnapshot: snapshotActorRole(user),
    action: "contract.review_round_closed",
    resourceKind: "project",
    resourceId: projectId,
    before: { status: round.status },
    after: { status: "closed", closedAt: now },
    reason: "Review round closed; scores are final from here.",
  });

  revalidatePath(`/admin/contracts/${projectId}/reviews`);
  revalidatePath(`/contracts/${projectId}/reviews`);
  revalidatePath(`/projects/${projectId}`);
  return {
    ok: true,
    message: "Closed. Scores are final and nobody can revise one now.",
  };
}

/* ────────────────────────────────────────────────────────────────
 * Form-shaped wrappers.
 *
 * The three actions above return a RoundResult so a caller can read
 * the outcome. A <form action> wants void, so these adapt. The
 * message is raised rather than dropped: these failures are narrow
 * and specific — not an admin, no round yet, already closed, somebody
 * else got there first — and silently doing nothing would leave an
 * admin pressing a button that appears to work.
 * ──────────────────────────────────────────────────────────────── */

/**
 * The check is written out in each wrapper rather than extracted.
 *
 * check-server-action-auth looks for the call in the body and will
 * not take "the helper does it" for an answer, which is the right
 * call: a module-level "use server" publishes every export as a POST
 * endpoint, and authorisation one hop away is one refactor from
 * having none. Three repeated lines are cheaper than that.
 */

export async function ensureReviewRoundForm(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in first.");
  if (!user.isAdmin) throw new Error("Only a member admin manages a round.");

  const r = await ensureReviewRound(formData);
  if (!r.ok) throw new Error(r.message);
}

export async function openReviewRoundForm(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in first.");
  if (!user.isAdmin) throw new Error("Only a member admin manages a round.");

  const r = await openReviewRound(formData);
  if (!r.ok) throw new Error(r.message);
}

export async function closeReviewRoundForm(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) throw new Error("Sign in first.");
  if (!user.isAdmin) throw new Error("Only a member admin manages a round.");

  const r = await closeReviewRound(formData);
  if (!r.ok) throw new Error(r.message);
}
