/**
 * Documenso integration — signature capture layer for FM.
 *
 * FM runs a self-hosted Documenso instance at sign.afuturemodern.com
 * (deployed by Bayu on Dokploy). All signature capture across FM
 * routes through this wrapper — Talent Partner Letter of Intent
 * signatures during onboarding, Cooperative Quote acceptance,
 * Client SOW execution, retroactive receipts requiring signed
 * rationale, and any future legal-caliber signature workflow.
 *
 * Built against the Envelopes API (`/api/v2/envelope/*`) per
 * Documenso's migration guidance — Documents/Templates endpoints
 * are deprecated with removal date 1 March 2027. Envelope IDs are
 * strings (e.g., `envelope_abc123`), not numbers.
 *
 * Env vars this module reads:
 *   - DOCUMENSO_BASE_URL       — self-hosted URL, e.g., https://sign.afuturemodern.com
 *   - DOCUMENSO_API_KEY        — API key from Documenso admin, `api_...` format
 *   - DOCUMENSO_WEBHOOK_SECRET — shared secret Documenso sends in a header on inbound webhooks
 *
 * Consumers import specific functions rather than the raw fetch
 * helper — the wrapper narrows the API surface to what FM actually
 * uses, so upstream changes don't ripple through every caller.
 */

// ────────────────────────────────────────────────────────────────
//  Environment + configuration
// ────────────────────────────────────────────────────────────────

const DOCUMENSO_BASE_URL =
  process.env.DOCUMENSO_BASE_URL ?? "https://sign.afuturemodern.com";
const DOCUMENSO_API_KEY = process.env.DOCUMENSO_API_KEY;

/**
 * Canonical template envelope IDs. Uploaded once via the Documenso
 * admin dashboard, then referenced here. Populate after each template
 * is created on sign.afuturemodern.com; leaving empty strings means
 * the caller will get a clear error rather than silently fail.
 *
 * To upload a new template:
 *   1. Sign in to sign.afuturemodern.com as an admin
 *   2. Upload the PDF, place signature/text fields for signers
 *   3. Save as a Template (type=TEMPLATE envelope)
 *   4. Copy the envelope ID from the URL or API response
 *   5. Paste the ID as the value below
 */
export const DOCUMENSO_TEMPLATES = {
  /** Talent Partner Letter of Intent (Alex Radford version). */
  TALENT_PARTNER_LOI: process.env.DOCUMENSO_TEMPLATE_TALENT_PARTNER_LOI ?? "",
  /** Cooperative Quote acceptance (client-facing SOW signature). */
  COOPERATIVE_QUOTE:
    process.env.DOCUMENSO_TEMPLATE_COOPERATIVE_QUOTE ?? "",
  /** Retroactive Receipt requiring signed rationale. */
  RETROACTIVE_RECEIPT:
    process.env.DOCUMENSO_TEMPLATE_RETROACTIVE_RECEIPT ?? "",
  /** Mutual NCNDA — bilateral (FM + 1 counterparty). */
  MUTUAL_NCNDA:
    process.env.DOCUMENSO_TEMPLATE_MUTUAL_NCNDA ?? "",
  /** Mutual NCNDA — multi-party (FM + up to 3 counterparties). */
  MUTUAL_NCNDA_MULTI:
    process.env.DOCUMENSO_TEMPLATE_MUTUAL_NCNDA_MULTI ?? "",
  // CLIENT_SOW and TALENT_ENGAGEMENT_CONFIRMATION were removed on
  // 2026-12-11. Approval no longer sends either: the SOW is custom per
  // project and goes out from Documenso, and a Builder's bid is their
  // confirmation. See src/lib/quote-award.ts.
} as const;

// ────────────────────────────────────────────────────────────────
//  Fetch helper
// ────────────────────────────────────────────────────────────────

interface DocumensoErrorPayload {
  message?: string;
  error?: string;
  [key: string]: unknown;
}

class DocumensoError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly payload: DocumensoErrorPayload | null,
  ) {
    super(message);
    this.name = "DocumensoError";
  }
}

async function documensoFetch<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  if (!DOCUMENSO_API_KEY) {
    throw new DocumensoError(
      "DOCUMENSO_API_KEY is not set. Configure it in .env.local locally and in Dokploy env vars in prod.",
      500,
      null,
    );
  }

  const url = `${DOCUMENSO_BASE_URL}${path}`;
  const headers = new Headers(init.headers);
  headers.set("Authorization", DOCUMENSO_API_KEY);
  headers.set("Content-Type", "application/json");

  const response = await fetch(url, {
    ...init,
    headers,
  });

  const text = await response.text();
  let payload: unknown = null;
  if (text.length > 0) {
    try {
      payload = JSON.parse(text);
    } catch {
      // Non-JSON response body — surface as raw text in the error.
      payload = { raw: text };
    }
  }

  if (!response.ok) {
    const message =
      (payload as DocumensoErrorPayload | null)?.message ??
      (payload as DocumensoErrorPayload | null)?.error ??
      `Documenso ${response.status} ${response.statusText}`;
    throw new DocumensoError(
      String(message),
      response.status,
      payload as DocumensoErrorPayload | null,
    );
  }

  return payload as T;
}

// ────────────────────────────────────────────────────────────────
//  Envelope operations
// ────────────────────────────────────────────────────────────────

export interface DocumensoRecipient {
  name: string;
  email: string;
  /** Role on the envelope. SIGNER is the standard signing role. */
  role?: "SIGNER" | "APPROVER" | "VIEWER" | "CC";
}

/**
 * Union payload type used by the webhook path. Documenso passes back
 * a document-shaped object on document.* events and an envelope-shaped
 * object on envelope.* events, but both carry the fields FM cares about
 * (id, status, externalId, recipients). Keeping one type keeps the
 * webhook branching simple.
 */
export interface DocumensoEnvelope {
  id: string | number;
  type?: "DOCUMENT" | "TEMPLATE";
  status?: string;
  title?: string;
  createdAt?: string;
  updatedAt?: string;
  /**
   * FM-side correlation string set at send time via the /api/v2/template/use
   * endpoint. Format: "agreement:<type>:<userId>" or "invoice:<id>" or
   * "agreement:ncnda:<variant>". See webhook route for the parse.
   */
  externalId?: string | null;
  recipients?: Array<DocumensoWebhookRecipient>;
  /** The same list under its legacy name. Documenso's webhook payload
   *  carries both (packages/lib/types/webhook-payload.ts). */
  Recipient?: Array<DocumensoWebhookRecipient>;
  completedAt?: string | null;
}

export interface DocumensoWebhookRecipient {
  id: string | number;
  email: string;
  name?: string;
  role?: string;
  status?: string;
  signingUrl?: string;
  /** NOT_SIGNED | SIGNED | REJECTED */
  signingStatus?: string;
  signedAt?: string | null;
  readStatus?: string;
}

/**
 * Documenso v1 template shape (subset). Verified against the real
 * contract at packages/api/v1/schema.ts (ZTemplateWithDataSchema).
 * Note the CAPITALIZED `Recipient` field — v1 returns it verbatim from
 * the Prisma relation name, not camelCased.
 */
export interface DocumensoTemplate {
  id: number;
  title?: string;
  externalId?: string | null;
  Recipient?: Array<{
    id: number;
    email: string;
    name?: string;
    role?: string;
    signingOrder?: number | null;
  }>;
}

/**
 * Documenso v1 document response shape (subset). Returned by both
 * POST /api/v1/templates/:id/generate-document and GET /api/v1/documents/:id.
 * The document's `id` is a numeric Postgres serial — stored on FM as a
 * string in the `documenso_envelope_id` column for column-type consistency.
 */
export interface DocumensoDocument {
  id?: number;
  documentId?: number;
  title?: string;
  status?: string;
  externalId?: string | null;
  createdAt?: string;
  updatedAt?: string;
  recipients?: Array<{
    recipientId?: number;
    id?: number;
    email: string;
    name?: string;
    role?: string;
    token?: string;
    status?: string;
    signingUrl?: string;
    /** NOT_SIGNED | SIGNED | REJECTED (v1 getDocument implementation). */
    signingStatus?: string;
    signedAt?: string | null;
    readStatus?: string;
  }>;
  completedAt?: string | null;
}

/**
 * Coerce a template id env var (string "5" or numeric) into the number
 * the Documenso v1 URL segment requires.
 */
function toTemplateIdNumber(raw: string | number): number {
  if (typeof raw === "number") return raw;
  const n = parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n)) {
    throw new DocumensoError(
      `Template id "${raw}" is not a valid number. Documenso v1 expects numeric template ids. Check the DOCUMENSO_TEMPLATE_* env var value.`,
      400,
      null,
    );
  }
  return n;
}

/**
 * Fetch a template so we can map real recipients onto its placeholder
 * recipient slots. Required before POST /templates/:id/generate-document
 * because that endpoint expects `recipients: [{ id, email, name }]` where
 * `id` is the template's placeholder recipient id.
 *
 * Wraps GET /api/v1/templates/:id.
 */
export async function getTemplate(
  templateId: string | number,
): Promise<DocumensoTemplate> {
  const id = toTemplateIdNumber(templateId);
  return documensoFetch<DocumensoTemplate>(
    `/api/v1/templates/${id}`,
    { method: "GET" },
  );
}

/**
 * Fetch the current state of a document. Used by the webhook path
 * as a fallback when the payload doesn't carry the fields we need.
 *
 * Wraps GET /api/v1/documents/:id.
 */
export async function getDocument(
  documentId: string | number,
): Promise<DocumensoDocument> {
  return documensoFetch<DocumensoDocument>(
    `/api/v1/documents/${documentId}`,
    { method: "GET" },
  );
}

/**
 * Where to fetch a completed document's signed PDF.
 *
 * Wraps GET /api/v1/documents/:id/download (operationId
 * downloadSignedDocument), which answers { downloadUrl }, a presigned
 * link. Documenso's v1 implementation serves this only when its upload
 * transport is S3; any other storage answers 500 "Document downloads
 * are only available when S3 storage is configured." Callers record
 * the failure rather than assume a copy exists.
 */
export async function downloadSignedDocument(
  documentId: string | number,
): Promise<{ downloadUrl: string }> {
  return documensoFetch<{ downloadUrl: string }>(
    `/api/v1/documents/${documentId}/download`,
    { method: "GET" },
  );
}

/**
 * Delete a document, which is how v1 withdraws one that was sent and
 * not yet signed. Used when the approval a signing document was made
 * for no longer stands, so the client is not left holding a live link
 * to terms they reopened.
 *
 * Wraps DELETE /api/v1/documents/:id (operationId deleteDocument; 200
 * returns the document). v1 marks it deprecated but still supported.
 * The spec does not say what a recipient sees afterwards, so callers
 * treat it as best effort and the webhook still guards against a
 * signature landing on a withdrawn document.
 */
export async function deleteDocument(
  documentId: string | number,
): Promise<DocumensoDocument> {
  return documensoFetch<DocumensoDocument>(
    `/api/v1/documents/${documentId}`,
    { method: "DELETE" },
  );
}

/**
 * Low-level: generate a document from a template. Verified against
 * ZGenerateDocumentFromTemplateMutationSchema in the v1 contract.
 *
 * Wraps POST /api/v1/templates/:templateId/generate-document.
 *
 * Callers should generally use inviteRecipientToTemplate /
 * inviteRecipientsToTemplate which handle the template lookup +
 * placeholder mapping + send step automatically.
 */
export async function generateDocumentFromTemplate(input: {
  templateId: string | number;
  recipients: Array<{ id: number; email: string; name?: string }>;
  title?: string;
  externalId?: string;
  /**
   * Meta config Documenso applies to the generated document. Most
   * commonly used to set `redirectUrl` so signers land back on an FM
   * route after completing the signature (e.g., the care package flow
   * routes back to /invite/[code]/code). Verified against
   * ZGenerateDocumentFromTemplateMutationSchema in the v1 contract.
   */
  meta?: {
    subject?: string;
    message?: string;
    timezone?: string;
    dateFormat?: string;
    redirectUrl?: string;
    language?: string;
    typedSignatureEnabled?: boolean;
    uploadSignatureEnabled?: boolean;
    drawSignatureEnabled?: boolean;
  };
}): Promise<DocumensoDocument> {
  if (input.recipients.length === 0) {
    throw new DocumensoError(
      "generateDocumentFromTemplate requires at least one recipient.",
      400,
      null,
    );
  }
  const templateId = toTemplateIdNumber(input.templateId);
  return documensoFetch<DocumensoDocument>(
    `/api/v1/templates/${templateId}/generate-document`,
    {
      method: "POST",
      body: JSON.stringify({
        title: input.title,
        externalId: input.externalId,
        recipients: input.recipients,
        meta: input.meta,
      }),
    },
  );
}

/**
 * Send a document out for signing. After this call the recipients
 * receive email invitations from Documenso with the signing link.
 *
 * Wraps POST /api/v1/documents/:id/send.
 */
export async function sendDocument(
  documentId: string | number,
  opts: { sendEmail?: boolean } = {},
): Promise<DocumensoDocument> {
  return documensoFetch<DocumensoDocument>(
    `/api/v1/documents/${documentId}/send`,
    {
      method: "POST",
      body: JSON.stringify({
        sendEmail: opts.sendEmail ?? true,
      }),
    },
  );
}

/**
 * Convenience: fetch the template, map our single recipient onto the
 * first placeholder slot, generate a document, send it. Three API calls
 * behind one admin click.
 *
 * `templateEnvelopeId` is the legacy parameter name kept for caller
 * compatibility; the value should be the numeric template id (either
 * as a number or a numeric string).
 */
export async function inviteRecipientToTemplate(input: {
  templateEnvelopeId: string;
  recipient: DocumensoRecipient;
  title?: string;
  externalId?: string;
  metadata?: Record<string, string>;
}): Promise<DocumensoDocument> {
  if (!input.templateEnvelopeId) {
    throw new DocumensoError(
      "inviteRecipientToTemplate called with empty templateEnvelopeId. " +
        "Populate the corresponding DOCUMENSO_TEMPLATE_* env var with the numeric template id from Documenso.",
      400,
      null,
    );
  }
  const template = await getTemplate(input.templateEnvelopeId);
  const placeholder = template.Recipient?.[0];
  if (!placeholder) {
    throw new DocumensoError(
      `Template ${input.templateEnvelopeId} has no placeholder recipient. Open the template in Documenso and add at least one recipient with signature/date/name fields.`,
      400,
      null,
    );
  }
  const generated = await generateDocumentFromTemplate({
    templateId: input.templateEnvelopeId,
    recipients: [
      {
        id: placeholder.id,
        email: input.recipient.email,
        name: input.recipient.name,
      },
    ],
    title: input.title,
    externalId: input.externalId,
  });
  const docId = generated.documentId ?? generated.id;
  if (!docId) {
    throw new DocumensoError(
      "Documenso returned no document id from generate-document.",
      500,
      null,
    );
  }
  await sendDocument(docId, { sendEmail: true });
  return generated;
}

/**
 * Multi-recipient variant. Fetches the template, verifies it has at
 * least as many placeholder recipients as we want to fill, maps ours
 * onto its slots in order, generates the document, sends it.
 */
export async function inviteRecipientsToTemplate(input: {
  templateEnvelopeId: string;
  recipients: DocumensoRecipient[];
  title?: string;
  externalId?: string;
  metadata?: Record<string, string>;
}): Promise<DocumensoDocument> {
  if (!input.templateEnvelopeId) {
    throw new DocumensoError(
      "inviteRecipientsToTemplate called with empty templateEnvelopeId. " +
        "Populate the corresponding DOCUMENSO_TEMPLATE_* env var with the numeric template id from Documenso.",
      400,
      null,
    );
  }
  if (input.recipients.length === 0) {
    throw new DocumensoError(
      "inviteRecipientsToTemplate requires at least one recipient.",
      400,
      null,
    );
  }
  const template = await getTemplate(input.templateEnvelopeId);
  const placeholders = template.Recipient ?? [];
  if (placeholders.length < input.recipients.length) {
    throw new DocumensoError(
      `Template ${input.templateEnvelopeId} has ${placeholders.length} placeholder recipient(s) but ${input.recipients.length} were requested. Add more placeholder recipients in Documenso before sending to multiple counterparties.`,
      400,
      null,
    );
  }
  const generated = await generateDocumentFromTemplate({
    templateId: input.templateEnvelopeId,
    recipients: input.recipients.map((r, i) => ({
      id: placeholders[i].id,
      email: r.email,
      name: r.name,
    })),
    title: input.title,
    externalId: input.externalId,
  });
  const docId = generated.documentId ?? generated.id;
  if (!docId) {
    throw new DocumensoError(
      "Documenso returned no document id from generate-document.",
      500,
      null,
    );
  }
  await sendDocument(docId, { sendEmail: true });
  return generated;
}

// ────────────────────────────────────────────────────────────────
//  Legacy compatibility shims
// ────────────────────────────────────────────────────────────────

/**
 * @deprecated Kept for backwards compatibility with earlier envelope-API
 * assumptions. Delegates to the correct v1 template flow.
 */
export async function createEnvelopeFromTemplate(input: {
  templateEnvelopeId: string;
  recipient: DocumensoRecipient;
  title?: string;
  metadata?: Record<string, string>;
}): Promise<DocumensoDocument> {
  return inviteRecipientToTemplate({
    ...input,
    externalId: input.metadata?.externalId,
  });
}

/**
 * @deprecated The v1 flow handles distribution as part of sendDocument.
 * Kept as a no-op shim so any lingering caller compiles.
 */
export async function distributeEnvelope(
  envelopeId: string,
): Promise<{ id: string }> {
  return { id: envelopeId };
}

/**
 * @deprecated Replaced by getDocument. Kept as a thin shim.
 */
export async function getEnvelope(
  envelopeId: string,
): Promise<DocumensoDocument> {
  return getDocument(envelopeId);
}

// ────────────────────────────────────────────────────────────────
//  Webhook signature verification
// ────────────────────────────────────────────────────────────────

/**
 * Check the shared secret on an inbound Documenso webhook against the
 * configured DOCUMENSO_WEBHOOK_SECRET. Returns true only on a match.
 *
 * This is not a signature. Self-hosted Documenso sends the webhook
 * secret itself, verbatim, in a header (X-Documenso-Secret; see the
 * route), and nothing covers the body: there is no HMAC and no
 * timestamp, so there is no replay window to enforce either. Anyone
 * holding the secret can post any body, which is why the secret must
 * never be logged, not even a prefix or a hash of it.
 *
 * Fails closed if the secret is not configured or the header is
 * missing. Both sides are hashed to a fixed 32 bytes before the
 * constant-time compare, so a wrong guess costs the same time whatever
 * its length and the response does not reveal the secret's length.
 */
export async function verifyWebhookSignature(
  secretHeader: string | null,
): Promise<boolean> {
  const secret = process.env.DOCUMENSO_WEBHOOK_SECRET;
  if (!secret || !secretHeader) return false;

  const { createHash, timingSafeEqual } = await import("crypto");
  const digest = (v: string) => createHash("sha256").update(v, "utf8").digest();
  return timingSafeEqual(digest(secret), digest(secretHeader));
}

// ────────────────────────────────────────────────────────────────
//  Webhook event types
// ────────────────────────────────────────────────────────────────

/**
 * Documenso emits events under two naming conventions depending on
 * instance version:
 *
 *   - Legacy (Documents API): document.created, document.sent, etc.
 *     Still in use by self-hosted instances that haven't migrated to
 *     the Envelopes API. Documenso plans to remove these on 1 March 2027.
 *
 *   - Current (Envelopes API): envelope.created, envelope.sent, etc.
 *     The replacement, unified system for documents + templates.
 *
 * FM's self-hosted sign.afuturemodern.com is currently emitting the
 * legacy `document.*` names as of 2026-08-13. Handler accepts both
 * so we don't need code changes when Documenso migrates the naming.
 */
export type DocumensoWebhookEventType =
  // Envelopes API (current)
  | "envelope.created"
  | "envelope.sent"
  | "envelope.opened"
  | "envelope.viewed"
  | "envelope.signed"
  | "envelope.completed"
  | "envelope.rejected"
  | "envelope.cancelled"
  | "recipient.completed"
  // Documents API (legacy — self-hosted deployments still emit these)
  | "document.created"
  | "document.sent"
  | "document.opened"
  | "document.viewed"
  | "document.signed"
  | "document.completed"
  | "document.rejected"
  | "document.cancelled";

/**
 * Webhook payload. Documenso's document.* events carry a `document`
 * field; envelope.* events carry an `envelope` field. Both refer to
 * the same underlying construct, so we accept either — consumers
 * read whichever is present.
 */
export interface DocumensoWebhookPayload {
  event: DocumensoWebhookEventType;
  envelope?: DocumensoEnvelope;
  document?: DocumensoEnvelope;
  /**
   * Self-hosted Documenso (as of 2026-08) wraps everything under
   * `data` or (more commonly) a field literally named `payload` —
   * the target envelope, its recipients, meta, all live here. Kept
   * typed as DocumensoEnvelope-ish since the fields we actually read
   * (id, externalId, recipients) line up.
   */
  data?: DocumensoEnvelope & {
    recipients?: Array<{
      id: string | number;
      email: string;
      name?: string;
      status?: string;
      signingUrl?: string;
      signingStatus?: string;
    }>;
  };
  payload?: DocumensoEnvelope & {
    recipients?: Array<{
      id: string | number;
      email: string;
      name?: string;
      status?: string;
      signingUrl?: string;
      signingStatus?: string;
    }>;
  };
  recipient?: {
    id: string;
    email: string;
    name?: string;
    status?: string;
  };
  occurredAt?: string;
  createdAt?: string;
  webhookEndpoint?: string;
  [key: string]: unknown;
}

/**
 * Normalize a webhook payload: returns the envelope/document object
 * regardless of which field name Documenso used, so consumers can
 * write `getPayloadTarget(payload).id` without branching per naming.
 * Self-hosted (as observed 2026-08) uses `payload` as the inner
 * wrapper; older versions used `data` or `envelope`/`document`.
 */
export function getPayloadTarget(
  payload: DocumensoWebhookPayload,
): DocumensoEnvelope | undefined {
  return (
    payload.envelope ??
    payload.document ??
    payload.data ??
    payload.payload
  );
}

// Re-export DocumensoError for typed catch handling upstream.
export { DocumensoError };

// ────────────────────────────────────────────────────────────────
//  Per-document upload — a quote or SOW that cannot be a template
// ────────────────────────────────────────────────────────────────

/**
 * Put a PDF we generated in front of a signer, with a drawn signature.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-10-20)
 *
 * Everything else in this module goes through a template:
 * /api/v1/templates/:id/generate-document, with the signer's name and
 * email mapped onto placeholder recipients. That works for documents
 * whose wording is fixed — the LOI, the NCNDA, the talent agreement.
 *
 * It cannot work for a quote. The Builders, their rates, their
 * deliverables and their timelines differ on every one, so a template
 * could only accept by reference and leave the numbers on a web page.
 * buildSignedQuotePdf already exists for exactly that reason. The
 * missing half was a way to hand Documenso a PDF we made rather than
 * one it holds.
 *
 * The same shape serves the SOW, which changes with every project.
 *
 * WHY THE SIGNATURE IS DRAWN AND NOT TYPED
 *
 * Quote approval currently records a typed name, a statement and an
 * IP. That is real accountability and it was the right call when every
 * close happened on a call. It stops being enough once approvals
 * arrive asynchronously from someone nobody has spoken to, which is
 * what the platform changed. typedSignatureEnabled is off here
 * deliberately; drawSignatureEnabled is on.
 *
 * THE FOUR CALLS, IN ORDER
 *
 *   POST /api/v1/documents              returns uploadUrl, documentId,
 *                                       and the recipient signingUrl
 *   PUT  <uploadUrl>                    the PDF bytes, S3-presigned,
 *                                       no Documenso auth header
 *   POST /api/v1/documents/:id/fields   place the signature box
 *   POST /api/v1/documents/:id/send     move DRAFT to PENDING so the
 *                                       signing URL goes live
 *
 * The signing URL comes back from the first call but does nothing
 * until the fourth. Returning it before sending would hand the client
 * a dead link.
 * ─────────────────────────────────────────────────────────────
 */
export interface UploadedDocumentResult {
  documentId: number;
  /** Where to send the signer. Null when beforeSend held the send. */
  signingUrl: string | null;
  recipientId: number;
  /** False when beforeSend said not to send; the document is a draft. */
  sent: boolean;
}

export async function createDocumentFromPdf(input: {
  title: string;
  /** Raw PDF bytes. buildSignedQuotePdf returns these. */
  pdf: Uint8Array;
  recipient: DocumensoRecipient;
  /** Ties the document back to the row it came from, e.g. "quote:abc". */
  externalId: string;
  /** Where the signer lands when they finish. */
  redirectUrl?: string;
  subject?: string;
  message?: string;
  /**
   * Where the signature box sits, as a percentage of the page. The
   * generator puts the signature block at the foot of the last page;
   * these defaults match it. Page numbering is 1-based.
   */
  signatureField?: {
    pageNumber: number;
    pageX: number;
    pageY: number;
    pageWidth: number;
    pageHeight: number;
  };
  /**
   * Runs once the document exists and before it is sent, with its id.
   * Return false to leave it an unsent draft.
   *
   * Lets the caller record the id before anyone can sign (issue #349).
   * Sending first meant a signature, or a crash, between the send and
   * the caller's write left a live document the caller had no record
   * of, and its signature was reported as being on a withdrawn one.
   */
  beforeSend?: (documentId: number) => Promise<boolean>;
}): Promise<UploadedDocumentResult> {
  const created = await documensoFetch<{
    uploadUrl: string;
    documentId: number;
    recipients?: Array<{
      recipientId: number;
      email: string;
      signingUrl?: string;
    }>;
  }>("/api/v1/documents", {
    method: "POST",
    body: JSON.stringify({
      title: input.title,
      externalId: input.externalId,
      recipients: [
        {
          name: input.recipient.name,
          email: input.recipient.email,
          role: input.recipient.role ?? "SIGNER",
          signingOrder: 1,
        },
      ],
      meta: {
        subject: input.subject,
        message: input.message,
        redirectUrl: input.redirectUrl,
        // The point of the exercise. A typed name is what we already
        // had; it is not what was asked for.
        drawSignatureEnabled: true,
        typedSignatureEnabled: false,
        uploadSignatureEnabled: false,
      },
    }),
  });

  const recipient =
    created.recipients?.find(
      (r) => r.email?.toLowerCase() === input.recipient.email.toLowerCase(),
    ) ?? created.recipients?.[0];
  if (!recipient) {
    throw new DocumensoError(
      "Documenso created the document but returned no recipient to sign it.",
      500,
      null,
    );
  }

  // The upload URL is S3-presigned. It carries its own credentials in
  // the query string, so sending the Documenso API key with it is
  // wrong and some backends reject the request for it.
  const upload = await fetch(created.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/pdf" },
    body: Buffer.from(input.pdf),
  });
  if (!upload.ok) {
    throw new DocumensoError(
      `Uploading the PDF failed (${upload.status} ${upload.statusText}). The document exists but has no file behind it.`,
      upload.status,
      null,
    );
  }

  const field = input.signatureField ?? {
    pageNumber: 1,
    pageX: 8,
    pageY: 78,
    pageWidth: 40,
    pageHeight: 10,
  };
  await documensoFetch(`/api/v1/documents/${created.documentId}/fields`, {
    method: "POST",
    body: JSON.stringify({
      recipientId: recipient.recipientId,
      type: "SIGNATURE",
      ...field,
    }),
  });

  if (input.beforeSend && !(await input.beforeSend(created.documentId))) {
    return {
      documentId: created.documentId,
      signingUrl: null,
      recipientId: recipient.recipientId,
      sent: false,
    };
  }

  // DRAFT to PENDING. Until this runs the signing URL resolves to
  // nothing, so it must happen before the caller is handed the link.
  await sendDocument(created.documentId, { sendEmail: true });

  if (!recipient.signingUrl) {
    throw new DocumensoError(
      "Documenso returned no signing URL for the recipient.",
      500,
      null,
    );
  }
  return {
    documentId: created.documentId,
    signingUrl: recipient.signingUrl,
    recipientId: recipient.recipientId,
    sent: true,
  };
}
