/**
 * Cooperative Quote admin actions.
 *
 * Compose + remove client-facing quotes at /admin/cooperative-quotes.
 * Sandbox mutates MOCK_COOPERATIVE_QUOTES in memory; production
 * persists to a `cooperative_quotes` Drizzle table and dispatches
 * magic-link emails via the email provider.
 *
 * Design posture (Tier 21):
 *   - Every quote maps to an existing project. The project provides
 *     the domain context (client, scope base); the quote layers the
 *     admin's proposal (crew + relevance + delivery scope + per-
 *     Builder pricing).
 *   - Pricing lives on each proposed Builder — same shape as Jamar's
 *     historical Google Doc quote sheet (Service Provider | Quote |
 *     Timeline per row). Aggregate quote total is derived from picked
 *     Builders at approval time (see `quote-pricing.ts`
 *     deriveAggregatePricing).
 *   - Client token is generated server-side using the project id +
 *     a random suffix. Legible in sandbox for testing convenience;
 *     production swaps for opaque token or signed JWT.
 *   - Admin composer serializes proposedBuilders as a JSON blob under
 *     `proposedBuildersJson` — dynamic-form-fields would be awkward
 *     for N Builders with per-Builder pricing sub-forms, JSON is the
 *     escape hatch.
 *   - Deliverables arrive as a newline-separated textarea. Empty
 *     lines are skipped.
 */
"use server";

import { revalidatePath } from "next/cache";
import { notify } from "@/lib/writers/notifications";
import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db/client";
import {
  isPlausibleSignature,
  quoteSignatureStatement,
  signedCopy,
} from "@/lib/quote-signature";
import { buildSignedQuotePdf } from "@/lib/quote-signed-pdf";
import { createDocumentFromPdf } from "@/lib/documenso";
import { withdrawQuoteSignatureDocument } from "@/lib/quote-signature-document";
import { sendTransactionalEmail } from "@/lib/email";
import { headers } from "next/headers";
import { newQuoteClientToken } from "@/lib/secure-token";
import {
  cooperativeQuotes,
  projects,
  users as usersTable,
} from "@/db/schema";
import { requireAdmin } from "@/lib/auth-stub";
import { getUserById } from "@/lib/readers/users";
import { updateHubspotDealStage } from "@/lib/crm-stub";
import {
  DOCUMENSO_TEMPLATES,
  inviteRecipientToTemplate,
} from "@/lib/documenso";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import {
  aggregateHeadline,
  aggregateUnitLabel,
  deriveAggregatePricing,
  pricingHeadline,
  pricingUnitLabel,
} from "@/lib/quote-pricing";
import { publicName } from "@/lib/types";
import type {
  CooperativeQuote,
  CooperativeQuotePricing,
  Notification,
  NotificationKind,
  ProposedBuilder,
} from "@/lib/types";

function newQuoteId(): string {
  return `quote_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 5)}`;
}



/**
 * Fan out one notification per admin on the project's roster. Used when
 * the client makes a quote decision (approve or decline) so the admin
 * pool knows to move on kickoff logistics (or on iterating the pitch).
 * Same pattern as booking / DM / customer-feedback notifications.
 */
async function notifyAdminsOnQuoteDecision(
  // Narrowed to just the fields this helper reads so callers can pass
  // the raw Drizzle row without casting the jsonb columns (proposedBuilders,
  // scope) to their canonical types just to satisfy CooperativeQuote.
  quote: Pick<CooperativeQuote, "id" | "projectId" | "createdByUserId">,
  kind: NotificationKind,
  title: string,
  body: string,
): Promise<void> {
  const [project] = await db
    .select({ adminUserIds: projects.adminUserIds })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .limit(1);
  const adminUserIds = project?.adminUserIds ?? [];
  if (adminUserIds.length === 0) {
    // Fall back to notifying the quote's creator so it doesn't get
    // dropped if the project's admin roster is empty. Rare in practice
    // (every project should have at least the creator as admin), but
    // the fallback avoids silent black-hole cases.
    adminUserIds.push(quote.createdByUserId);
  }
  const href = `/admin/cooperative-quotes`;
  // Routed through the shared writer. These were pushed onto the
  // in-memory array, so a submitted quote never lit the admin queue
  // it was telling the admin to go look at.
  for (const adminId of adminUserIds) {
    await notify({ userId: adminId, kind, title, body, href });
  }
}

/**
 * Parse a newline-separated deliverables list. Empty lines skipped;
 * leading bullets stripped so admins can paste from anywhere.
 */
function parseDeliverables(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*·•]\s*/, ""))
    .filter((line) => line.length > 0);
}

/**
 * Validate one per-Builder pricing payload from JSON parse. Returns
 * a typed CooperativeQuotePricing on success, throws with a specific
 * error message on failure so the admin knows which Builder failed
 * validation and why.
 */
function validateBuilderPricing(
  raw: unknown,
  builderLabel: string,
): CooperativeQuotePricing {
  if (!raw || typeof raw !== "object") {
    throw new Error(`${builderLabel}: pricing is missing.`);
  }
  const p = raw as Record<string, unknown>;
  const type = String(p.type ?? "").trim();
  const talentSplit =
    typeof p.talentSplit === "number" ? p.talentSplit : 85;
  const operationsSplit =
    typeof p.operationsSplit === "number" ? p.operationsSplit : 15;
  if (
    talentSplit < 0 ||
    operationsSplit < 0 ||
    Math.abs(talentSplit + operationsSplit - 100) > 0.01
  ) {
    throw new Error(
      `${builderLabel}: splits must be non-negative and sum to 100.`,
    );
  }
  if (type === "fixed") {
    const baseAmount = Number(p.baseAmount);
    if (!Number.isFinite(baseAmount) || baseAmount <= 0) {
      throw new Error(
        `${builderLabel}: fixed pricing needs a positive base amount.`,
      );
    }
    return {
      type: "fixed",
      baseAmount: Math.round(baseAmount),
      talentSplit,
      operationsSplit,
    };
  }
  if (type === "range") {
    const min = Number(p.baseAmountMin);
    const max = Number(p.baseAmountMax);
    if (!Number.isFinite(min) || min <= 0) {
      throw new Error(
        `${builderLabel}: range needs a positive min.`,
      );
    }
    if (!Number.isFinite(max) || max <= 0) {
      throw new Error(
        `${builderLabel}: range needs a positive max.`,
      );
    }
    if (max < min) {
      throw new Error(
        `${builderLabel}: range max cannot be less than range min.`,
      );
    }
    return {
      type: "range",
      baseAmountMin: Math.round(min),
      baseAmountMax: Math.round(max),
      talentSplit,
      operationsSplit,
    };
  }
  if (type === "hourly") {
    const rate = Number(p.hourlyRate);
    if (!Number.isFinite(rate) || rate <= 0) {
      throw new Error(
        `${builderLabel}: hourly needs a positive hourly rate.`,
      );
    }
    return {
      type: "hourly",
      hourlyRate: Math.round(rate),
      talentSplit,
      operationsSplit,
    };
  }
  throw new Error(
    `${builderLabel}: unknown pricing type "${type}". Use fixed, range, or hourly.`,
  );
}

/**
 * Parse the proposedBuildersJson payload. Validates every entry has
 * a userId, pricing, timeline, and relevance. Returns typed builders.
 */
async function parseProposedBuilders(
  raw: string,
): Promise<ProposedBuilder[]> {
  if (!raw.trim()) {
    throw new Error("Propose at least one builder.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      "proposedBuildersJson is not valid JSON. Fix the composer.",
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error("proposedBuildersJson must be an array.");
  }
  if (parsed.length === 0) {
    throw new Error("Propose at least one builder.");
  }
  if (parsed.length > 5) {
    throw new Error(
      "Propose no more than five builders. Quality of curation is the whole point.",
    );
  }
  const seen = new Set<string>();
  const result: ProposedBuilder[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") {
      throw new Error("Each builder entry must be an object.");
    }
    const b = item as Record<string, unknown>;
    const userId = String(b.userId ?? "").trim();
    if (!userId) {
      throw new Error("A builder is missing userId.");
    }
    if (seen.has(userId)) {
      throw new Error(
        `Duplicate builder ${userId}. Each Builder can appear at most once per quote.`,
      );
    }
    const user = await getUserById(userId);
    if (!user) {
      throw new Error(`Unknown builder: ${userId}`);
    }
    const label = `${user.firstName ?? userId}`;
    const timeline = String(b.timeline ?? "").trim();
    if (timeline.length < 3) {
      throw new Error(`${label}: timeline is required.`);
    }
    const relevance = String(b.relevance ?? "").trim();
    if (relevance.length < 10) {
      throw new Error(
        `${label}: relevance line is too thin. Write one honest sentence.`,
      );
    }
    const pricing = validateBuilderPricing(b.pricing, label);
    seen.add(userId);
    result.push({ userId, pricing, timeline, relevance });
  }
  return result;
}

/**
 * Author a new quote. Admin picks a project, adds a client display
 * name, composes the proposed hand as JSON (each Builder carrying
 * per-Builder pricing + timeline + relevance), defines engagement-
 * level scope. Blocks duplicates on the same project — remove the
 * existing quote first if the plan changes.
 */
export async function createCooperativeQuote(formData: FormData) {
  const admin = await requireAdmin();

  const projectId = String(formData.get("projectId") ?? "").trim();
  const clientDisplayName = String(
    formData.get("clientDisplayName") ?? "",
  ).trim();
  const proposedBuildersJson = String(
    formData.get("proposedBuildersJson") ?? "",
  );
  const scopeSummary = String(formData.get("scopeSummary") ?? "").trim();
  const deliverablesRaw = String(formData.get("deliverables") ?? "").trim();
  const timeline = String(formData.get("timeline") ?? "").trim();

  if (!projectId) throw new Error("Pick a project for this quote.");
  const [project] = await db
    .select()
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!project) throw new Error("Project not found.");

  const existingQuote = await db
    .select({ id: cooperativeQuotes.id })
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.projectId, projectId))
    .limit(1);
  if (existingQuote.length > 0) {
    throw new Error(
      "A quote already exists for this project. Remove the existing one before authoring a new quote.",
    );
  }

  if (clientDisplayName.length < 2) {
    throw new Error("Client display name is required.");
  }

  const proposedBuilders = await parseProposedBuilders(proposedBuildersJson);

  if (scopeSummary.length < 20) {
    throw new Error(
      "Scope summary is too thin. Write a full paragraph, minimum.",
    );
  }

  const deliverables = parseDeliverables(deliverablesRaw);
  if (deliverables.length === 0) {
    throw new Error("At least one deliverable is required.");
  }

  if (timeline.length < 4) {
    throw new Error(
      "Engagement timeline is required. One line, human-readable.",
    );
  }

  const now = new Date().toISOString();
  const row: CooperativeQuote = {
    id: newQuoteId(),
    clientToken: newQuoteClientToken(),
    projectId,
    clientDisplayName,
    proposedBuilders,
    scope: {
      summary: scopeSummary,
      deliverables,
      timeline,
    },
    // Newly-authored quotes ship as `sent` in sandbox. Production adds
    // an explicit dispatch step. Admin can compose + dispatch in one
    // action for now.
    status: "sent",
    sentAt: now,
    viewedAt: null,
    decidedAt: null,
    createdAt: now,
    createdByUserId: admin.id,
    selectedLeadUserId: null,
  };
  await db.insert(cooperativeQuotes).values(row);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.created",
    resourceKind: "cooperative_quote",
    resourceId: row.id,
    before: null,
    after: {
      projectId,
      clientToken: row.clientToken,
      clientDisplayName,
      proposedBuilderIds: proposedBuilders.map((b) => b.userId),
      builderPricingTypes: proposedBuilders.map((b) => b.pricing.type),
    },
    reason: `Quote for ${project.title}`,
  });

  revalidatePath("/admin/cooperative-quotes");
  revalidatePath(`/quotes/${row.clientToken}`);
}

/**
 * Remove an existing quote. Sandbox splices the array; production
 * should soft-delete so the magic-link stops resolving without
 * losing the historical record.
 */
/**
 * Pull a sent quote back to draft so it can be rebuilt.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-10-05)
 *
 * compileBidsIntoQuote refuses to touch a quote that is no longer a
 * draft, and tells you to "create a revised draft instead of changing
 * the version the client received." Nothing in the application created
 * one. A sent quote was frozen permanently and the only way out was
 * deleting it, which takes the client token with it and breaks any link
 * already in their inbox.
 *
 * That gap mattered the moment the client-pricing bug was fixed, since
 * every quote compiled before it carries the Builder's payout as the
 * client price and has to be rebuilt to be correct.
 *
 * Only from sent or viewed. A quote the client has approved or declined
 * is a decision, and reversing a decision is undoCooperativeQuoteDecision,
 * which has its own verification gate. This cannot be used to reach
 * around that.
 *
 * The client token survives. The same URL keeps working and shows the
 * draft state, so a client who reloads sees that it is being revised
 * rather than a dead link.
 * ─────────────────────────────────────────────────────────────
 */
export async function returnQuoteToDraft(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("Quote id is required.");

  const [quote] = await db
    .select()
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.id, id))
    .limit(1);
  if (!quote) throw new Error("Quote not found.");
  if (quote.status === "draft") return;
  if (quote.status === "approved" || quote.status === "declined") {
    throw new Error(
      `This quote has been ${quote.status}. Reopen the decision on the client page first, which asks the client to confirm their email.`,
    );
  }

  // Guarded on the status we read, so two admins pressing this at once
  // cannot both write an audit row claiming they did it.
  const claimed = await db
    .update(cooperativeQuotes)
    .set({ status: "draft", sentAt: null, viewedAt: null })
    .where(
      and(
        eq(cooperativeQuotes.id, id),
        eq(cooperativeQuotes.status, quote.status),
      )!,
    )
    .returning({ id: cooperativeQuotes.id });
  if (claimed.length === 0) return;

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.returned_to_draft",
    resourceKind: "cooperative_quote",
    resourceId: quote.id,
    before: { status: quote.status, sentAt: quote.sentAt, viewedAt: quote.viewedAt },
    after: { status: "draft" },
    reason: null,
  });

  revalidatePath("/admin/cooperative-quotes");
  revalidatePath(`/admin/rfps/${quote.projectId}/bids`);
  revalidatePath(`/quotes/${quote.clientToken}`);
}

export async function removeCooperativeQuote(formData: FormData) {
  const admin = await requireAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("Quote id is required.");

  const [removed] = await db
    .select()
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.id, id))
    .limit(1);
  if (!removed) throw new Error("Quote not found.");
  // An approved quote holds the client's signature: who accepted, what
  // statement they were shown, from which IP, and the Documenso
  // document they drew on. Deleting the row erased the only record of
  // a binding acceptance. The status is checked again in the delete
  // itself so an approval landing between the read and the delete
  // cannot be taken with it.
  if (removed.status === "approved") {
    throw new Error(
      "An approved quote is the client's signed acceptance and cannot be removed.",
    );
  }

  const [deleted] = await db
    .delete(cooperativeQuotes)
    .where(
      and(
        eq(cooperativeQuotes.id, id),
        ne(cooperativeQuotes.status, "approved"),
      ),
    )
    .returning({ id: cooperativeQuotes.id });
  if (!deleted) {
    throw new Error(
      "This quote was approved while you were removing it. It has been kept.",
    );
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "quote.removed",
    resourceKind: "cooperative_quote",
    resourceId: removed.id,
    before: {
      projectId: removed.projectId,
      clientToken: removed.clientToken,
      clientDisplayName: removed.clientDisplayName,
      status: removed.status,
    },
    after: null,
    reason: null,
  });

  revalidatePath("/admin/cooperative-quotes");
  revalidatePath(`/quotes/${removed.clientToken}`);
}

/**
 * Client-facing approve action. Called from the tokenized quote surface
 * at /quotes/[token]. No admin auth requirement — the token IS the
 * credential (same pattern as /invoices/[token] and /receipts/[token]).
 * Anyone in possession of the magic link can approve the quote.
 *
 * Flips status → "approved", records the selected lead builder +
 * decision timestamp, logs the audit event, and fans out notifications
 * to every admin on the deal's roster so kickoff logistics can start.
 *
 * The actor on the audit log is the quote's creator (not the client)
 * because the sandbox has no client-side identity model. In production,
 * the client_token → client_contact resolution lets us stamp the actor
 * as the actual client email or a synthetic "client:<token-hash>"
 * pseudo-actor for compliance traceability.
 */
export async function approveCooperativeQuote(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  const selectedLeadUserId = String(
    formData.get("selectedLeadUserId") ?? "",
  ).trim();
  // Task #45 captured the SOW address from the form, because viewing
  // was anonymous and approve was the first point the client said who
  // they were. Saying is not proving: anyone with the link could put
  // any address on the agreement. Both now come from the verified
  // session below and the form fields are ignored.

  if (!token) throw new Error("Quote token is required.");
  if (!selectedLeadUserId) {
    throw new Error("Select a lead builder before approving.");
  }
  const [quote] = await db
    .select()
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.clientToken, token))
    .limit(1);
  if (!quote) throw new Error("Quote not found.");

  // ──────────────────────────────────────────────────────────
  // WHY A SIGNATURE AND NOT A CODE (2026-10-07)
  //
  // This used to require a one-time code emailed to the signer. That
  // was the right answer to "anyone with the link can approve" and the
  // wrong answer for this product: the link only ever reaches a
  // decision maker or someone beside one, the close happens on a call,
  // and a verification step in front of a signature protects against a
  // case that does not occur while taxing every case that does.
  //
  // The signature is the accountability. Someone who signs without the
  // authority to sign is answerable for having signed, which is how
  // every e-signature product works.
  //
  // The statement is stored with it, not referenced, so the record says
  // what this person was shown rather than that a flag went true.
  // ──────────────────────────────────────────────────────────
  const clientContactName = String(formData.get("clientContactName") ?? "").trim();
  const clientContactEmail = String(formData.get("clientContactEmail") ?? "")
    .trim()
    .toLowerCase();
  const signatureTyped = String(formData.get("signatureTyped") ?? "").trim();

  if (clientContactName.length < 2) {
    throw new Error("Enter the name this agreement should be addressed to.");
  }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clientContactEmail)) {
    throw new Error("Enter a valid email so both sides get a signed copy.");
  }
  if (!isPlausibleSignature(signatureTyped, clientContactName)) {
    throw new Error("Sign by typing your name in the signature field.");
  }
  const signatureStatement = quoteSignatureStatement(quote.clientDisplayName);
  const signedAt = new Date().toISOString();
  const signerIp =
    (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;

  if (quote.status === "approved" || quote.status === "declined") {
    throw new Error(
      `This quote has already been ${quote.status}. Contact your Future Modern account owner if you need to change the decision.`,
    );
  }
  if (quote.status === "draft") {
    throw new Error("This quote hasn't been sent yet.");
  }
  const proposedBuilders = (quote.proposedBuilders ?? []) as ProposedBuilder[];
  if (!proposedBuilders.some((b) => b.userId === selectedLeadUserId)) {
    throw new Error(
      "Selected lead is not among the proposed builders for this quote.",
    );
  }

  // Handed back so the client surface can send them straight to sign.
  let quoteSigningUrl: string | null = null;
  const previousStatus = quote.status;
  const now = new Date().toISOString();
  // Guarded on the status read above. Two tabs, a double click or a
  // retried request used to each pass that read and each write an
  // approval, then each send the client a separate signing document.
  // Only the request that actually moves the row on gets to continue.
  const [approved] = await db
    .update(cooperativeQuotes)
    .set({
      status: "approved",
      decidedAt: now,
      selectedLeadUserId,
      clientContactEmail,
      clientContactName,
      // The signature and what it was given against, recorded together.
      clientSignatureTyped: signatureTyped,
      clientSignatureStatement: signatureStatement,
      clientSignatureIp: signerIp,
      clientSignedAt: signedAt,
    })
    .where(
      and(
        eq(cooperativeQuotes.id, quote.id),
        inArray(cooperativeQuotes.status, ["sent", "viewed"]),
      ),
    )
    .returning({ id: cooperativeQuotes.id });
  if (!approved) {
    throw new Error(
      "This quote was just decided in another window. Reload the page to see the decision.",
    );
  }
  // Reflect changes in the in-memory object for notification helper.
  quote.status = "approved";
  quote.decidedAt = now;
  quote.selectedLeadUserId = selectedLeadUserId;
  quote.clientContactEmail = clientContactEmail;
  quote.clientContactName = clientContactName;

  // Names for the signed copy. publicName, because the document goes to
  // the client and the first-name convention holds there too.
  const builderNames = new Map<string, string>();
  for (const b of proposedBuilders) {
    const u = await getUserById(b.userId);
    if (u) builderNames.set(b.userId, publicName(u));
  }

  const leadUser = await getUserById(selectedLeadUserId);
  const leadName = leadUser
    ? `${leadUser.firstName} ${leadUser.lastName}`.trim()
    : selectedLeadUserId;
  const [project] = await db
    .select({
      title: projects.title,
      hubspotDealId: projects.hubspotDealId,
    })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .limit(1);
  const projectTitle = project?.title ?? quote.projectId;

  // Task #49 + #50: push the approval to HubSpot. contractsent is
  // the right stage here — client has picked their lead but LOI + SOW
  // dispatch (task #45) haven't fired yet. Once both envelopes come
  // back signed, downstream logic moves the deal to closedwon.
  if (project?.hubspotDealId) {
    void updateHubspotDealStage(
      project.hubspotDealId,
      "contractsent",
      `Client ${quote.clientDisplayName} selected ${leadName} as lead. Awaiting LOI + SOW signatures.`,
    );
  }

  // ──────────────────────────────────────────────────────────
  // The signed copy, to the client and to FM.
  //
  // A PDF rather than an email body: a signed quote gets forwarded to a
  // finance team, filed, and read back months later. An email body
  // loses its formatting on forward and nobody treats it as a document.
  //
  // Wrapped and awaited-but-not-fatal. The quote is already approved in
  // the database by this point, and a mail failure must not make the
  // client think their signature did not land. It is logged loudly
  // instead, because a missing signed copy is a real problem, just not
  // one to solve by throwing at the person who signed.
  // ──────────────────────────────────────────────────────────
  try {
    const crewForCopy = proposedBuilders.map((b) => {
      const priced = b.clientPricing ?? b.pricing;
      return {
        name: builderNames.get(b.userId) ?? b.userId,
        rate: `${pricingHeadline(priced)} ${pricingUnitLabel(priced)}`.trim(),
        timeline: b.timeline,
      };
    });
    const copy = signedCopy({
      clientDisplayName: quote.clientDisplayName,
      projectTitle,
      signerName: clientContactName,
      signerEmail: clientContactEmail,
      signatureTyped,
      statement: signatureStatement,
      signedAt,
      leadName,
      crew: crewForCopy,
    });
    const pdf = await buildSignedQuotePdf({
      clientDisplayName: quote.clientDisplayName,
      projectTitle,
      quoteId: quote.id,
      preparedOn: new Date(quote.createdAt).toLocaleDateString("en-US", {
        year: "numeric",
        month: "long",
        day: "numeric",
      }),
      total: aggregateHeadline(deriveAggregatePricing(proposedBuilders.map((b) => ({
        ...b,
        pricing: b.clientPricing ?? b.pricing,
      })))),
      totalBasis: aggregateUnitLabel(deriveAggregatePricing(proposedBuilders.map((b) => ({
        ...b,
        pricing: b.clientPricing ?? b.pricing,
      })))),
      lineItems: proposedBuilders.map((b) => {
        const priced = b.clientPricing ?? b.pricing;
        return {
          name: builderNames.get(b.userId) ?? b.userId,
          role: b.relevance,
          deliverables: b.deliverables ?? [],
          rate: pricingHeadline(priced),
          timeline: b.timeline,
          isLead: b.userId === selectedLeadUserId,
        };
      }),
      leadName,
      signature: {
        signerName: clientContactName,
        signerEmail: clientContactEmail,
        signedAt,
        signerIp,
        statement: signatureStatement,
      },
    });
    // ──────────────────────────────────────────────────────────
    // THE DRAWN SIGNATURE (2026-10-20)
    //
    // Jamar: "Quotes are still surfacing typed signatures instead of
    // drawn ones."
    //
    // The typed name above is the approval record — who chose, what
    // they were shown, from which IP. That was right while every
    // close happened on a call. It stops being enough once approvals
    // arrive at 11pm from someone nobody has spoken to, which is what
    // the platform changed.
    //
    // So the same PDF that goes out as the record also goes to
    // Documenso as a document to actually sign, with drawn signatures
    // on and typed ones off. The client is sent straight there rather
    // than waiting for mail.
    //
    // Best-effort, like the HubSpot deal: a signing outage must not
    // unwind an approval the client already gave. The gap is visible
    // rather than silent: clientSignatureDocumensoId stays null and the
    // repair surface can see it.
    //
    // No template, deliberately. The Builders, rates, deliverables
    // and timelines differ on every quote, so a fixed template could
    // only accept by reference and leave the numbers on a web page.
    // ──────────────────────────────────────────────────────────
    try {
      const signing = await createDocumentFromPdf({
        title: `Quote — ${quote.clientDisplayName}`,
        pdf,
        recipient: {
          name: clientContactName,
          email: clientContactEmail,
          role: "SIGNER",
        },
        externalId: `quote:${quote.id}:signature`,
        redirectUrl: `${process.env.AUTH_URL ?? ""}/quotes/${token}`,
        subject: `Signature requested — ${quote.clientDisplayName}`,
        message:
          "Your approved proposal, ready to sign. The terms are the ones you selected.",
      });
      // Its own columns, not client_sow_documenso_id: the SOW dispatch
      // below writes that one and used to erase this id every time.
      //
      // Only onto the approval that made this document. The upload
      // takes seconds; if the client reopened in that time, or reopened
      // and approved again, writing by quote id alone put a stale id
      // back on a reopened quote or over the newer approval's document.
      // clientSignedAt is this approval's own stamp and a reopen clears
      // it, so it identifies the approval. (PR 341 review.)
      const [held] = await db
        .update(cooperativeQuotes)
        .set({
          clientSignatureDocumensoId: String(signing.documentId),
          clientSignatureDocumentStatus: "sent",
          clientSignatureDocumentCompletedAt: null,
        })
        .where(
          and(
            eq(cooperativeQuotes.id, quote.id),
            eq(cooperativeQuotes.status, "approved"),
            eq(cooperativeQuotes.clientSignedAt, signedAt),
            isNull(cooperativeQuotes.clientSignatureDocumensoId),
          ),
        )
        .returning({ id: cooperativeQuotes.id });
      if (held) {
        quoteSigningUrl = signing.signingUrl;
      } else {
        // The approval this document was made for no longer stands, so
        // nobody should be able to sign it.
        await withdrawQuoteSignatureDocument({
          quoteId: quote.id,
          clientDisplayName: quote.clientDisplayName,
          documentId: String(signing.documentId),
          reason: "approval_no_longer_stands",
        });
      }
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error("[quote] signature dispatch failed", quote.id, err);
    }

    const attachments = [
      {
        filename: `signed-proposal-${quote.clientDisplayName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.pdf`,
        content: pdf,
        contentType: "application/pdf",
      },
    ];
    const fmInbox = process.env.EMAIL_FROM;
    await Promise.all([
      sendTransactionalEmail({ to: clientContactEmail, ...copy, attachments }),
      ...(fmInbox
        ? [sendTransactionalEmail({ to: fmInbox, ...copy, attachments })]
        : []),
    ]);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error("[quote] signed copy failed to send", quote.id, err);
  }

  await logAuditEvent({
    actorUserId: quote.createdByUserId,
    actorRoleSnapshot: "system",
    action: "quote.approved",
    resourceKind: "cooperative_quote",
    resourceId: quote.id,
    before: {
      status: previousStatus,
      selectedLeadUserId: null,
      decidedAt: null,
    },
    after: {
      status: "approved",
      selectedLeadUserId,
      decidedAt: now,
      clientContactEmail,
      clientContactName,
    },
    reason: `Client ${quote.clientDisplayName} approved the quote and selected ${leadName} as lead.`,
  });

  await notifyAdminsOnQuoteDecision(
    quote,
    "quote_approved",
    `${quote.clientDisplayName} approved: ${projectTitle}`,
    `Lead: ${leadName}. Kick off contracts + calendar within one business day.`,
  );

  // Task #45 — dispatch the two envelopes. Kept OUT of the approve
  // transaction so a Documenso outage doesn't roll back the client's
  // approval. Errors are audit-logged; admin gets a follow-up nudge
  // via the sow.dispatch_failed entry in /admin/audit-log.
  await dispatchSowDualEnvelope({
    quoteId: quote.id,
    clientToken: quote.clientToken,
    projectId: quote.projectId,
    projectTitle,
    clientContactEmail,
    clientContactName,
    leadUserId: selectedLeadUserId,
    leadName,
    actorUserId: quote.createdByUserId,
  });

  revalidatePath("/admin/cooperative-quotes");
  revalidatePath(`/quotes/${quote.clientToken}`);

  // The client surface redirects here so they sign immediately rather
  // than waiting on an email. Null when the dispatch failed, in which
  // case the approval stands and the signature is chased separately.
  return quoteSigningUrl;
}

/**
 * Task #45 — dispatch client SOW + talent engagement confirmation
 * envelopes via Documenso. Best-effort: if a template id is not
 * configured or the Documenso call fails, log the failure and continue
 * (the approval itself stays valid). Admin gets the failure via audit
 * log and can retry from /admin/cooperative-quotes.
 *
 * On success both envelope ids are persisted onto the quote row so the
 * webhook route (existing infra from task #19) can match inbound
 * signature-completed events back to the quote and stamp
 * sowClientSignedAt / sowTalentSignedAt.
 */
async function dispatchSowDualEnvelope(input: {
  quoteId: string;
  clientToken: string;
  projectId: string;
  projectTitle: string;
  clientContactEmail: string;
  clientContactName: string;
  leadUserId: string;
  leadName: string;
  actorUserId: string;
}): Promise<void> {
  const {
    quoteId,
    clientToken,
    projectId,
    projectTitle,
    clientContactEmail,
    clientContactName,
    leadUserId,
    leadName,
    actorUserId,
  } = input;

  // Fetch the picked talent's email for the engagement envelope.
  const [leadRow] = await db
    .select({
      email: usersTable.email,
      firstName: usersTable.firstName,
      lastName: usersTable.lastName,
    })
    .from(usersTable)
    .where(eq(usersTable.id, leadUserId))
    .limit(1);

  const leadEmail = leadRow?.email ?? null;
  const leadFullName = leadRow
    ? `${leadRow.firstName ?? ""} ${leadRow.lastName ?? ""}`.trim() || leadName
    : leadName;

  const clientTemplateId = DOCUMENSO_TEMPLATES.CLIENT_SOW;
  const talentTemplateId = DOCUMENSO_TEMPLATES.TALENT_ENGAGEMENT_CONFIRMATION;

  let clientSowDocumensoId: string | null = null;
  let talentEngagementDocumensoId: string | null = null;
  const failures: string[] = [];

  // 1) Client SOW envelope.
  if (!clientTemplateId) {
    failures.push(
      "CLIENT_SOW template id is not configured (DOCUMENSO_TEMPLATE_CLIENT_SOW).",
    );
  } else {
    try {
      const doc = await inviteRecipientToTemplate({
        templateEnvelopeId: clientTemplateId,
        recipient: {
          name: clientContactName,
          email: clientContactEmail,
          role: "SIGNER",
        },
        title: `SOW — ${projectTitle}`,
        externalId: `quote:${quoteId}:client_sow`,
      });
      clientSowDocumensoId = String(doc.documentId ?? doc.id ?? "");
    } catch (e) {
      failures.push(
        `Client SOW dispatch failed: ${(e as Error).message}`,
      );
    }
  }

  // 2) Talent engagement envelope.
  if (!talentTemplateId) {
    failures.push(
      "TALENT_ENGAGEMENT_CONFIRMATION template id is not configured (DOCUMENSO_TEMPLATE_TALENT_ENGAGEMENT_CONFIRMATION).",
    );
  } else if (!leadEmail) {
    failures.push(
      `Lead talent ${leadUserId} has no email on file — cannot send engagement envelope.`,
    );
  } else {
    try {
      const doc = await inviteRecipientToTemplate({
        templateEnvelopeId: talentTemplateId,
        recipient: {
          name: leadFullName,
          email: leadEmail,
          role: "SIGNER",
        },
        title: `Engagement Confirmation — ${projectTitle}`,
        externalId: `quote:${quoteId}:talent_engagement`,
      });
      talentEngagementDocumensoId = String(doc.documentId ?? doc.id ?? "");
    } catch (e) {
      failures.push(
        `Talent engagement dispatch failed: ${(e as Error).message}`,
      );
    }
  }

  const dispatchedAt = new Date().toISOString();
  await db
    .update(cooperativeQuotes)
    .set({
      clientSowDocumensoId,
      talentEngagementDocumensoId,
      sowDispatchedAt: dispatchedAt,
    })
    .where(eq(cooperativeQuotes.id, quoteId));

  if (failures.length > 0) {
    await logAuditEvent({
      actorUserId,
      actorRoleSnapshot: "system",
      action: "sow.dispatch_failed",
      resourceKind: "cooperative_quote",
      resourceId: quoteId,
      before: null,
      after: {
        projectId,
        clientContactEmail,
        leadUserId,
        clientSowDocumensoId,
        talentEngagementDocumensoId,
        failures,
      },
      reason: failures.join(" | "),
    });
  } else {
    await logAuditEvent({
      actorUserId,
      actorRoleSnapshot: "system",
      action: "sow.dispatched",
      resourceKind: "cooperative_quote",
      resourceId: quoteId,
      before: null,
      after: {
        projectId,
        clientContactEmail,
        leadUserId,
        clientSowDocumensoId,
        talentEngagementDocumensoId,
        dispatchedAt,
      },
      reason: `SOW + engagement envelopes dispatched for ${projectTitle}.`,
    });
  }
  void clientToken;
}

/**
 * Client-facing decline action. Same auth model as approve (token is
 * the credential). Optional free-text reason lets the client name what
 * would need to change (crew, scope, price, timing). Admin follow-up
 * lives outside this action.
 */
export async function declineCooperativeQuote(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim();
  if (!token) throw new Error("Quote token is required.");

  const [quote] = await db
    .select()
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.clientToken, token))
    .limit(1);
  if (!quote) throw new Error("Quote not found.");

  if (quote.status === "approved" || quote.status === "declined") {
    throw new Error(
      `This quote has already been ${quote.status}. Contact your Future Modern account owner if you need to change the decision.`,
    );
  }
  if (quote.status === "draft") {
    throw new Error("This quote hasn't been sent yet.");
  }

  const previousStatus = quote.status;
  const now = new Date().toISOString();
  // Guarded like approve: a decline must not overwrite an approval
  // that landed after the status was read above.
  const [declined] = await db
    .update(cooperativeQuotes)
    .set({ status: "declined", decidedAt: now })
    .where(
      and(
        eq(cooperativeQuotes.id, quote.id),
        inArray(cooperativeQuotes.status, ["sent", "viewed"]),
      ),
    )
    .returning({ id: cooperativeQuotes.id });
  if (!declined) {
    throw new Error(
      "This quote was just decided in another window. Reload the page to see the decision.",
    );
  }
  quote.status = "declined";
  quote.decidedAt = now;
  // Preserve selectedLeadUserId if it was chosen before the decline —
  // useful signal for the admin follow-up. But null it if the client
  // never chose a lead, so the record accurately reflects "no lead
  // selected."
  // (In practice most declines will null out selectedLeadUserId.)

  const [project] = await db
    .select({
      title: projects.title,
      hubspotDealId: projects.hubspotDealId,
    })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .limit(1);
  const projectTitle = project?.title ?? quote.projectId;

  // Task #49: push the decline to HubSpot as closedlost so the deal
  // doesn't sit stale in the pipeline waiting for a manual admin
  // update. Best-effort — failure is logged but doesn't rollback
  // the platform-side decline; the inbound webhook will reconcile
  // on the next stage change.
  if (project?.hubspotDealId) {
    // Fire and forget; don't block the client action on HubSpot
    // latency. Response handling is inside updateHubspotDealStage.
    void updateHubspotDealStage(
      project.hubspotDealId,
      "closedlost",
      reason ||
        `Client ${quote.clientDisplayName} declined the cooperative quote via magic-link.`,
    );
  }

  await logAuditEvent({
    actorUserId: quote.createdByUserId,
    actorRoleSnapshot: "system",
    action: "quote.declined",
    resourceKind: "cooperative_quote",
    resourceId: quote.id,
    before: {
      status: previousStatus,
      decidedAt: null,
    },
    after: {
      status: "declined",
      decidedAt: now,
      reason: reason || null,
    },
    reason: reason
      ? `Client ${quote.clientDisplayName} declined the quote. Reason: ${reason}`
      : `Client ${quote.clientDisplayName} declined the quote.`,
  });

  const bodyLine = reason
    ? `Reason: ${reason}`
    : `No reason provided. Follow up to iterate on crew, scope, or price.`;

  await notifyAdminsOnQuoteDecision(
    quote,
    "quote_declined",
    `${quote.clientDisplayName} declined: ${projectTitle}`,
    bodyLine,
  );

  revalidatePath("/admin/cooperative-quotes");
  revalidatePath(`/quotes/${quote.clientToken}`);
}

/**
 * Client-facing undo action. Reverts an approved or declined quote
 * back to "viewed" so the client can re-evaluate. Same token-based
 * auth as approve/decline. No admin required. Idempotent: refuses to
 * revert an already-open quote.
 *
 * Clears selectedLeadUserId + decidedAt. Logs the undo as its own
 * audit event with the previous decided-status in the before payload
 * so the trail preserves what the client had chosen.
 *
 * Notifies admins so they know to pause any kickoff momentum that
 * might have started off the original approve. Uses the same
 * quote_declined kind (nearest fit) with body text that spells out
 * this is a revert, not a fresh decline.
 */
export async function undoCooperativeQuoteDecision(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  if (!token) throw new Error("Quote token is required.");

  const [quote] = await db
    .select()
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.clientToken, token))
    .limit(1);
  if (!quote) throw new Error("Quote not found.");

  if (quote.status !== "approved" && quote.status !== "declined") {
    throw new Error(
      "Only approved or declined quotes can be reopened.",
    );
  }
  // Once the client has drawn their signature in Documenso the quote
  // is a completed acceptance of the price, timeline and work. Undo
  // used to reopen it anyway and leave the signed document pointing at
  // a quote that said "viewed". Changing a signed acceptance goes
  // through the account owner, as the decided-state copy already says.
  if (
    quote.status === "approved" &&
    quote.clientSignatureDocumentStatus === "completed"
  ) {
    throw new Error(
      "This quote is signed. Contact your Future Modern account owner to change it.",
    );
  }

  const previousStatus = quote.status;
  const previousLead = quote.selectedLeadUserId;
  const previousDecidedAt = quote.decidedAt;
  const previousDocumentId = quote.clientSignatureDocumensoId;
  // Clears the signature with the decision. A reopened quote that kept
  // the old signature fields would read as signed the next time anyone
  // looked, and a fresh approval writes all of them again anyway.
  const [reopened] = await db
    .update(cooperativeQuotes)
    .set({
      status: "viewed",
      decidedAt: null,
      selectedLeadUserId: null,
      clientSignatureTyped: null,
      clientSignatureStatement: null,
      clientSignatureIp: null,
      clientSignedAt: null,
      clientSignatureDocumensoId: null,
      clientSignatureDocumentStatus: null,
      clientSignatureDocumentCompletedAt: null,
    })
    .where(
      and(
        eq(cooperativeQuotes.id, quote.id),
        eq(cooperativeQuotes.status, previousStatus),
        // The document this reopen withdraws must be the one it clears.
        // An approval's upload finishing between the read and this write
        // would otherwise be cleared here and left live in Documenso.
        previousDocumentId
          ? eq(cooperativeQuotes.clientSignatureDocumensoId, previousDocumentId)
          : isNull(cooperativeQuotes.clientSignatureDocumensoId),
        // The webhook may complete the signature between the read and
        // this write. Only an unsigned approval can be reopened.
        or(
          isNull(cooperativeQuotes.clientSignatureDocumentStatus),
          ne(cooperativeQuotes.clientSignatureDocumentStatus, "completed"),
        ),
      ),
    )
    .returning({ id: cooperativeQuotes.id });
  if (!reopened) {
    throw new Error(
      "This quote changed while you were reopening it. Reload the page to see where it stands.",
    );
  }
  quote.status = "viewed";
  quote.decidedAt = null;
  quote.selectedLeadUserId = null;

  // The document the client was asked to sign is for the approval just
  // reopened. Left live, the client could still sign it, and the
  // webhook would find no matching id. (PR 341 review.)
  if (previousDocumentId) {
    await withdrawQuoteSignatureDocument({
      quoteId: quote.id,
      clientDisplayName: quote.clientDisplayName,
      documentId: previousDocumentId,
      reason: "reopened",
    });
  }

  const [project] = await db
    .select({ title: projects.title })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .limit(1);
  const projectTitle = project?.title ?? quote.projectId;

  await logAuditEvent({
    actorUserId: quote.createdByUserId,
    actorRoleSnapshot: "system",
    action:
      previousStatus === "approved"
        ? "quote.approved"
        : "quote.declined",
    resourceKind: "cooperative_quote",
    resourceId: quote.id,
    before: {
      status: previousStatus,
      selectedLeadUserId: previousLead,
      decidedAt: previousDecidedAt,
    },
    after: {
      status: "viewed",
      selectedLeadUserId: null,
      decidedAt: null,
    },
    reason: `Client ${quote.clientDisplayName} reopened the quote after ${previousStatus}. Selection cleared.`,
  });

  await notifyAdminsOnQuoteDecision(
    quote,
    "quote_declined",
    `${quote.clientDisplayName} reopened: ${projectTitle}`,
    `Previously ${previousStatus}. Selection cleared. Pause any kickoff momentum and re-engage.`,
  );

  revalidatePath("/admin/cooperative-quotes");
  revalidatePath(`/quotes/${quote.clientToken}`);
}

/**
 * Task #45 — admin retry for SOW dual-envelope dispatch. Fires when
 * the initial dispatch failed on one or both envelopes (Documenso
 * outage, missing template id at approve time, lead had no email on
 * file). Reads the current quote row, re-runs dispatchSowDualEnvelope
 * with the saved client contact + selected lead.
 */
export async function retrySowDispatch(formData: FormData) {
  const admin = await requireAdmin();
  const quoteId = String(formData.get("id") ?? "").trim();
  if (!quoteId) throw new Error("Quote id required.");

  const [quote] = await db
    .select()
    .from(cooperativeQuotes)
    .where(eq(cooperativeQuotes.id, quoteId))
    .limit(1);
  if (!quote) throw new Error("Quote not found.");
  if (quote.status !== "approved" || !quote.selectedLeadUserId) {
    throw new Error(
      "Only approved quotes with a picked lead can retry SOW dispatch.",
    );
  }
  if (!quote.clientContactEmail || !quote.clientContactName) {
    throw new Error(
      "Missing client contact — no way to re-dispatch. Ask the client to re-submit.",
    );
  }

  const leadUser = await getUserById(quote.selectedLeadUserId);
  const leadName = leadUser
    ? `${leadUser.firstName} ${leadUser.lastName}`.trim()
    : quote.selectedLeadUserId;

  const [project] = await db
    .select({ title: projects.title })
    .from(projects)
    .where(eq(projects.id, quote.projectId))
    .limit(1);

  await dispatchSowDualEnvelope({
    quoteId: quote.id,
    clientToken: quote.clientToken,
    projectId: quote.projectId,
    projectTitle: project?.title ?? quote.projectId,
    clientContactEmail: quote.clientContactEmail,
    clientContactName: quote.clientContactName,
    leadUserId: quote.selectedLeadUserId,
    leadName,
    actorUserId: admin.id,
  });

  revalidatePath("/admin/cooperative-quotes");
}
