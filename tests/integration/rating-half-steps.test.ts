/**
 * Every rating writer stores half-steps, and every rating display
 * reads them.
 *
 * Since drizzle/0054 the rating columns hold integer half-steps 2..10
 * (7 means 3.5 stars, see src/lib/ratings.ts). The migration moved
 * the readers that feed money (settle, the reviews page, mvp-score,
 * rating-signals) and the PM and admin-review writers, and left these
 * behind:
 *
 *   writers   peer review form, client questionnaire (contract link
 *             and marketplace order, including the "how was it run"
 *             block on the contract one), CX-call capture
 *   displays  admin testimonials, public profile, the capture
 *             confirmation page, admin peer reviews, the peer
 *             review section, client patterns
 *
 * So a 5-star answer was stored as 5, which every reader that already
 * speaks half-steps reads as 2.5 stars; a 1-star answer broke the
 * column's 2..10 CHECK and threw; and a pre-0054 row, doubled by the
 * migration, rendered as "10★" on the pages still reading whole stars.
 *
 * The forms still ask in whole stars. Only the stored scale changes:
 * 1 star is stored as 2, the scale's floor, 5 stars as 10.
 *
 *   TEST_DATABASE_URL=... npm run test:integration
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, mock, test } from "node:test";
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
let builderA: Record<string, unknown>;
let builderB: Record<string, unknown>;
let buyer: Record<string, unknown>;

let peer: typeof import("@/lib/peer-review-actions");
let feedback: typeof import("@/lib/customer-feedback-actions");
let capture: typeof import("@/lib/client-feedback-capture-actions");
let tokens: typeof import("@/lib/feedback-link-tokens");
let patterns: typeof import("@/lib/client-patterns");
let mockFeedback: typeof import("@/lib/mock-data/customer-feedback");
let renderToStaticMarkup: (el: unknown) => string;
let dbmod: typeof import("@/db/client");

const user = (uid: string, first: string, isAdmin = false) => ({
  id: uid,
  handle: uid,
  email: `${uid}@test.example`,
  isAdmin,
  firstName: first,
  lastName: "Test",
  membershipTier: "member",
});

before(async () => {
  // The pages are compiled with the classic JSX runtime under tsx.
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

  peer = await import("@/lib/peer-review-actions");
  feedback = await import("@/lib/customer-feedback-actions");
  capture = await import("@/lib/client-feedback-capture-actions");
  tokens = await import("@/lib/feedback-link-tokens");
  patterns = await import("@/lib/client-patterns");
  mockFeedback = await import("@/lib/mock-data/customer-feedback");
  dbmod = await import("@/db/client");
  ({ renderToStaticMarkup } = (await import("react-dom/server")) as unknown as {
    renderToStaticMarkup: (el: unknown) => string;
  });

  admin = user(id("u"), "Ada", true);
  builderA = user(id("u"), "Ozy");
  builderB = user(id("u"), "Rae");
  buyer = user(id("u"), "Bea");
  for (const u of [admin, builderA, builderB, buyer]) {
    await pool.query(
      `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [u.id, u.email, u.handle, u.firstName, u.lastName, u.isAdmin],
    );
  }
});

after(async () => {
  const mine = `%${tag}%`;
  const inMine = `(SELECT id FROM projects WHERE title LIKE $1)`;
  await pool.query(`DELETE FROM admin_reviews WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM peer_reviews WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM customer_feedback WHERE customer_email LIKE $1 OR context_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM customer_feedback_tokens WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_review_rounds WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM meeting_minutes WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM calendar_meetings WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM orders WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM audit_log WHERE actor_user_id LIKE $1`, [`%_${run}_%`]).catch(() => {});
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM mvp_scores WHERE user_id LIKE $1`, [`%_${run}_%`]).catch(() => {});
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = dbmod as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

beforeEach(() => {
  actor = admin;
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

/** A completed contract with both builders delivering and Ada running it. */
async function completedContract(label: string): Promise<string> {
  const pid = id("p");
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           assigned_member_ids, admin_user_ids)
     VALUES ($1, $2, 'rating test', 'software', 1000, 'completed', 'client_x', 'contract', $3, $4)`,
    [
      pid,
      `${label} ${tag}`,
      JSON.stringify([builderA.id, builderB.id]),
      JSON.stringify([admin.id]),
    ],
  );
  return pid;
}

/** An open review round with nobody left waiting on the link. */
async function openRound(projectId: string): Promise<void> {
  await pool.query(
    `INSERT INTO engagement_review_rounds (id, project_id, status) VALUES ($1, $2, 'open')`,
    [id("rr"), projectId],
  );
}

const questionnaire = (stars: number, extra: Record<string, string | number> = {}) => ({
  customerName: "Client Person",
  customerEmail: `client_${run}_${randomBytes(2).toString("hex")}@test.example`,
  overallStars: stars,
  metExpectations: stars,
  communication: stars,
  wouldHireAgain: "yes",
  prose: "It went well and the team kept us informed throughout.",
  attributionConsent: "name_and_org",
  googleReviewOptIn: "no",
  ...extra,
});

async function feedbackFor(contextId: string) {
  const { rows } = await pool.query(
    `SELECT overall_stars, met_expectations, communication FROM customer_feedback WHERE context_id = $1`,
    [contextId],
  );
  return rows;
}

async function adminNotificationBodies(): Promise<string[]> {
  const { rows } = await pool.query(
    `SELECT body FROM notifications WHERE user_id = $1 ORDER BY created_at`,
    [admin.id],
  );
  return rows.map((r) => r.body as string);
}

/** Await a server component, then render what it returns. */
async function render(el: Promise<unknown> | unknown): Promise<string> {
  return renderToStaticMarkup(await el);
}

// ── writers ──────────────────────────────────────────────────────

test("peer review: 5 stars is stored as 10, 1 star as 2, and the notification still says stars", async () => {
  const pid = await completedContract("Peer writer");
  await openRound(pid);

  actor = builderA;
  await peer.submitPeerReview(
    form({
      projectId: pid,
      revieweeId: builderB.id as string,
      stars: 5,
      collaboration: 5,
      craft: 5,
      reliability: 5,
      professionalism: 5,
      communication: 5,
      prose: "Delivered everything early and documented it clearly.",
    }),
  );

  // The 1-star answer used to break the 2..10 CHECK and throw.
  actor = builderB;
  await peer.submitPeerReview(
    form({
      projectId: pid,
      revieweeId: builderA.id as string,
      stars: 1,
      collaboration: 1,
      craft: 1,
      reliability: 1,
      professionalism: 1,
      communication: 1,
      prose: "Missed every handoff and never answered in the channel.",
    }),
  );

  // Every whole star in between lands on its own half-step.
  actor = admin;
  await peer.submitPeerReview(
    form({
      projectId: pid,
      revieweeId: builderA.id as string,
      stars: 4,
      collaboration: 3,
      craft: 2,
      reliability: 4,
      professionalism: 3,
      communication: 2,
      prose: "Solid work overall with a slow start on the brief.",
    }),
  );

  const { rows } = await pool.query(
    `SELECT reviewer_id, stars, collaboration, craft, reliability, professionalism, communication
       FROM peer_reviews WHERE context_id = $1`,
    [pid],
  );
  const by = (rid: unknown) => {
    const r = rows.find((x) => x.reviewer_id === rid);
    assert.ok(r, `review by ${rid} was stored`);
    return [r.stars, r.collaboration, r.craft, r.reliability, r.professionalism, r.communication];
  };
  assert.deepEqual(by(builderA.id), [10, 10, 10, 10, 10, 10]);
  assert.deepEqual(by(builderB.id), [2, 2, 2, 2, 2, 2]);
  assert.deepEqual(by(admin.id), [8, 6, 4, 8, 6, 4]);

  // The notification is prose for a person, so it keeps saying stars.
  const { rows: notes } = await pool.query(
    `SELECT user_id, body FROM notifications WHERE user_id IN ($1, $2) AND kind = 'peer_review_requested'`,
    [builderA.id, builderB.id],
  );
  const bodies = notes.map((n) => n.body as string).join("\n");
  assert.match(bodies, /a 5-star review/);
  assert.match(bodies, /a 1-star review/);
  assert.match(bodies, /a 4-star review/);
  assert.doesNotMatch(bodies, /a (10|2|8)-star review/);
});

test("peer review: anything outside 1..5 stars is still refused", async () => {
  const pid = await completedContract("Peer writer bounds");
  await openRound(pid);
  actor = builderA;
  const base = {
    projectId: pid,
    revieweeId: builderB.id as string,
    collaboration: 5,
    craft: 5,
    reliability: 5,
    professionalism: 5,
    communication: 5,
    prose: "Delivered everything early and documented it clearly.",
  };
  // 10 is a valid half-step but not a valid answer on this form, which
  // asks in whole stars. Accepting it would store 20.
  for (const stars of [0, 6, 10, 2.5]) {
    await assert.rejects(peer.submitPeerReview(form({ ...base, stars })), /1–5|whole/);
  }
});

test("peer review: submitting again revises the row, and closing the round ends it", async () => {
  const pid = await completedContract("Peer revision");
  await openRound(pid);
  actor = builderA;
  const base = {
    projectId: pid,
    revieweeId: builderB.id as string,
    collaboration: 3,
    craft: 3,
    reliability: 3,
    professionalism: 3,
    communication: 3,
  };

  await peer.submitPeerReview(
    form({ ...base, stars: 3, prose: "Fine on the build, quiet on the handoff." }),
  );
  const first = await pool.query(
    `SELECT id, stars, prose, created_at FROM peer_reviews WHERE context_id = $1`,
    [pid],
  );
  assert.equal(first.rows.length, 1);

  // Same reviewer, same person, same engagement. This used to throw
  // "You've already reviewed this teammate on this project", which
  // made a first draft permanent.
  await peer.submitPeerReview(
    form({ ...base, stars: 5, prose: "Revised: the handoff gap was on my end, not theirs." }),
  );
  const second = await pool.query(
    `SELECT id, stars, prose, created_at FROM peer_reviews WHERE context_id = $1`,
    [pid],
  );

  // One row, not two. The blend averages within each slot, so a
  // second row would weight this reviewer twice. Somebody correcting
  // themselves is not a second opinion.
  assert.equal(second.rows.length, 1);
  assert.equal(second.rows[0].id, first.rows[0].id);
  assert.equal(second.rows[0].stars, 10);
  assert.match(second.rows[0].prose as string, /^Revised:/);

  // The timestamp stays put. It records when they reviewed, and
  // moving it would make an early reviewer look like a late one on
  // every surface that orders by it.
  assert.equal(
    new Date(second.rows[0].created_at as string).getTime(),
    new Date(first.rows[0].created_at as string).getTime(),
  );

  // "Editable until closeout" means exactly until the round closes.
  await pool.query(
    `UPDATE engagement_review_rounds SET status = 'closed' WHERE project_id = $1`,
    [pid],
  );
  await assert.rejects(
    peer.submitPeerReview(form({ ...base, stars: 1, prose: "Too late to say this now." })),
    /closed/,
  );
  const third = await pool.query(`SELECT stars FROM peer_reviews WHERE context_id = $1`, [pid]);
  assert.equal(third.rows[0].stars, 10);
});

test("contract questionnaire: 5 stars is stored as 10, and the how-was-it-run block too", async () => {
  const pid = await completedContract("Contract questionnaire five");
  const { token } = await tokens.issueFeedbackToken({ contextId: pid, issuedByUserId: admin.id as string });
  actor = null;
  await feedback.submitCustomerFeedbackByLink(
    form({
      contextId: pid,
      token,
      ...questionnaire(5),
      mgmtScopeClarity: 5,
      mgmtResponsiveness: 4,
      mgmtHandlingChange: 3,
    }),
  );
  assert.deepEqual(await feedbackFor(pid), [
    { overall_stars: 10, met_expectations: 10, communication: 10 },
  ]);

  const { rows: mgmt } = await pool.query(
    `SELECT scope_clarity, responsiveness, shielded_from_churn FROM admin_reviews WHERE project_id = $1`,
    [pid],
  );
  assert.deepEqual(mgmt, [{ scope_clarity: 10, responsiveness: 8, shielded_from_churn: 6 }]);
  assert.ok((await adminNotificationBodies()).some((b) => /left a 5★ review/.test(b)));
});

test("contract questionnaire: 1 star is stored as 2 instead of breaking the CHECK", async () => {
  const pid = await completedContract("Contract questionnaire one");
  const { token } = await tokens.issueFeedbackToken({ contextId: pid, issuedByUserId: admin.id as string });
  actor = null;
  await feedback.submitCustomerFeedbackByLink(
    form({
      contextId: pid,
      token,
      ...questionnaire(1),
      mgmtScopeClarity: 1,
      mgmtResponsiveness: 1,
      // A skipped management question stays skipped, not low.
      mgmtHandlingChange: "",
    }),
  );
  assert.deepEqual(await feedbackFor(pid), [
    { overall_stars: 2, met_expectations: 2, communication: 2 },
  ]);
  // The management block is best-effort and swallowed its CHECK
  // violation, so on the old code these rows were silently lost.
  const { rows: mgmt } = await pool.query(
    `SELECT scope_clarity, responsiveness, shielded_from_churn FROM admin_reviews WHERE project_id = $1`,
    [pid],
  );
  assert.deepEqual(mgmt, [{ scope_clarity: 2, responsiveness: 2, shielded_from_churn: null }]);
  assert.ok((await adminNotificationBodies()).some((b) => /left a 1★ review/.test(b)));
});

async function deliveredOrder(): Promise<string> {
  const oid = id("o");
  await pool.query(
    `INSERT INTO orders (id, number, buyer_id, buyer_email, buyer_name, seller_id, category, status,
                         subtotal, house_fee, processing_fee, total, placed_at)
     VALUES ($1, $2, $3, $4, 'Bea Test', $5, 'service', 'delivered', 100, 10, 3, 113, now())`,
    [oid, `ORD-${oid}`, buyer.id, buyer.email, builderA.id],
  );
  return oid;
}

test("marketplace questionnaire: 5 stars is stored as 10 and 1 star as 2", async () => {
  actor = buyer;
  const five = await deliveredOrder();
  await feedback.submitBuyerFeedback(form({ orderId: five, ...questionnaire(5) }));
  assert.deepEqual(await feedbackFor(five), [
    { overall_stars: 10, met_expectations: 10, communication: 10 },
  ]);

  const one = await deliveredOrder();
  await feedback.submitBuyerFeedback(
    form({ orderId: one, ...questionnaire(1, { metExpectations: 3, communication: 2 }) }),
  );
  assert.deepEqual(await feedbackFor(one), [
    { overall_stars: 2, met_expectations: 6, communication: 4 },
  ]);
  const bodies = await adminNotificationBodies();
  assert.ok(bodies.some((b) => /left a 5★ review on the marketplace order/.test(b)));
  assert.ok(bodies.some((b) => /left a 1★ review on the marketplace order/.test(b)));
});

async function meetingMinute(): Promise<string> {
  const mid = id("cm");
  const minId = id("mm");
  await pool.query(
    `INSERT INTO calendar_meetings (id, title, starts_at, ends_at, kind, organizer_id, status, created_at, updated_at)
     VALUES ($1, 'Review call', now(), now() + interval '30 minutes', 'client', $2, 'scheduled', now(), now())`,
    [mid, admin.id],
  );
  await pool.query(
    `INSERT INTO meeting_minutes (id, meeting_id, format, routing, captured_by_user_id, captured_at, updated_at)
     VALUES ($1, $2, 'text', 'internal', $3, now(), now())`,
    [minId, mid, admin.id],
  );
  return minId;
}

test("CX-call capture: 5 stars is stored as 10 and 1 star as 2, on all three columns", async () => {
  actor = admin;
  for (const [stars, stored] of [
    [5, 10],
    [1, 2],
    [3, 6],
  ]) {
    const pid = await completedContract(`Capture ${stars}`);
    await capture.captureClientFeedbackDuringCall(
      form({
        projectId: pid,
        meetingMinuteId: await meetingMinute(),
        captureContext: "Wrap-up call",
        overallStars: stars,
        wouldHireAgain: "yes",
        clientName: "Client Person",
        clientEmail: `client_${run}@test.example`,
      }),
    );
    assert.deepEqual(await feedbackFor(pid), [
      { overall_stars: stored, met_expectations: stored, communication: stored },
    ]);
  }
  // Out of range, or a half-step typed into the whole-star box, is refused.
  for (const stars of [0, 6, 10, 4.5]) {
    const pid = await completedContract(`Capture refused ${stars}`);
    await assert.rejects(
      capture.captureClientFeedbackDuringCall(
        form({
          projectId: pid,
          meetingMinuteId: await meetingMinute(),
          captureContext: "Wrap-up call",
          overallStars: stars,
          wouldHireAgain: "yes",
          clientName: "Client Person",
          clientEmail: `client_${run}@test.example`,
        }),
      ),
      /1–5/,
    );
  }
});

// ── displays ─────────────────────────────────────────────────────
//
// Rows are inserted directly at half-step values, so these do not
// depend on the writers above. 10 is what a pre-0054 five-star row
// became after the migration doubled it.

async function insertFeedback(over: Record<string, unknown>): Promise<string> {
  const fid = id("cf");
  const row = {
    context_kind: "contract",
    context_id: id("ctx"),
    customer_name: `Display Client ${run}`,
    customer_email: `client_${run}_${randomBytes(2).toString("hex")}@test.example`,
    overall_stars: 10,
    met_expectations: 8,
    communication: 7,
    would_hire_again: true,
    prose: "Displayed feedback row for the rating scale test.",
    ...over,
  };
  const cols = Object.keys(row);
  await pool.query(
    `INSERT INTO customer_feedback (id, ${cols.join(", ")}, created_at)
     VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")}, now())`,
    [fid, ...Object.values(row)],
  );
  return fid;
}

/** The slice of a page that renders one row, found by a marker unique to it. */
function around(html: string, marker: string, span = 1500): string {
  const at = html.indexOf(marker);
  assert.ok(at >= 0, `page renders ${marker}`);
  return html.slice(Math.max(0, at - span), at + span);
}

test("admin testimonials: shows stars, not half-steps", async () => {
  const name = `Testimonial Pending ${run}`;
  await insertFeedback({ customer_name: name, overall_stars: 10, met_expectations: 8, communication: 7 });
  const pubName = `Testimonial Published ${run}`;
  await insertFeedback({
    customer_name: pubName,
    overall_stars: 9,
    published_at: new Date().toISOString(),
    published_quote: "Quoted.",
    published_for_user_id: builderA.id,
    attribution_consent: "name_and_org",
  });

  actor = admin;
  const Page = (await import("@/app/(app)/admin/testimonials/page")).default;
  const html = await render(Page());

  const pending = around(html, name, 1200);
  assert.match(pending, new RegExp(`${name} · 5★`));
  assert.match(pending, /Overall: 5★/);
  assert.match(pending, /Met expectations: 4★/);
  assert.match(pending, /Communication: 3\.5★/);
  assert.doesNotMatch(pending, /10★|Communication: 7★/);

  const published = around(html, pubName, 400);
  assert.match(published, /4\.5★/);
  assert.doesNotMatch(published, /9★/);
});

test("public profile: peer rating and testimonials show stars, not half-steps", async () => {
  // Its own reviewee, so the reviews written by the tests above do not
  // move the average.
  const subject = user(id("u"), "Pia");
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin)
     VALUES ($1, $2, $3, $4, $5, false)`,
    [subject.id, subject.email, subject.handle, subject.firstName, subject.lastName],
  );
  const pid = await completedContract("Profile display");
  for (const [reviewer, s] of [
    [builderB.id, 10],
    [admin.id, 9],
  ] as const) {
    await pool.query(
      `INSERT INTO peer_reviews (id, context_kind, context_id, reviewer_id, reviewee_id, stars,
                                 collaboration, craft, reliability, professionalism, communication, prose, created_at)
       VALUES ($1, 'contract', $2, $3, $4, $5, 8, 7, 10, 6, 10, 'Displayed peer review for the scale test.', now())`,
      [id("pr"), pid, reviewer, subject.id, s],
    );
  }
  await insertFeedback({
    customer_name: `Profile Client ${run}`,
    overall_stars: 10,
    published_at: new Date().toISOString(),
    published_quote: "They shipped.",
    published_for_user_id: subject.id,
    attribution_consent: "name_and_org",
  });

  actor = buyer; // any signed-in member sees the reputation block
  const Page = (await import("@/app/(public)/u/[handle]/page")).default;
  const html = await render(Page({ params: Promise.resolve({ handle: subject.handle }) }));

  const rep = around(html, "Peer rating", 2500);
  // mean of 10 and 9 half-steps is 9.5, which is 4.75 stars
  assert.match(rep, />4\.8★</);
  assert.match(rep, /Collaboration<\/div><div[^>]*>4\.0★/);
  assert.match(rep, /Craft<\/div><div[^>]*>3\.5★/);
  assert.match(rep, /Reliability<\/div><div[^>]*>5\.0★/);
  assert.match(rep, /Professionalism<\/div><div[^>]*>3\.0★/);
  assert.doesNotMatch(rep, /9\.5★|10\.0★|8\.0★|7\.0★/);

  assert.match(html, new RegExp(`Profile Client ${run} · 5★`));
  assert.doesNotMatch(html, new RegExp(`Profile Client ${run} · 10★`));
});

test("capture confirmation page: shows the captured stars, not half-steps", async () => {
  const token = `cfconf_${run}_${randomBytes(4).toString("hex")}`;
  await insertFeedback({
    overall_stars: 7,
    client_confirmation_status: "pending",
    client_confirmation_token: token,
  });
  actor = null;
  const Page = (await import("@/app/(public)/feedback/confirm/[token]/page")).default;
  const html = await render(Page({ params: Promise.resolve({ token }) }));
  assert.match(html, /3\.5 \/ 5/);
  assert.doesNotMatch(html, />7 \/ 5/);
});

test("admin peer reviews: shows stars, not half-steps", async () => {
  const pid = await completedContract("Admin peer display");
  await pool.query(
    `INSERT INTO peer_reviews (id, context_kind, context_id, reviewer_id, reviewee_id, stars,
                               collaboration, craft, reliability, professionalism, communication, prose, created_at)
     VALUES ($1, 'contract', $2, $3, $4, 10, 8, 7, 2, 9, 6, 'Displayed peer review for the scale test.', now())`,
    [id("pr"), pid, admin.id, builderB.id],
  );
  actor = admin;
  const Page = (await import("@/app/(app)/admin/peer-reviews/page")).default;
  const html = await render(
    Page({ searchParams: Promise.resolve({ reviewee: builderB.id as string }) }),
  );
  const row = around(html, pid, 1500);
  assert.match(row, />5<span[^>]*>\/5</);
  assert.match(row, /Craft 3\.5</);
  assert.match(row, /Collaboration 4</);
  assert.match(row, /Reliability 1</);
  assert.match(row, /Professionalism 4\.5</);
  assert.match(row, /Communication 3</);
  assert.doesNotMatch(row, />10<span|Craft 7<|Collaboration 8</);
});

test("peer review section: submitted reads as the answer, and editing brings back the form on the stored half-steps", async () => {
  const pid = await completedContract("Peer section display");
  await pool.query(
    `INSERT INTO peer_reviews (id, context_kind, context_id, reviewer_id, reviewee_id, stars,
                               collaboration, craft, reliability, prose, created_at)
     VALUES ($1, 'contract', $2, $3, $4, 9, 8, 8, 8, 'Displayed peer review for the scale test.', now())`,
    [id("pr"), pid, builderA.id, builderB.id],
  );
  const { getProjectById } = await import("@/lib/readers/projects");
  const project = await getProjectById(pid);
  assert.ok(project);
  const { PeerReviewSection } = (await import("@/components/PeerReviewSection")) as unknown as {
    PeerReviewSection: (p: unknown) => Promise<unknown>;
  };

  // ── Submitted is a state you can see (2026-12-21) ───────────
  //
  // This used to assert that a submitted review came back as the
  // same open form, filled in, which was the fix for an older
  // read-only stub that made corrections look impossible. It went
  // too far the other way: Jamar, in front of a review he had
  // already left, "I can't tell if this is posting for Ozy."
  //
  // So it reads as the answer, and the way back in is a control.
  const submitted = await render(
    PeerReviewSection({ project, user: builderA }),
  );
  assert.match(submitted, /Your review of/);
  assert.match(submitted, /Submitted/);
  assert.match(submitted, /Displayed peer review for the scale test\./);
  assert.match(submitted, /Change this review/);
  assert.match(
    submitted,
    new RegExp(`\\?edit=${builderB.id}`),
    "the edit control carries the reviewee it reopens",
  );
  // No form while it is showing the answer.
  assert.doesNotMatch(submitted, /name="prose"/);
  // Stars are drawn, never printed as the stored number.
  assert.doesNotMatch(submitted, />\s*(?:8|9|10)\s*of 5/);
  assert.match(submitted, /4\.5 of 5/);
  assert.match(submitted, /4 of 5/);

  // ── Editing brings the form back, on what was stored ─────────
  //
  // The old dropdown asked in whole stars, so a stored 9 had no
  // option to select and came back empty: a reviewer correcting a
  // 4.5 lost it. StarPicker carries the half-step itself.
  const editing = await render(
    PeerReviewSection({ project, user: builderA, editing: builderB.id }),
  );
  assert.match(editing, /name="prose"/);
  const posted = [...editing.matchAll(/name="(?:stars|collaboration|craft|reliability|professionalism|communication)" value="(\d*)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(
    posted.filter(Boolean).sort((a, b) => Number(a) - Number(b)),
    ["8", "8", "8", "9"],
    "each axis comes back on the half-step it was stored as",
  );
  assert.doesNotMatch(editing, /<option value="(?:8|9|10)"/);
});

test("client patterns: a 3-star rating counts as low, a 3.5-star one does not", async () => {
  const email = `pattern_${run}@test.example`;
  const now = new Date().toISOString();
  const rows = [6, 6, 6, 6, 7].map((overallStars, i) => ({
    ...mockFeedback.MOCK_CUSTOMER_FEEDBACK[0],
    id: `cf_pattern_${run}_${i}`,
    contextKind: "contract" as const,
    contextId: `p_pattern_${run}_${i}`,
    customerName: "Pattern Client",
    customerEmail: email,
    overallStars,
    clientConfirmationStatus: null,
    createdAt: now,
  }));
  const fixtures = [...mockFeedback.MOCK_CUSTOMER_FEEDBACK];
  mockFeedback.MOCK_CUSTOMER_FEEDBACK.push(...rows);
  try {
    const s = patterns.clientPatternForEmail(email);
    assert.ok(s);
    assert.equal(s.totalFeedback, 5);
    assert.equal(s.lowRatingsAllTime, 4);
    assert.equal(s.lowRatingsRolling, 4);
    assert.equal(s.flagged, true);

    // The fixtures (which db/seed.ts also writes to the database) are
    // 4- and 5-star rows, so as half-steps every one is 8 or 10. On the
    // whole-star scale they were 4 and 5, which read as 2 and 2.5 stars.
    for (const f of fixtures) {
      for (const v of [f.overallStars, f.metExpectations, f.communication]) {
        assert.ok(v === 8 || v === 10, `${f.id} holds half-steps, got ${v}`);
      }
    }
    const seeded = patterns
      .computeClientPatterns()
      .filter((p) => p.customerEmail !== email);
    for (const p of seeded) assert.equal(p.lowRatingsAllTime, 0, p.customerEmail);
  } finally {
    mockFeedback.MOCK_CUSTOMER_FEEDBACK.splice(
      mockFeedback.MOCK_CUSTOMER_FEEDBACK.length - rows.length,
      rows.length,
    );
  }
});
