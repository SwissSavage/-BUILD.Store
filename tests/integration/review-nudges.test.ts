/**
 * What a review nudge sends is what the reviews page previews, and an
 * admin can see how it went, against a real Postgres (#358).
 *
 * The page used to preview an email no code sent (#390), and then told
 * the admin the in-app nudge went to "everyone still owing a review"
 * while the action sent it to people who had already answered. So each
 * test here presses the real action and compares what landed, in the
 * notifications table or the mailer, with what the real page rendered.
 *
 * Runs the real remindPeersForRating, remindPmForRating,
 * remindClientForFeedback, ensureReviewRound, openReviewRound, the
 * notification writer, the feedback tokens and the admin reviews page.
 * Only the edges are stubbed: next/headers, next/cache,
 * next/navigation, the session, and the mailer, which records what it
 * was asked to send and can be told to refuse an address.
 *
 * Needs TEST_DATABASE_URL pointing at a throwaway, migrated database.
 *
 *   npm run test:integration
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
const ORIGIN = "https://fm.test";
process.env.AUTH_URL = ORIGIN;

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const tag = `[${run}]`;
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

// ── stubs at the edges ───────────────────────────────────────────
type Actor = Record<string, unknown> | null;
let actor: Actor = null;

interface SentEmail {
  to: string;
  subject: string;
  text: string;
}
let sent: SentEmail[] = [];
/** Addresses whose send should fail, as a mail server refusing them would. */
let sendFailsFor = new Set<string>();

let chase: typeof import("@/lib/chase-actions");
let rounds: typeof import("@/lib/review-round-actions");
let tokens: typeof import("@/lib/feedback-link-tokens");
let dbmod: typeof import("@/db/client");
let ReviewsPage: (props: { params: Promise<{ id: string }> }) => Promise<unknown>;
let prerenderToNodeStream: (
  el: unknown,
) => Promise<{ prelude: NodeJS.ReadableStream }>;

const user = (uid: string, first: string, isAdmin = false) => ({
  id: uid,
  handle: uid,
  email: `${uid}@test.example`,
  isAdmin,
  firstName: first,
  lastName: "Test",
  membershipTier: "member",
});
let ada: ReturnType<typeof user>;
let rob: ReturnType<typeof user>;
let ozy: ReturnType<typeof user>;
let rae: ReturnType<typeof user>;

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
    namedExports: {
      ...realEmail,
      sendTransactionalEmail: async (m: SentEmail) => {
        if (sendFailsFor.has(m.to)) {
          throw new Error(`550 mailbox unavailable: ${m.to}`);
        }
        sent.push({ to: m.to, subject: m.subject, text: m.text });
        return { id: `msg_${sent.length}` };
      },
    },
  });

  chase = await import("@/lib/chase-actions");
  rounds = await import("@/lib/review-round-actions");
  tokens = await import("@/lib/feedback-link-tokens");
  ReviewsPage = (await import("@/app/(app)/admin/contracts/[id]/reviews/page"))
    .default as unknown as typeof ReviewsPage;
  dbmod = await import("@/db/client");
  // The page nests async server components, which the static renderer
  // waits for; renderToStaticMarkup would not.
  ({ prerenderToNodeStream } = (await import("react-dom/static")) as unknown as {
    prerenderToNodeStream: typeof prerenderToNodeStream;
  });

  ada = user(id("u"), "Ada", true);
  rob = user(id("u"), "Rob", true);
  ozy = user(id("u"), "Ozy");
  rae = user(id("u"), "Rae");
  for (const u of [ada, rob, ozy, rae]) {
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
  await pool.query(`DELETE FROM peer_reviews WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM customer_feedback_tokens WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_review_rounds WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM audit_log_entries WHERE actor_user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [mine]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = dbmod as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

beforeEach(() => {
  actor = ada;
  sent = [];
  sendFailsFor = new Set();
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

/**
 * A completed contract, two Builders and two admins, with its review
 * round open unless asked otherwise. The emails that opening the round
 * sends are cleared, so `sent` holds only what a nudge sends.
 */
async function contract(label: string, { open = true } = {}) {
  const pid = id("p");
  const title = `${label} ${tag}`;
  const clientId = id("cl");
  const clientEmail = `pat_${pid}@client.example`;
  await pool.query(
    `INSERT INTO clients (id, display_name, primary_contact_name, primary_contact_email, status, created_at)
     VALUES ($1, $2, 'Pat Client', $3, 'active', now())`,
    [clientId, `Northwind ${tag}`, clientEmail],
  );
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           assigned_member_ids, admin_user_ids, client_ref_id)
     VALUES ($1, $2, 'review nudge test', 'software', 1000, 'completed', 'client_x', 'contract',
             $3, $4, $5)`,
    [pid, title, JSON.stringify([ozy.id, rae.id]), JSON.stringify([ada.id, rob.id]), clientId],
  );
  if (open) {
    const draft = await rounds.ensureReviewRound(form({ projectId: pid }));
    assert.equal(draft.ok, true, draft.message);
    const opened = await rounds.openReviewRound(form({ projectId: pid }));
    assert.equal(opened.ok, true, opened.message);
    sent = [];
  }
  return { pid, title, clientEmail };
}

async function review(pid: string, reviewer: string, reviewee: string, voided = false) {
  await pool.query(
    `INSERT INTO peer_reviews (id, context_kind, context_id, reviewer_id, reviewee_id, stars,
                               collaboration, craft, reliability, prose, created_at, voided_at)
     VALUES ($1, 'contract', $2, $3, $4, 8, 8, 8, 8, 'Solid work all the way through.', now(), $5)`,
    [id("pr"), pid, reviewer, reviewee, voided ? new Date().toISOString() : null],
  );
}

/** What a nudge put in people's notifications for this contract. */
async function notices(pid: string) {
  const { rows } = await pool.query(
    `SELECT user_id, kind, title, body, href, emailed_at FROM notifications
      WHERE href = $1 AND user_id LIKE $2 ORDER BY user_id`,
    [`/contracts/${pid}/reviews`, `%_${run}_%`],
  );
  return rows as {
    user_id: string;
    kind: string;
    title: string;
    body: string;
    href: string;
    emailed_at: string | null;
  }[];
}

async function nudgeAudits(pid: string) {
  const { rows } = await pool.query(
    `SELECT after FROM audit_log_entries
      WHERE action = 'contract.review_nudge_sent' AND resource_id = $1`,
    [pid],
  );
  return rows.map((r) => r.after as Record<string, unknown>);
}

const unescape = (s: string) =>
  s
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The admin reviews page as markup, and as the text an admin reads. */
async function page(pid: string) {
  const { prelude } = await prerenderToNodeStream(
    await ReviewsPage({ params: Promise.resolve({ id: pid }) }),
  );
  let html = "";
  for await (const chunk of prelude) html += chunk.toString();
  html = html.replace(/<!-- -->/g, "");
  return { html, text: unescape(html.replace(/<[^>]+>/g, "\n")).replace(/\n+/g, "\n") };
}

/** The notices the page says a nudge would send, with their reach. */
function previewed(html: string) {
  return [
    ...html.matchAll(
      /<li[^>]*><p class="font-medium">(.*?)<\/p><p[^>]*>(.*?)<\/p><p[^>]*>Goes to (\d+) (?:person|people)<\/p><\/li>/g,
    ),
  ].map((m) => ({ title: unescape(m[1]), body: unescape(m[2]), reaches: Number(m[3]) }));
}

/** Nudge buttons offered in Outstanding. */
const nudgeButtons = (text: string) =>
  text.split("\n").filter((l) => l.trim() === "Nudge").length;

const sorted = (xs: string[]) => [...xs].sort();

// ── the member nudges ────────────────────────────────────────────

test("the peer nudge reaches only people who still owe that review, in the words the page previewed", async () => {
  const { pid } = await contract("Peer nudge");
  // Rob has answered. Rae has not, and she is a Builder: admins are
  // never emailed notifications, so only a Builder among the people
  // nudged can show that this one stays in the app.
  await review(pid, rob.id, ozy.id);

  const before = previewed((await page(pid)).html);
  const preview = before.find((p) => p.title === "Review needed for Ozy T.");
  assert.ok(preview, `no preview for Ozy in ${JSON.stringify(before)}`);

  await chase.remindPeersForRating(form({ projectId: pid, contributorId: ozy.id }));

  const got = await notices(pid);
  assert.deepEqual(
    got.map((n) => n.user_id),
    sorted([ada.id, rae.id]),
    "Rob has answered and Ozy is the person reviewed, so neither is asked",
  );
  assert.equal(preview.reaches, got.length, "the page counted the people it reached");
  for (const n of got) {
    assert.equal(n.title, preview.title);
    assert.equal(n.body, preview.body);
    assert.equal(n.kind, "peer_review_requested");
    assert.equal(n.emailed_at, null);
  }
  assert.deepEqual(sent, [], "the page says it is not an email");
  assert.deepEqual(await nudgeAudits(pid), [
    { kind: "chase_peer_reviews", target: ozy.id, recipients: 2 },
  ]);
});

test("once everyone has reviewed a Builder there is no button, no preview, and the action refuses", async () => {
  const { pid } = await contract("All in");
  // Rob's was voided. It was still his answer, and submitting again
  // would only revise the voided row.
  await review(pid, rae.id, ozy.id);
  await review(pid, ada.id, ozy.id);
  await review(pid, rob.id, ozy.id, true);

  const open = await page(pid);
  assert.deepEqual(
    previewed(open.html).map((p) => p.title),
    ["Review needed for Rae T.", `Your rating of All in ${tag} is still open`],
  );
  assert.equal(nudgeButtons(open.text), 3, "Rae, and the rating on each admin's row");

  await assert.rejects(
    chase.remindPeersForRating(form({ projectId: pid, contributorId: ozy.id })),
    /Everyone on this engagement has already reviewed Ozy T\./,
  );
  assert.deepEqual(await notices(pid), []);
  assert.deepEqual(await nudgeAudits(pid), []);
});

test("the engagement rating nudge matches its preview and stops once the rating is in", async () => {
  const { pid, title } = await contract("Rating nudge");
  const preview = previewed((await page(pid)).html).find((p) =>
    p.title.startsWith("Your rating of"),
  );
  assert.ok(preview);

  await chase.remindPmForRating(form({ projectId: pid }));
  const got = await notices(pid);
  assert.deepEqual(got.map((n) => n.user_id), sorted([ada.id, rob.id]));
  assert.equal(preview.reaches, 2);
  for (const n of got) {
    assert.equal(n.title, `Your rating of ${title} is still open`);
    assert.equal(n.title, preview.title);
    assert.equal(n.body, preview.body);
  }

  for (const reviewer of [ada, rob, rae]) await review(pid, reviewer.id, ozy.id);
  for (const reviewer of [ada, rob, ozy]) await review(pid, reviewer.id, rae.id);
  await pool.query(`UPDATE projects SET pm_engagement_rating = 8 WHERE id = $1`, [pid]);

  const done = await page(pid);
  assert.deepEqual(previewed(done.html), []);
  assert.match(done.text, /Every answer from the people on this engagement is in/);
  assert.equal(nudgeButtons(done.text), 0);
  await assert.rejects(
    chase.remindPmForRating(form({ projectId: pid })),
    /engagement rating is already in/,
  );
  assert.equal((await notices(pid)).length, 2, "nothing more was sent");
});

test("no nudge goes out before the round is open", async () => {
  const { pid, clientEmail } = await contract("Shut", { open: false });
  await assert.rejects(
    chase.remindPeersForRating(form({ projectId: pid, contributorId: ozy.id })),
    /No review round is open/,
  );
  await assert.rejects(
    chase.remindClientForFeedback(form({ projectId: pid, clientEmail })),
    /No review round is open/,
  );
  assert.deepEqual(await notices(pid), []);
  assert.deepEqual(sent, []);
  assert.deepEqual(await nudgeAudits(pid), []);
});

// ── the client nudge ─────────────────────────────────────────────

test("the client nudge sends the previewed email with a link that works", async () => {
  const { pid, clientEmail } = await contract("Client nudge");
  const { html } = await page(pid);

  await chase.remindClientForFeedback(form({ projectId: pid, clientEmail }));

  assert.equal(sent.length, 1);
  const [mail] = sent;
  assert.equal(mail.to, clientEmail);
  const link = mail.text.match(/https?:\/\/\S+/g) ?? [];
  assert.equal(link.length, 1, `expected exactly one link in:\n${mail.text}`);
  const sentUrl = new URL(link[0]);
  const token = sentUrl.searchParams.get("token");
  assert.ok(token, "the link carries a token");
  assert.equal(`${sentUrl.origin}${sentUrl.pathname}`, `${ORIGIN}/contracts/${pid}/feedback`);
  const resolved = await tokens.resolveFeedbackToken(token, pid);
  assert.equal(resolved.ok, true, JSON.stringify(resolved));

  // Word for word, apart from the token the preview cannot know.
  const page_ = unescape(html);
  assert.ok(page_.includes(mail.subject), `subject not previewed: ${mail.subject}`);
  const asPreviewed = mail.text.replace(sentUrl.search, "");
  assert.ok(page_.includes(asPreviewed), `body not previewed:\n${asPreviewed}`);

  const after_ = await page(pid);
  assert.doesNotMatch(after_.text, /did not arrive/);
  assert.equal((await nudgeAudits(pid)).length, 1);
});

test("a client nudge the mail server refuses is reported to the admin and shown on the page", async () => {
  const { pid, clientEmail } = await contract("Client bounce");
  assert.doesNotMatch((await page(pid)).text, /did not arrive/);
  sendFailsFor = new Set([clientEmail]);

  await assert.rejects(
    chase.remindClientForFeedback(form({ projectId: pid, clientEmail })),
    /550 mailbox unavailable/,
    "the admin sees the failure rather than a nudge that looks sent",
  );

  assert.deepEqual(sent, []);
  assert.deepEqual(await nudgeAudits(pid), [], "nothing is recorded as sent");
  const { text } = await page(pid);
  assert.match(text, /1 request did not arrive/);
  assert.ok(text.includes(clientEmail));
  assert.ok(text.includes(`550 mailbox unavailable: ${clientEmail}`));
});
