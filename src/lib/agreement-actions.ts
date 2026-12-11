/**
 * Signed-agreements admin actions.
 *
 * Compose + edit + remove entries in the paperwork registry at
 * /admin/agreements. Reads and writes the live agreements table;
 * production persists to the Drizzle `agreements` table (see
 * src/db/schema.ts).
 *
 * Design posture:
 *   - One row = one signature event. Re-signing a revised covenant
 *     creates a new row rather than overwriting — the old row is the
 *     historical record.
 *   - Every mutation writes to the audit log with an `agreement.*`
 *     verb. Retention is at least 12 months and 7 years for the
 *     financial-adjacent subset (LOI / seller_agreement) so the trail
 *     survives audits.
 *   - Storage URL is a pointer, not a blob. Actual artifacts live at
 *     the provider (Adobe Sign / DocuSign) or under
 *     `Future Modern/deliverables/legal/signed-agreements/` in the
 *     repo. The registry answers "who signed what, when"; the
 *     artifact resolves "what did they sign, exactly."
 *   - Validation is defensive but not draconian — Adobe Sign
 *     provider entries need an externalRef, manual entries need
 *     either storageUrl or notes explaining why not, other
 *     combinations are allowed with an informational message on the
 *     admin surface (not a hard block).
 */
"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { randomUUID } from "crypto";
import { requireAdmin } from "@/lib/auth-stub";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { agreements as agreementsTable } from "@/db/schema";
import { agreementReader } from "@/lib/readers";
import { getUserById } from "@/lib/readers/users";
import { logAuditEvent, snapshotActorRole } from "@/lib/writers/audit-log";
import {
  publicName,
  type Agreement,
  type AgreementProvider,
  type AgreementType,
} from "@/lib/types";
import {
  DOCUMENSO_TEMPLATES,
  DocumensoError,
  generateDocumentFromTemplate,
  getTemplate,
  inviteRecipientToTemplate,
  sendDocument,
  type DocumensoRecipient,
} from "@/lib/documenso";
import { upsertCounterparty } from "@/lib/writers/counterparties";
import { adminSenderName, countersignerEmail } from "@/lib/countersigner";

// Local guards mirror the union — allows the parser to fail loudly
// on typos in FormData string values without pulling in a full zod
// dependency for a handful of narrow enums.
const AGREEMENT_TYPES: readonly AgreementType[] = [
  "talent_data",
  "membership_covenant",
  "loi",
  "seller_agreement",
  "contributor_agreement",
  "other",
] as const;

const AGREEMENT_PROVIDERS: readonly AgreementProvider[] = [
  "adobesign",
  "docusign",
  "documenso",
  "manual",
  "in_app",
  "other",
] as const;

function isAgreementType(raw: string): raw is AgreementType {
  return (AGREEMENT_TYPES as readonly string[]).includes(raw);
}

function isAgreementProvider(raw: string): raw is AgreementProvider {
  return (AGREEMENT_PROVIDERS as readonly string[]).includes(raw);
}

function newAgreementId(): string {
  return `agreement_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}

/**
 * Parse an ISO date-time string; accept either a full ISO 8601 or a
 * bare YYYY-MM-DD (interpreted as 00:00 UTC). Rejects anything else
 * so the registry never accepts a garbage timestamp.
 */
function parseSignedAt(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Signed-at date is required.");
  // Bare YYYY-MM-DD → normalize to 00:00 UTC ISO.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return `${trimmed}T00:00:00Z`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(
      "Signed-at must be a valid date (YYYY-MM-DD or ISO 8601 datetime).",
    );
  }
  return parsed.toISOString();
}

/**
 * Author a new agreement row. All fields except externalRef,
 * storageUrl, and notes are required. Validates user + provider +
 * type against the seeded roster and the AgreementType/Provider
 * unions.
 */
export async function createAgreement(formData: FormData): Promise<void> {
  const admin = await requireAdmin();

  const userId = String(formData.get("userId") ?? "").trim();
  const agreementTypeRaw = String(formData.get("agreementType") ?? "").trim();
  const version = String(formData.get("version") ?? "").trim();
  const signedAtRaw = String(formData.get("signedAt") ?? "").trim();
  const providerRaw = String(formData.get("provider") ?? "").trim();
  const externalRef = String(formData.get("externalRef") ?? "").trim() || null;
  const storageUrl = String(formData.get("storageUrl") ?? "").trim() || null;
  const notes = String(formData.get("notes") ?? "").trim() || null;

  if (!userId) throw new Error("Pick a user for this agreement.");
  const user = await getUserById(userId);
  if (!user) throw new Error(`Unknown user: ${userId}`);

  if (!isAgreementType(agreementTypeRaw)) {
    throw new Error(
      `Unknown agreement type "${agreementTypeRaw}". Allowed: ${AGREEMENT_TYPES.join(", ")}`,
    );
  }
  const agreementType = agreementTypeRaw;

  if (!version) throw new Error("Version is required (e.g. \"1.0\", \"2026-04\").");

  const signedAt = parseSignedAt(signedAtRaw);

  if (!isAgreementProvider(providerRaw)) {
    throw new Error(
      `Unknown provider "${providerRaw}". Allowed: ${AGREEMENT_PROVIDERS.join(", ")}`,
    );
  }
  const provider = providerRaw;

  // Soft validation: provider-native entries should carry an
  // externalRef; manual entries should carry a storageUrl or a note.
  // Neither is a hard block — historical entries may have gaps —
  // but the admin surface should render an inline warning.
  // (Warnings are surfaced by /admin/agreements, not thrown here.)

  const now = new Date().toISOString();
  const row: Agreement = {
    id: newAgreementId(),
    userId,
    counterpartyId: null,
    agreementType,
    version,
    signedAt,
    provider,
    externalRef,
    storageUrl,
    notes,
    // Manual createAgreement path doesn't touch Documenso — signature
    // tracking columns stay null. Rows created via the Documenso
    // webhook (task #19) will populate these.
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdBy: admin.id,
    createdAt: now,
    updatedAt: now,
  };
  // Writer swap 2026-08-28: was in-memory, so a signed LOI recorded
  // by an admin disappeared before the renewal checker ever saw it.
  await db.insert(agreementsTable).values(row);

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "agreement.created",
    resourceKind: "agreement",
    resourceId: row.id,
    before: null,
    after: {
      userId,
      agreementType,
      version,
      signedAt,
      provider,
      externalRef,
      storageUrl,
    },
    reason: `Logged ${agreementType} v${version} for ${user.firstName} ${user.lastName ?? ""}`.trim(),
  });

  revalidatePath("/admin/agreements");
  revalidatePath(`/admin/members/${userId}`);
}

/**
 * Update a subset of fields on an existing row. Intentionally
 * narrow: userId, agreementType, and signedAt are IMMUTABLE — if
 * any of those are wrong, remove the row and create a new one so
 * the audit trail stays honest. Only version, provider, externalRef,
 * storageUrl, and notes are editable.
 */
export async function updateAgreement(formData: FormData): Promise<void> {
  const admin = await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  if (!id) throw new Error("Agreement id is required.");

  const row = await agreementReader.byId(id);
  if (!row) throw new Error("Agreement not found.");

  const before = {
    version: row.version,
    provider: row.provider,
    externalRef: row.externalRef,
    storageUrl: row.storageUrl,
    notes: row.notes,
  };

  const version = String(formData.get("version") ?? row.version).trim();
  const providerRaw = String(formData.get("provider") ?? row.provider).trim();
  const externalRef = String(formData.get("externalRef") ?? "").trim() || null;
  const storageUrl = String(formData.get("storageUrl") ?? "").trim() || null;
  const notes = String(formData.get("notes") ?? "").trim() || null;

  if (!version) throw new Error("Version cannot be empty.");
  if (!isAgreementProvider(providerRaw)) {
    throw new Error(`Unknown provider "${providerRaw}".`);
  }

  row.version = version;
  row.provider = providerRaw;
  row.externalRef = externalRef;
  row.storageUrl = storageUrl;
  row.notes = notes;
  row.updatedAt = new Date().toISOString();

  await db
    .update(agreementsTable)
    .set({
      version,
      provider: providerRaw,
      externalRef,
      storageUrl,
      notes,
      updatedAt: row.updatedAt,
    })
    .where(eq(agreementsTable.id, id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "agreement.updated",
    resourceKind: "agreement",
    resourceId: row.id,
    before,
    after: {
      version: row.version,
      provider: row.provider,
      externalRef: row.externalRef,
      storageUrl: row.storageUrl,
      notes: row.notes,
    },
    reason: null,
  });

  revalidatePath("/admin/agreements");
  revalidatePath(`/admin/members/${row.userId}`);
}

/**
 * Remove a row. Sandbox splices the array; production should
 * soft-delete instead so gate helpers can distinguish "was signed,
 * then repudiated" from "never signed." That distinction matters
 * for compliance disputes and OG-holder reconciliation.
 */
export async function removeAgreement(formData: FormData): Promise<void> {
  const admin = await requireAdmin();

  const id = String(formData.get("id") ?? "").trim();
  const reason = String(formData.get("reason") ?? "").trim() || null;
  if (!id) throw new Error("Agreement id is required.");

  const removed = await agreementReader.byId(id);
  if (!removed) throw new Error("Agreement not found.");
  // An executed SOW is filed from its contract and is the record of
  // what the client signed. The registry offers no Remove for it, and
  // this refuses it, so the hidden button is not a hole (PR 5).
  if (removed.agreementType === "sow") {
    throw new Error("A filed statement of work is the record of what was signed, so it cannot be removed.");
  }
  await db.delete(agreementsTable).where(eq(agreementsTable.id, id));

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "agreement.removed",
    resourceKind: "agreement",
    resourceId: removed.id,
    before: {
      userId: removed.userId,
      agreementType: removed.agreementType,
      version: removed.version,
      signedAt: removed.signedAt,
      provider: removed.provider,
      externalRef: removed.externalRef,
      storageUrl: removed.storageUrl,
    },
    after: null,
    reason,
  });

  revalidatePath("/admin/agreements");
  revalidatePath(`/admin/members/${removed.userId}`);
}

// ────────────────────────────────────────────────────────────────
//  Documenso — Send Talent Partner LOI for signature
// ────────────────────────────────────────────────────────────────

/**
 * Dispatch the Talent Partner Letter of Intent through Documenso for
 * signature. This does NOT create an Agreement row yet — the row is
 * inserted by the webhook handler (task #19) on envelope.completed,
 * with signedAt populated from the actual completion time.
 *
 * FormData:
 *   - userId          FM user id of the invitee (required)
 *   - recipientEmail  optional override — defaults to the user's
 *                     account email
 *
 * Failure surfaces:
 *   - Missing DOCUMENSO_TEMPLATE_TALENT_PARTNER_LOI env var → hard
 *     error, admin should populate it in Dokploy.
 *   - Documenso 4xx/5xx → surfaced verbatim so the admin can debug
 *     on the sign.afuturemodern.com side.
 */
export async function sendLoiForSignature(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();

  const userId = String(formData.get("userId") ?? "").trim();
  const overrideEmail =
    String(formData.get("recipientEmail") ?? "").trim() || null;
  if (!userId) throw new Error("Pick a user to send the LOI to.");

  const user = await getUserById(userId);
  if (!user) throw new Error(`Unknown user: ${userId}`);

  const recipientEmail = overrideEmail ?? user.email;
  if (!recipientEmail) {
    throw new Error(
      `No email on file for ${publicName(user)}. Supply recipientEmail on the form to route this envelope.`,
    );
  }
  const recipientName = publicName(user);

  let envelopeId: string;
  try {
    // externalId is the correlation string the webhook route parses to
    // route the completion event back to the right FM resource. Format:
    //   agreement:<agreementType>:<userId>
    // The webhook handler splits on ":" to recreate the auto-Agreement
    // insert path that previously depended on Documenso passing metadata
    // through (which /api/v2/template/use doesn't support).
    const envelope = await inviteRecipientToTemplate({
      templateEnvelopeId: DOCUMENSO_TEMPLATES.TALENT_PARTNER_LOI,
      recipient: {
        email: recipientEmail,
        name: recipientName,
        role: "SIGNER",
      },
      title: `Talent Partner Letter of Intent — ${recipientName}`,
      externalId: `agreement:loi:${userId}`,
    });
    // v1 responses return `documentId` from generate-document; the shim
    // exposes both `documentId` and `id` on DocumensoDocument. Prefer
    // documentId; fall back to id for any legacy path.
    envelopeId = String(envelope.documentId ?? envelope.id ?? "");
    if (!envelopeId) {
      throw new DocumensoError(
        "Documenso returned no document id from generate-document. The send may not have completed.",
        500,
        null,
      );
    }
  } catch (err) {
    if (err instanceof DocumensoError) {
      throw new Error(
        `Documenso rejected the envelope: ${err.message} (HTTP ${err.status}). ` +
          `Check DOCUMENSO_TEMPLATE_TALENT_PARTNER_LOI is set and the template exists on sign.afuturemodern.com.`,
      );
    }
    throw err;
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "document.signature_requested",
    resourceKind: "agreement",
    // Envelope id doubles as the resource id until an Agreement row
    // exists — the webhook handler stitches the two together when it
    // creates the row on completion.
    resourceId: envelopeId,
    before: null,
    after: {
      documensoEnvelopeId: envelopeId,
      signatureStatus: "sent",
      agreementType: "loi",
      userId,
      recipientEmail,
    },
    reason: `Talent Partner LOI sent to ${recipientName} <${recipientEmail}> via Documenso.`,
  });

  revalidatePath("/admin/agreements");
  revalidatePath(`/admin/members/${userId}`);
}

// ────────────────────────────────────────────────────────────────
//  Documenso — Send Mutual NCNDA for signature
// ────────────────────────────────────────────────────────────────

/**
 * Dispatch the FM Mutual NCNDA (bilateral or multi-party variant)
 * through Documenso for signature.
 *
 * Unlike sendLoiForSignature, NCNDAs typically go to prospects/clients
 * who are NOT yet FM users, so this action takes raw name + email +
 * company fields per counterparty rather than resolving against
 * MOCK_USERS.
 *
 * FormData:
 *   - variant             "bilateral" or "multi" (required)
 *   - name_1 / email_1    counterparty 1 (required)
 *   - company_1           counterparty 1 company (optional, appended to name)
 *   - name_2 / email_2    counterparty 2 (multi only, optional)
 *   - name_3 / email_3    counterparty 3 (multi only, optional)
 *
 * Bilateral routes to DOCUMENSO_TEMPLATE_MUTUAL_NCNDA; multi routes
 * to DOCUMENSO_TEMPLATE_MUTUAL_NCNDA_MULTI. No Agreement row is created
 * at send time; the webhook handler (task #19) creates one on completion.
 */
export async function sendNcndaForSignature(
  formData: FormData,
): Promise<void> {
  const admin = await requireAdmin();

  const variantRaw = String(formData.get("variant") ?? "").trim();
  if (variantRaw !== "bilateral" && variantRaw !== "multi") {
    throw new Error(
      `Unknown NCNDA variant "${variantRaw}". Use "bilateral" or "multi".`,
    );
  }
  const variant = variantRaw as "bilateral" | "multi";
  const templateId =
    variant === "bilateral"
      ? DOCUMENSO_TEMPLATES.MUTUAL_NCNDA
      : DOCUMENSO_TEMPLATES.MUTUAL_NCNDA_MULTI;
  const envVarName =
    variant === "bilateral"
      ? "DOCUMENSO_TEMPLATE_MUTUAL_NCNDA"
      : "DOCUMENSO_TEMPLATE_MUTUAL_NCNDA_MULTI";

  // Collect up to 3 recipients from the form. Counterparty 1 is
  // required in both variants; counterparties 2 and 3 are additional
  // slots that only apply to the multi variant.
  type RawCounterparty = { name: string; email: string; company: string };
  const raw: RawCounterparty[] = [];
  const maxSlots = variant === "bilateral" ? 1 : 3;
  for (let i = 1; i <= maxSlots; i++) {
    const name = String(formData.get(`name_${i}`) ?? "").trim();
    const email = String(formData.get(`email_${i}`) ?? "").trim();
    const company = String(formData.get(`company_${i}`) ?? "").trim();
    if (!name && !email && !company) continue;
    if (!name || !email) {
      throw new Error(
        `Counterparty ${i} needs both name and email (or leave all three fields blank).`,
      );
    }
    raw.push({ name, email, company });
  }
  if (raw.length === 0) {
    throw new Error("Add at least one counterparty before sending.");
  }

  // ── Countersign-first ────────────────────────────────────────
  //
  // Jamar: "I also want the NCNDA to go out with me signing first like
  // the agreements."
  //
  // Same shape as the LOI invite flow in invite-actions: FM takes the
  // first placeholder slot, the counterparties take the rest, the
  // envelope is activated with Documenso's own emails suppressed, and
  // the admin is redirected straight into their signing URL. The
  // counterparty then opens a document FM has already signed rather
  // than being asked to go first.
  //
  // The template therefore needs one more placeholder recipient than
  // it did before. That is a Documenso-side change, and the error
  // below says so plainly rather than failing with a shape mismatch.
  const template = await getTemplate(templateId);
  const placeholders = template.Recipient ?? [];
  const needed = raw.length + 1;
  if (placeholders.length < needed) {
    throw new Error(
      `NCNDA template ${templateId} has ${placeholders.length} placeholder recipient(s) but this send needs ${needed}: one for the FM countersigner plus ${raw.length} counterpart${raw.length === 1 ? "y" : "ies"}. Add the missing slot in Documenso before sending.`,
    );
  }

  const fmSignerEmail = countersignerEmail(admin);
  const fmSignerName = adminSenderName(admin);

  // Slot 0 is FM. Slots 1..n are the counterparties, in form order.
  const recipients = placeholders
    .slice(0, needed)
    .map((slot, idx) =>
      idx === 0
        ? { id: slot.id, email: fmSignerEmail, name: fmSignerName }
        : {
            id: slot.id,
            email: raw[idx - 1].email,
            name: raw[idx - 1].company
              ? `${raw[idx - 1].name} (${raw[idx - 1].company})`
              : raw[idx - 1].name,
          },
    );

  const titleSuffix =
    raw.length === 1
      ? raw[0].company || raw[0].name
      : raw.map((r) => r.company || r.name).join(" / ");
  const title = `FM Mutual NCNDA: ${titleSuffix}`;

  let envelopeId: string;
  let fmSigningUrl: string | undefined;
  try {
    const origin = (
      process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? ""
    ).replace(/\/$/, "");

    // externalId format: agreement:ncnda:<variant>. The webhook parses
    // this to know an NCNDA came back and which variant it was.
    const generated = await generateDocumentFromTemplate({
      templateId,
      recipients,
      title,
      externalId: `agreement:ncnda:${variant}`,
      meta: { redirectUrl: `${origin}/admin/agreements?countersigned=ncnda` },
    });

    envelopeId = String(generated.documentId ?? generated.id ?? "");
    if (!envelopeId) {
      throw new DocumensoError(
        "Documenso returned no document id from generate-document. The send may not have completed.",
        500,
        null,
      );
    }

    // Match by email rather than position: Documenso does not promise
    // to return recipients in the order they were submitted.
    fmSigningUrl = generated.recipients?.find(
      (r) => r.email?.toLowerCase() === fmSignerEmail.toLowerCase(),
    )?.signingUrl;

    // DRAFT to PENDING so the signing URLs go live. sendEmail: false
    // because FM is being redirected in directly, and the
    // counterparties should not be emailed until FM has signed. The
    // webhook releases them once the countersignature lands.
    await sendDocument(envelopeId, { sendEmail: false });
  } catch (err) {
    if (err instanceof DocumensoError) {
      throw new Error(
        `Documenso rejected the NCNDA envelope: ${err.message} (HTTP ${err.status}). ` +
          `Check ${envVarName} is set and the template exists on sign.afuturemodern.com.`,
      );
    }
    throw err;
  }

  // ── Record it now, not on completion ─────────────────────────
  //
  // Rows used to be created only when the envelope came back signed,
  // so a sent NCNDA existed nowhere FM could see it. That is the
  // reported symptom: "I just sent out another NCNDA to Aftab, but
  // I'm not seeing it in my inbox."
  //
  // Best-effort. The envelope is already out and already correct by
  // this point, so throwing here would report a failure for a send
  // that succeeded, which is the inversion that had contractors
  // seeing errors for proposals that saved.
  const now = new Date().toISOString();
  for (const party of raw) {
    try {
      const counterpartyId = await upsertCounterparty({
        email: party.email,
        name: party.name,
        company: party.company,
      });
      await db.insert(agreementsTable).values({
        id: `agreement_${randomUUID()}`,
        userId: null,
        counterpartyId,
        agreementType: "other",
        version: now.slice(0, 10),
        signedAt: null,
        provider: "documenso",
        externalRef: envelopeId,
        storageUrl: null,
        notes: `Mutual NCNDA (${variant}) sent ${now}. FM countersigns first.`,
        documensoEnvelopeId: envelopeId,
        signatureStatus: "sent",
        signatureCompletedAt: null,
        createdBy: admin.id,
        createdAt: now,
        updatedAt: now,
      });
    } catch (err) {
      console.error(
        `NCNDA_RECORD_FAILED envelope=${envelopeId} counterparty=${party.email}`,
        err,
      );
    }
  }

  await logAuditEvent({
    actorUserId: admin.id,
    actorRoleSnapshot: snapshotActorRole(admin),
    action: "document.signature_requested",
    resourceKind: "agreement",
    resourceId: envelopeId,
    before: null,
    after: {
      documensoEnvelopeId: envelopeId,
      signatureStatus: "sent",
      agreementType: "other",
      purpose: "ncnda",
      variant,
      countersignFirst: true,
      recipients: raw.map((r) => ({ name: r.name, email: r.email })),
    },
    reason: `Mutual NCNDA (${variant}) sent to ${raw.map((r) => `${r.name} <${r.email}>`).join(", ")} via Documenso. FM countersigns first.`,
  });

  revalidatePath("/admin/agreements");

  if (!fmSigningUrl) {
    throw new Error(
      "The NCNDA was created and is on file, but Documenso returned no signing URL for the FM countersigner. Open it in Documenso to sign.",
    );
  }

  // Straight into Documenso to countersign. The counterparties are
  // emailed by the webhook once this signature lands.
  redirect(fmSigningUrl);
}
