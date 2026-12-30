/**
 * Turning approved job applicants into a deck the client can read.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-29)
 *
 * Approving a job application did nothing but set a status. The
 * applicant was told "Admin routed you to the client", and no part of
 * the app routed anything: nothing downstream read an approved row at
 * all.
 *
 * Contracts solved this long ago. Bids are curated into one quote
 * with a client token, and the client opens a link and reads the
 * people as cards with their numbers on them. Jamar: "this should
 * work the same way as contracts. It should produce a deck of cards
 * with the relevant candidates for us to present with rates."
 *
 * So this is compileBidsIntoQuote's twin, for jobs.
 *
 * ─────────────────────────────────────────────────────────────
 * THE RATE ON THE CARD IS OURS, NOT THEIRS
 *
 * A candidate's desired compensation is an input to a decision, not
 * the number a client is shown. The admin sets the client-facing
 * figure per card, the same way a cooperative quote grosses a
 * Builder's payout up to a client price. Nothing here copies the
 * candidate's ask onto the deck by itself.
 *
 * WHAT IS FROZEN
 *
 * Each card is written into the row as text. A deck sent in January
 * reads in June exactly as the client read it, whatever the person
 * has done with their profile since.
 * ─────────────────────────────────────────────────────────────
 */
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db/client";
import { candidatePresentations, jobApplications, jobs, users } from "@/db/schema";
import { requireAdmin } from "@/lib/auth-stub";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import { newQuoteClientToken } from "@/lib/secure-token";
import { notifyMany } from "@/lib/writers/notifications";
import { depersonalize, resumeToCard } from "@/lib/resume-depersonalize";
import { readResumeLines } from "@/lib/resume-text";
import { publicName } from "@/lib/types";
import type { CandidateDeckResponse, PresentedCandidate } from "@/lib/types";

function newPresentationId(): string {
  return `cpres_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

/**
 * Build the deck from the applications an admin ticked.
 *
 * Only approved applications can go on it. An application still
 * pending has not been decided, and a rejected one has had its answer
 * already; putting either in front of a client would be a different
 * act than the one the button describes.
 */
export async function buildCandidatePresentation(formData: FormData) {
  const admin = await requireAdmin();
  const jobId = String(formData.get("jobId") ?? "").trim();
  const clientDisplayName = String(
    formData.get("clientDisplayName") ?? "",
  ).trim();
  const intro = String(formData.get("intro") ?? "").trim();
  const applicationIds = formData
    .getAll("applicationIds")
    .map((v) => String(v).trim())
    .filter(Boolean);

  if (!jobId) throw new Error("Which job is this deck for?");
  if (applicationIds.length === 0) {
    throw new Error("Tick at least one candidate before building the deck.");
  }
  if (!clientDisplayName) {
    throw new Error("Name the client this is going to.");
  }

  const [job] = await db
    .select({ id: jobs.id, title: jobs.title })
    .from(jobs)
    .where(eq(jobs.id, jobId))
    .limit(1);
  if (!job) throw new Error("Job not found.");

  const rows = await db
    .select({
      id: jobApplications.id,
      userId: jobApplications.userId,
      status: jobApplications.status,
      jobId: jobApplications.jobId,
    })
    .from(jobApplications)
    .where(
      and(
        inArray(jobApplications.id, applicationIds),
        eq(jobApplications.jobId, jobId),
      ),
    );

  if (rows.length !== applicationIds.length) {
    throw new Error(
      "One of those applications is not on this job. Reload the page and try again.",
    );
  }
  const undecided = rows.filter((r) => r.status !== "approved");
  if (undecided.length > 0) {
    throw new Error(
      `${undecided.length} of those have not been approved yet. Approve them first, then build the deck.`,
    );
  }

  // The numbers come from the form, one set per application, so a
  // card without a rate cannot reach a client by accident.
  const candidates: PresentedCandidate[] = [];
  for (const row of rows) {
    const rateHeadline = String(
      formData.get(`rate__${row.id}`) ?? "",
    ).trim();
    const rateUnit = String(formData.get(`unit__${row.id}`) ?? "").trim();
    const availability = String(
      formData.get(`availability__${row.id}`) ?? "",
    ).trim();
    const rationale = String(
      formData.get(`rationale__${row.id}`) ?? "",
    ).trim();
    if (!rateHeadline) {
      throw new Error(
        "Every card needs a client-facing rate. One of them is empty.",
      );
    }
    candidates.push({
      applicationId: row.id,
      userId: row.userId,
      rateHeadline,
      rateUnit,
      availability,
      rationale: rationale.length > 0 ? rationale : undefined,
    });
  }

  const id = newPresentationId();
  const token = newQuoteClientToken();
  const now = new Date().toISOString();

  await db.insert(candidatePresentations).values({
    id,
    clientToken: token,
    jobId,
    clientDisplayName,
    intro: intro.length > 0 ? intro : null,
    candidates,
    status: "draft",
    createdAt: now,
    createdByUserId: admin.id,
  });

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "user.applied",
    resourceKind: "user",
    resourceId: id,
    before: null,
    after: {
      jobId,
      jobTitle: job.title,
      clientDisplayName,
      candidates: candidates.length,
    },
    reason: `Candidate deck built for ${job.title}: ${candidates.length} on it.`,
  });

  revalidatePath("/admin/jobs/applications");
  redirect(`/admin/jobs/${encodeURIComponent(jobId)}/deck/${id}`);
}

/**
 * Put somebody on a deck that already exists.
 *
 * ── Why this is here, and why it is not frozen (2026-12-29) ──
 *
 * A deck froze the moment it was built, so an approval that landed a
 * minute later had nowhere to go. Jamar approved two people and found
 * one on the deck.
 *
 * I then froze a deck once it was sent, on the reasoning that the
 * client had read it and a card appearing afterwards rewrites what
 * they were shown. Jamar: "the deck should remain malleable."
 *
 * His call, and it fits how this is actually used. The deck is a
 * thing he presents from and talks over, not a contract. A candidate
 * comes free, a client asks to see one more, somebody drops out
 * mid-conversation. Freezing it would mean building a second deck and
 * sending a second link, which is worse for the client than the card
 * they did not expect.
 *
 * The honest cost: a client who reads the link twice can see two
 * different decks, and nothing records what they saw the first time.
 * If that ever matters, the answer is a version per send, the way
 * quote versions work, rather than a lock.
 */
export async function addCandidateToPresentation(formData: FormData) {
  const admin = await requireAdmin();
  const presentationId = String(formData.get("presentationId") ?? "").trim();
  const applicationId = String(formData.get("applicationId") ?? "").trim();
  const rateHeadline = String(formData.get("rateHeadline") ?? "").trim();
  const rateUnit = String(formData.get("rateUnit") ?? "").trim();
  const availability = String(formData.get("availability") ?? "").trim();
  const rationale = String(formData.get("rationale") ?? "").trim();
  if (!presentationId || !applicationId) {
    throw new Error("Which deck, and which candidate?");
  }
  if (!rateHeadline) {
    throw new Error("Give them a client-facing rate before adding them.");
  }

  const [deck] = await db
    .select({
      id: candidatePresentations.id,
      jobId: candidatePresentations.jobId,
      status: candidatePresentations.status,
      candidates: candidatePresentations.candidates,
    })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, presentationId))
    .limit(1);
  if (!deck) throw new Error("Deck not found.");
  if ((deck.candidates ?? []).some((c) => c.applicationId === applicationId)) {
    throw new Error("They are already on this deck.");
  }

  const [app] = await db
    .select({
      id: jobApplications.id,
      userId: jobApplications.userId,
      status: jobApplications.status,
      jobId: jobApplications.jobId,
    })
    .from(jobApplications)
    .where(eq(jobApplications.id, applicationId))
    .limit(1);
  if (!app) throw new Error("Application not found.");
  if (app.jobId !== deck.jobId) {
    throw new Error("That application is for a different role.");
  }
  if (app.status !== "approved") {
    throw new Error("Approve them first, then add them.");
  }

  const next = [
    ...(deck.candidates ?? []),
    {
      applicationId: app.id,
      userId: app.userId,
      rateHeadline,
      rateUnit,
      availability,
      rationale: rationale.length > 0 ? rationale : undefined,
    },
  ];

  await db
    .update(candidatePresentations)
    .set({ candidates: next })
    .where(eq(candidatePresentations.id, presentationId));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "user.applied",
    resourceKind: "user",
    resourceId: presentationId,
    before: { candidates: (deck.candidates ?? []).length },
    after: { candidates: next.length },
    reason: "Candidate added to a draft deck.",
  });

  revalidatePath(`/admin/jobs/${deck.jobId}/deck/${presentationId}`);
}

/**
 * Take somebody off a deck.
 *
 * Same reasoning as adding: the deck is a live thing he presents
 * from. Somebody who takes another offer should come off it rather
 * than sit there being discussed.
 */
export async function removeCandidateFromPresentation(formData: FormData) {
  const admin = await requireAdmin();
  const presentationId = String(formData.get("presentationId") ?? "").trim();
  const applicationId = String(formData.get("applicationId") ?? "").trim();
  if (!presentationId || !applicationId) {
    throw new Error("Which deck, and which candidate?");
  }

  const [deck] = await db
    .select({
      id: candidatePresentations.id,
      jobId: candidatePresentations.jobId,
      candidates: candidatePresentations.candidates,
    })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, presentationId))
    .limit(1);
  if (!deck) throw new Error("Deck not found.");

  const next = (deck.candidates ?? []).filter(
    (c) => c.applicationId !== applicationId,
  );
  if (next.length === (deck.candidates ?? []).length) {
    throw new Error("They are not on this deck.");
  }

  await db
    .update(candidatePresentations)
    .set({ candidates: next })
    .where(eq(candidatePresentations.id, presentationId));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "user.applied",
    resourceKind: "user",
    resourceId: presentationId,
    before: { candidates: (deck.candidates ?? []).length },
    after: { candidates: next.length },
    reason: "Candidate taken off a deck.",
  });

  revalidatePath(`/admin/jobs/${deck.jobId}/deck/${presentationId}`);
}

/**
 * Read a candidate's resume into card-ready text, contact details out.
 *
 * Returns a draft and saves nothing. An admin reads it, edits it, and
 * saves the card, because a scrubber can miss a detail and a client
 * must not be the one to find it.
 *
 * Problems come back as values rather than throws: Next hides a thrown
 * message in production, and "this file is a scan" is the one thing
 * the admin needs to be told.
 */
export async function readResumeForCard(
  presentationId: string,
  applicationId: string,
): Promise<
  { ok: true; text: string; removed: string[] } | { ok: false; reason: string }
> {
  await requireAdmin();
  const [deck] = await db
    .select({ candidates: candidatePresentations.candidates })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, String(presentationId)))
    .limit(1);
  if (!deck?.candidates?.some((c) => c.applicationId === applicationId)) {
    return { ok: false, reason: "They are not on this deck." };
  }

  const [row] = await db
    .select({
      content: jobApplications.resumeBase64,
      firstName: users.firstName,
      lastName: users.lastName,
    })
    .from(jobApplications)
    .innerJoin(users, eq(users.id, jobApplications.userId))
    .where(eq(jobApplications.id, applicationId))
    .limit(1);
  if (!row?.content) {
    return { ok: false, reason: "No resume on file. Type the background in instead." };
  }

  try {
    const lines = await readResumeLines(Buffer.from(row.content, "base64"));
    const { text, removed } = resumeToCard(lines, row);
    if (text.length < 40) {
      return {
        ok: false,
        reason:
          "This resume has no readable text, so it is probably a scan or an image. Open it and type the background in.",
      };
    }
    return { ok: true, text, removed };
  } catch (error) {
    console.error("[candidate-deck] resume could not be read", applicationId, error);
    return {
      ok: false,
      reason: "That file could not be read. Open it and type the background in.",
    };
  }
}

/**
 * Change what a card says.
 *
 * Every field here is client-facing, so contact details and the full
 * name are taken out again on the way in. An admin who pastes from the
 * original file cannot put a phone number back by accident.
 */
export async function updateCandidateOnPresentation(
  formData: FormData,
): Promise<{ ok: true; removed: string[] } | { ok: false; reason: string }> {
  const admin = await requireAdmin();
  const field = (name: string) => String(formData.get(name) ?? "").trim();
  const presentationId = field("presentationId");
  const applicationId = field("applicationId");
  const rateHeadline = field("rateHeadline");
  if (!rateHeadline) return { ok: false, reason: "The card needs a client-facing rate." };

  const [deck] = await db
    .select({
      id: candidatePresentations.id,
      jobId: candidatePresentations.jobId,
      clientToken: candidatePresentations.clientToken,
      candidates: candidatePresentations.candidates,
    })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, presentationId))
    .limit(1);
  const current = deck?.candidates?.find((c) => c.applicationId === applicationId);
  if (!deck || !current) return { ok: false, reason: "They are not on this deck." };

  const [person] = await db
    .select({ firstName: users.firstName, lastName: users.lastName })
    .from(users)
    .where(eq(users.id, current.userId))
    .limit(1);
  if (!person) return { ok: false, reason: "That candidate has no account to read a name from." };

  const removed = new Set<string>();
  const clean = (name: string) => {
    const result = depersonalize(field(name), person);
    result.removed.forEach((r) => removed.add(r));
    return result.text || undefined;
  };

  const updated: PresentedCandidate = {
    ...current,
    rateHeadline,
    rateUnit: field("rateUnit"),
    availability: field("availability"),
    rationale: clean("rationale"),
    strengths: clean("strengths"),
    weaknesses: clean("weaknesses"),
    background: clean("background"),
  };

  await db
    .update(candidatePresentations)
    .set({
      candidates: deck.candidates.map((c) =>
        c.applicationId === applicationId ? updated : c,
      ),
    })
    .where(eq(candidatePresentations.id, presentationId));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "user.applied",
    resourceKind: "user",
    resourceId: presentationId,
    before: { applicationId, rateHeadline: current.rateHeadline, hasBackground: !!current.background },
    after: { applicationId, rateHeadline, hasBackground: !!updated.background },
    reason: "Candidate card edited.",
  });

  revalidatePath(`/admin/jobs/${deck.jobId}/deck/${presentationId}`);
  revalidatePath(`/candidates/${deck.clientToken}`);
  return { ok: true, removed: [...removed] };
}

/**
 * The client says who they want to meet.
 *
 * No sign-in: the deck token is the credential, as it is for reading
 * the deck and for answering a cooperative quote. What it can do is
 * small. It records an answer on this one deck and tells the admins.
 * It books nobody, tells no candidate, and reveals nothing the link
 * did not already show.
 *
 * Works on a draft too. The link is live from the moment the deck
 * exists, so refusing an answer because nobody pressed "Mark it sent"
 * would lose the reply that matters most.
 */
export async function respondToCandidateDeck(
  formData: FormData,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const clientToken = String(formData.get("token") ?? "").trim();
  if (!clientToken) return { ok: false, reason: "This link is missing its key. Open it from the original message." };
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const note = String(formData.get("note") ?? "").trim().slice(0, 2000);
  const asked = new Set(formData.getAll("picks").map(String));

  const [deck] = await db
    .select()
    .from(candidatePresentations)
    .where(eq(candidatePresentations.clientToken, clientToken))
    .limit(1);
  if (!deck) return { ok: false, reason: "This shortlist is no longer available." };

  // Only people on the deck now. Somebody taken off it while the page
  // sat open cannot be picked from a stale tab.
  const chosen = deck.candidates.filter((c) => asked.has(c.applicationId));
  if (asked.size === 0) return { ok: false, reason: "Pick at least one person first." };
  if (chosen.length !== asked.size) {
    return { ok: false, reason: "The shortlist just changed. Reload the page and pick again." };
  }
  if (name.length < 2) return { ok: false, reason: "Add your name so we know who is asking." };

  const picks = chosen.map((c) => c.applicationId);
  const previous = deck.clientResponse;
  const same =
    previous !== null &&
    previous.name === name &&
    (previous.note ?? "") === note &&
    previous.picks.length === picks.length &&
    picks.every((id) => previous.picks.includes(id));
  // The same answer twice is a double click, not news.
  if (same) return { ok: true };

  const response: CandidateDeckResponse = {
    picks,
    name,
    note: note || undefined,
    respondedAt: new Date().toISOString(),
  };
  await db
    .update(candidatePresentations)
    .set({ clientResponse: response })
    .where(eq(candidatePresentations.id, deck.id));

  const [people, admins] = await Promise.all([
    db
      .select({
        id: users.id,
        firstName: users.firstName,
        lastName: users.lastName,
        handle: users.handle,
      })
      .from(users)
      .where(inArray(users.id, chosen.map((c) => c.userId))),
    db.select({ id: users.id }).from(users).where(eq(users.isAdmin, true)),
  ]);
  const names = people.map((p) => publicName(p)).join(", ");

  await logAuditEvent({
    actorUserId: deck.createdByUserId,
    actorRoleSnapshot: "system",
    action: "candidate_deck.answered",
    resourceKind: "user",
    resourceId: deck.id,
    before: previous ? { ...previous } : null,
    after: { ...response },
    reason: `${name} at ${deck.clientDisplayName} asked to meet ${names}.`,
  });

  await notifyMany([deck.createdByUserId, ...admins.map((a) => a.id)], {
    kind: "candidate_deck_answered",
    title: `${deck.clientDisplayName} wants to meet ${names}`,
    body: note ? `${name}: ${note}` : `${name} picked from the deck. Set up the conversation.`,
    href: `/admin/jobs/${deck.jobId}/deck/${deck.id}`,
  });

  revalidatePath(`/candidates/${clientToken}`);
  revalidatePath(`/admin/jobs/${deck.jobId}/deck/${deck.id}`);
  return { ok: true };
}

/**
 * Mark it sent. Telling the candidates is a separate decision.
 *
 * ── Why the notice is off by default (2026-12-29) ──
 *
 * This used to notify everyone on the deck automatically, on the
 * reasoning that being put in front of a client is a real event and
 * the applicant should hear about it. Jamar: "we have time, there's
 * nothing to tell them."
 *
 * He is right. A deck going over is news to us and not yet news to
 * them: nothing has been decided, and a message saying "you are in
 * front of the client" starts a wait with no end date attached and
 * invites a reply we cannot answer. The news worth sending is what
 * the client says back.
 *
 * So the date is recorded either way, and the notice is a box an
 * admin ticks when there is actually something to say.
 */
export async function markPresentationSent(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("presentationId") ?? "").trim();
  if (!id) throw new Error("Which deck?");

  const [row] = await db
    .select({
      id: candidatePresentations.id,
      jobId: candidatePresentations.jobId,
      status: candidatePresentations.status,
      candidates: candidatePresentations.candidates,
      clientDisplayName: candidatePresentations.clientDisplayName,
    })
    .from(candidatePresentations)
    .where(eq(candidatePresentations.id, id))
    .limit(1);
  if (!row) throw new Error("Deck not found.");
  if (row.status !== "draft") throw new Error("This deck has already gone out.");

  const now = new Date().toISOString();
  await db
    .update(candidatePresentations)
    .set({ status: "sent", sentAt: now })
    .where(
      and(
        eq(candidatePresentations.id, id),
        eq(candidatePresentations.status, "draft"),
      ),
    );

  const tellThem = String(formData.get("notifyCandidates") ?? "") === "yes";
  if (tellThem) {
    const [job] = await db
      .select({ title: jobs.title })
      .from(jobs)
      .where(eq(jobs.id, row.jobId))
      .limit(1);

    await notifyMany(
      (row.candidates ?? []).map((c) => c.userId),
      {
        kind: "project_application_decision",
        title: `You are in front of the client for ${job?.title ?? "a role"}`,
        body: "Your profile and rate went over today. We will tell you either way as soon as we hear.",
        href: "/profile",
      },
    );
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "user.applied",
    resourceKind: "user",
    resourceId: id,
    before: { status: "draft" },
    after: {
      status: "sent",
      candidates: (row.candidates ?? []).length,
      told: tellThem,
    },
    reason: `Candidate deck sent to ${row.clientDisplayName}.`,
  });

  revalidatePath(`/admin/jobs/${row.jobId}/deck/${id}`);
}
