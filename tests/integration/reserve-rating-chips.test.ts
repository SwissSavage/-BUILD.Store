/**
 * /admin/reserve shows ratings as stars out of 5, never half-steps.
 *
 * Every rating column holds integer half-steps 2..10 since
 * drizzle/0054 (8 is 4.0 stars). Two surfaces on this page print a
 * rating with the stars scale implied:
 *
 *   the rating chips  "Admin (PM)", "Client" and "Peer" over the
 *                     graduated release form. The PM chip read
 *                     "8.0 / 5" until #372 converted it.
 *   the composites    each snapshot the graduated release wrote.
 *                     Before #372 the release saved half-steps there,
 *                     so a 4-star PM rating was kept as 8.00 and its
 *                     composite as 8.000, and the page still printed
 *                     them as they were stored.
 *
 * Renders the real page against Postgres. The pending contract is
 * built with the real actions (compose, accept, client payment, PM
 * rating, CX-call capture). The two snapshots are inserted directly:
 * one shaped exactly as the release wrote it before #372, one as it
 * writes it now.
 *
 *   TEST_DATABASE_URL=... npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, mock, test } from "node:test";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}
process.env.DATABASE_URL = url;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;
const tag = `[${run}]`;

let actor: Record<string, unknown> | null;
let admin: Record<string, unknown>;
let builder: Record<string, unknown>;

let eng: typeof import("@/lib/engagement-actions");
let invoiceActions: typeof import("@/lib/invoice-actions");
let bonus: typeof import("@/lib/bonus-release-actions");
let capture: typeof import("@/lib/client-feedback-capture-actions");
let dbmod: typeof import("@/db/client");
let schema: typeof import("@/db/schema");
let prerenderToNodeStream: (el: unknown) => Promise<{ prelude: NodeJS.ReadableStream }>;

before(async () => {
  // The page is compiled with the classic JSX runtime under tsx.
  (globalThis as { React?: unknown }).React = await import("react");
  mock.module("next/headers", {
    namedExports: {
      headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
      cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
    },
  });
  mock.module("next/cache", {
    namedExports: { revalidatePath: () => {}, revalidateTag: () => {} },
  });
  mock.module("next/navigation", {
    namedExports: {
      redirect: (to: string) => {
        throw new Error(`redirect ${to}`);
      },
      notFound: () => {
        throw new Error("not found");
      },
      useRouter: () => ({ push: () => {}, refresh: () => {} }),
      usePathname: () => "/",
      useSearchParams: () => new URLSearchParams(),
    },
  });
  const realAuth = await import("@/lib/auth-stub");
  mock.module("@/lib/auth-stub", {
    namedExports: {
      ...realAuth,
      getCurrentUser: async () => actor,
      requireAdmin: async () => {
        if (!actor?.isAdmin) throw new Error("not an admin");
        return actor;
      },
    },
  });
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: { ...realEmail, sendTransactionalEmail: async () => ({ id: "test" }) },
  });
  const realCrm = await import("@/lib/crm-stub");
  let deals = 0;
  mock.module("@/lib/crm-stub", {
    namedExports: {
      ...realCrm,
      createHubspotEngagementDeal: async () => ({ dealId: `deal_${run}_${++deals}` }),
      updateHubspotDealStage: async () => true,
    },
  });

  eng = await import("@/lib/engagement-actions");
  invoiceActions = await import("@/lib/invoice-actions");
  bonus = await import("@/lib/bonus-release-actions");
  capture = await import("@/lib/client-feedback-capture-actions");
  dbmod = await import("@/db/client");
  schema = await import("@/db/schema");
  // The page's cards are async server components, which the static
  // renderer waits for; renderToStaticMarkup would not.
  ({ prerenderToNodeStream } = (await import("react-dom/static")) as unknown as {
    prerenderToNodeStream: (el: unknown) => Promise<{ prelude: NodeJS.ReadableStream }>;
  });

  const adminId = id("u");
  const builderId = id("u");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $1, 'Ada', 'Admin', true), ($3, $4, $3, 'Ozy', 'Builder', false)`,
    [adminId, `${adminId}@test.example`, builderId, `${builderId}@test.example`],
  );
  admin = { id: adminId, isAdmin: true, firstName: "Ada", lastName: "Admin", membershipTier: "member" };
  builder = { id: builderId, isAdmin: false, firstName: "Ozy", lastName: "Builder", membershipTier: "member" };
});

after(async () => {
  const mine = `%${tag}%`;
  const inMine = `(SELECT id FROM projects WHERE title LIKE $1)`;
  await pool.query(`DELETE FROM revenue_splits WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_recovery_pools WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM token_transactions WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_terms WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM invoices WHERE contract_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM time_entries WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM timesheets WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM reserve_pool_ledger WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM triangulated_composites WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM customer_feedback WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [mine]);
  await pool.query(`DELETE FROM meeting_minutes WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM calendar_meetings WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM audit_log WHERE actor_id LIKE $1`, [`%_${run}_%`]).catch(() => {});
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = dbmod as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

/** A direct hourly engagement the Builder has accepted. */
async function hourlyEngagement(label: string): Promise<string> {
  actor = admin;
  const res = await eng.composeEngagement(
    null,
    form({
      title: `${label} ${tag}`,
      engagementScope: "Build and ship the launch site, four pages.",
      talentUserId: builder.id as string,
      industry: "creative-media",
      engagementBasis: "hourly",
      builderPayoutRate: 30,
      engagementRate: "",
      engagementCeilingHours: 80,
      clientDisplayName: `Northwind ${tag}`,
    }),
  );
  assert.equal(res.ok, true, JSON.stringify(res));
  const projectId = (res as { projectId: string }).projectId;
  actor = builder;
  const decided = await eng.decideEngagementTerms(
    null,
    form({ projectId, decision: "accept", termsVersion: 1 }),
  );
  assert.equal(decided.ok, true, JSON.stringify(decided));
  actor = admin;
  return projectId;
}

/** A 40-hour client invoice on the contract, paid: credits the reserve. */
async function paidClientInvoice(contractId: string, hours = 40) {
  const invId = id("inv");
  const now = new Date().toISOString();
  const amount = (hours * 59).toFixed(2);
  await dbmod.db.insert(schema.invoices).values({
    id: invId,
    direction: "coop_to_client",
    documentKind: "invoice",
    contractId,
    sourceRefId: null,
    sourceInvoiceIds: null,
    issuerId: admin.id as string,
    recipientId: `client_${contractId}`,
    number: `FM-T-${run}-${randomBytes(3).toString("hex")}`,
    clientToken: null,
    status: "issued",
    paymentMethod: null,
    acceptsCard: false,
    lineItems: [
      {
        id: id("li"),
        description: "Design services",
        amount,
        builderUserId: builder.id,
        contractRate: "59",
        unitPrice: "59",
        units: String(hours),
        unitLabel: "hours",
        discount: "0.00",
        discountReason: null,
      },
    ] as never,
    subtotal: amount,
    processingFee: "0.00",
    total: amount,
    issuedAt: now,
    dueAt: null,
    paidAt: null,
    paidAmount: "0.00",
    mercuryReference: null,
    paymentRail: null,
    externalReference: null,
    remitAccountId: null,
    sourceDocumentNumber: null,
    sourceDocumentName: null,
    sourceDocumentSize: null,
    stripePaymentIntentId: null,
    notes: null,
    documensoEnvelopeId: null,
    signatureStatus: null,
    signatureCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  } as never);
  await invoiceActions.markExternalInvoicePaid(form({ id: invId, method: "ach_mercury" }));
}

/**
 * An issued timesheet for the hours billed, shaped the way
 * issueTimesheet writes one. Without it the card shows "Hours not
 * readable" in place of the release form and its chips.
 */
async function issuedSheet(projectId: string, hours = 40) {
  await pool.query(
    `INSERT INTO time_entries (id, project_id, user_id, work_date, hours, description)
     VALUES ($1, $2, $3, '2026-11-02', $4, 'Design')`,
    [id("te"), projectId, builder.id, hours.toFixed(2)],
  );
  await dbmod.db.insert(schema.timesheets).values({
    id: id("ts"),
    projectId,
    issuedAt: new Date().toISOString(),
    supersedesId: null,
    title: "Combined timesheet",
    periodStart: "2026-11-02",
    periodEnd: "2026-11-27",
    hourlyRate: "59.00",
    lines: [{ workDate: "2026-11-02", description: "Design", hours, precision: "exact" }] as never,
    excluded: [] as never,
    totalHours: hours.toFixed(2),
    totalAmount: (hours * 59).toFixed(2),
    priorHours: "0",
    methodNote: null,
    clientToken: randomBytes(16).toString("hex"),
  } as never);
}

/** A snapshot row in triangulated_composites, as the release writes one. */
async function snapshot(
  projectId: string,
  s: { admin: string; composite: string; fraction: string },
) {
  await pool.query(
    `INSERT INTO triangulated_composites
       (id, project_id, contributor_user_id, admin_rating, peer_rating, client_rating,
        effective_weights, weighted_composite, bonus_release_fraction, computed_at)
     VALUES ($1, $2, $3, $4, NULL, NULL, $5, $6, $7, now())`,
    [
      id("tc"),
      projectId,
      builder.id,
      s.admin,
      JSON.stringify({ admin: 1, peer: 0, client: 0 }),
      s.composite,
      s.fraction,
    ],
  );
  await pool.query(`UPDATE projects SET bonus_decision = 'released' WHERE id = $1`, [projectId]);
}

async function renderReserve(): Promise<string> {
  actor = admin;
  const Page = (await import("@/app/(app)/admin/reserve/page")).default;
  const { prelude } = await prerenderToNodeStream(await Page());
  let html = "";
  for await (const chunk of prelude) html += String(chunk);
  return html;
}

/** The text of one contract's card: from its title to the next card. */
function card(html: string, title: string): string {
  const text = html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
  const start = text.indexOf(`${title} ${tag}`);
  assert.ok(start >= 0, `card "${title}" is on the page`);
  const next = text.indexOf(" prj_", start + title.length + tag.length + 30);
  // The card's own id line follows its title; the next card's id is
  // the boundary, less that card's title before it.
  return text.slice(start, next === -1 ? undefined : next);
}

// ── tests ────────────────────────────────────────────────────────

let pendingId: string;
let legacyId: string;
let currentId: string;

test("seed: a pending contract rated 4.0 stars by the PM and the client, and two released ones", async () => {
  pendingId = await hourlyEngagement("Chips pending");
  await paidClientInvoice(pendingId);
  await issuedSheet(pendingId);
  // 8 half-steps, as the settle page's select posts 4.0 stars.
  await bonus.setPmEngagementRating(form({ projectId: pendingId, rating: "8" }));
  // The CX-call capture, which needs a logged call behind it.
  const meetingId = id("mtg");
  const minuteId = id("min");
  const now = new Date().toISOString();
  await pool.query(
    `INSERT INTO calendar_meetings (id, title, starts_at, ends_at, kind, organizer_id, status, created_at, updated_at)
     VALUES ($1, 'Wrap-up call', $2, $2, 'client', $3, 'held', $2, $2)`,
    [meetingId, now, admin.id],
  );
  await pool.query(
    `INSERT INTO meeting_minutes (id, meeting_id, format, routing, body, captured_by_user_id, captured_at, updated_at)
     VALUES ($1, $2, 'text', 'internal', 'Wrap-up call', $3, $4, $4)`,
    [minuteId, meetingId, admin.id, now],
  );
  await capture.captureClientFeedbackDuringCall(
    form({
      projectId: pendingId,
      meetingMinuteId: minuteId,
      captureContext: "Wrap-up call",
      overallStars: "4",
      prose: "Happy with it.",
      wouldHireAgain: "yes",
      clientName: "Nora Wind",
      clientEmail: `nora_${run}@test.example`,
    }),
  );
  const stored = await pool.query(
    `SELECT p.pm_engagement_rating AS pm, f.overall_stars AS client
       FROM projects p JOIN customer_feedback f ON f.context_id = p.id WHERE p.id = $1`,
    [pendingId],
  );
  assert.deepEqual(stored.rows, [{ pm: 8, client: 8 }], "both stored as half-steps");

  legacyId = await hourlyEngagement("Chips released before 372");
  // What the release wrote before #372 for a 4.0-star PM rating: the
  // half-step itself, and a composite of 8 that released everything.
  await snapshot(legacyId, { admin: "8.00", composite: "8.000", fraction: "1.000" });

  currentId = await hourlyEngagement("Chips released after 372");
  await snapshot(currentId, { admin: "4.00", composite: "4.000", fraction: "0.800" });
});

test("the PM and client chips read 8 half-steps as 4 out of 5, never 8", async () => {
  const text = card(await renderReserve(), "Chips pending");
  assert.match(text, /Admin \(PM\) 4 \/ 5 source: project\.pmEngagementRating/);
  assert.match(text, /Client 4 \/ 5 source: customer_feedback/);
  assert.doesNotMatch(text, /\b8(\.0)? \/ 5/, "no half-step printed over 5");
  assert.doesNotMatch(text, /Off scale/, "converted values are never flagged");
});

test("a composite snapshotted in half-steps before #372 is flagged, not printed as stars", async () => {
  const text = card(await renderReserve(), "Chips released before 372");
  assert.doesNotMatch(text, /admin 8\.00|composite 8\.000|admin 8 \/ 5|composite 8 \/ 5/);
  assert.match(text, /admin ! Off scale stored 8, not 0 to 5 stars/);
  assert.match(text, /composite ! Off scale stored 8, not 0 to 5 stars → release 100\.0%/);
  assert.match(text, /half-step saved by an earlier version of this release/);
});

test("a composite snapshotted in stars reads as stars out of 5", async () => {
  const text = card(await renderReserve(), "Chips released after 372");
  assert.match(text, /admin 4 \/ 5 · peer not rated · client not rated/);
  assert.match(text, /composite 4 \/ 5 → release 80\.0%/);
  assert.doesNotMatch(text, /Off scale|earlier version of this release/);
});
