/**
 * The review invitation a client is emailed opens the questionnaire,
 * end to end against a real Postgres (#357, fixed in #388).
 *
 * openReviewRound used to email clients `/contracts/<id>/feedback`
 * with no token. The page resolves a token from the query string and
 * says "This link isn't valid" without one, and the recipient row was
 * still written `delivered`, so the gate opened on a round whose client
 * could never answer. Their slot carries 0.4 of the blend.
 *
 * These tests do what a client does: take the link out of the email
 * that was actually sent, open the real feedback page with it, and
 * submit through the real action. Then they check the two failures the
 * issue names, a token that cannot be minted and a send that fails,
 * stay visible on the recipient row and keep the round shut.
 *
 * Runs the real ensureReviewRound, openReviewRound, issueFeedbackToken,
 * resolveFeedbackToken, the feedback page and submitCustomerFeedbackByLink.
 * Only the edges are stubbed: next/headers, next/cache, next/navigation,
 * the session, the mailer (which records what it was asked to send),
 * and HubSpot itself, at the network.
 *
 * HUBSPOT AT THE NETWORK, NOT THE MODULE
 *
 * The first version replaced contactEmailsForCompany with mock.module.
 * It passed on Node 24 and failed in CI, which runs Node 22. On Node 22
 * a module mock reaches static imports but not a dynamic import(), and
 * openReviewRound loads crm-stub with `await import(...)` inside the
 * function. So the real function ran with no token, returned [], and
 * the HubSpot contact silently dropped out of the round. Here crm-stub
 * stays real, a placeholder token makes it call out, and fetch answers
 * the two HubSpot calls it makes. That works on either Node, and it
 * runs the real parsing of HubSpot's reply rather than skipping it.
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
// openReviewRound builds its links from this.
const ORIGIN = "https://fm.test";
process.env.AUTH_URL = ORIGIN;
// Not a credential. crm-stub reads this at import and only calls
// HubSpot when it is set; every call it makes is answered by the fetch
// stub below and never leaves the machine.
process.env.HUBSPOT_ACCESS_TOKEN = "test-placeholder-not-a-token";
const HUBSPOT = "https://api.hubapi.com";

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
/** Everything the mailer was asked to send, in order. */
let sent: SentEmail[] = [];
/** Addresses whose send should fail, as a mail server refusing them would. */
let sendFailsFor = new Set<string>();
/** Recipients for whom minting a feedback token should throw. */
let mintFailsFor = new Set<string>();
/** What HubSpot answers for the client company's contacts. */
let hubspotContacts: string[] = [];
/** HubSpot calls the fetch stub did not recognise. Should stay empty. */
let unexpectedHubspot: string[] = [];

let rounds: typeof import("@/lib/review-round-actions");
let feedback: typeof import("@/lib/customer-feedback-actions");
let gate: typeof import("@/lib/readers/review-rounds");
let FeedbackPage: (props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ token?: string }>;
}) => Promise<unknown>;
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
let admin: ReturnType<typeof user>;
let builderA: ReturnType<typeof user>;
let builderB: ReturnType<typeof user>;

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
  // HubSpot, answered at the network. The association list gives one
  // contact id per address, and the batch read returns their emails.
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!u.startsWith(HUBSPOT)) return realFetch(input, init);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    if (/\/crm\/v3\/objects\/companies\/[^/]+\/associations\/contacts/.test(u)) {
      return json({ results: hubspotContacts.map((_, i) => ({ id: `hs_contact_${i}` })) });
    }
    if (u.endsWith("/crm/v3/objects/contacts/batch/read")) {
      const ids = (JSON.parse(String(init?.body)).inputs as { id: string }[]).map((x) => x.id);
      return json({
        results: ids.map((cid) => ({ id: cid, properties: { email: hubspotContacts[Number(cid.split("_").pop())] } })),
      });
    }
    unexpectedHubspot.push(`${init?.method ?? "GET"} ${u}`);
    return new Response("not stubbed", { status: 404 });
  }) as typeof fetch;
  // A pass-through: the real issue, resolve and spend run every time.
  // Only a recipient named in mintFailsFor has the mint refused, the
  // way a database error inside issueFeedbackToken would refuse it.
  const realTokens = await import("@/lib/feedback-link-tokens");
  mock.module("@/lib/feedback-link-tokens", {
    namedExports: {
      ...realTokens,
      issueFeedbackToken: async (
        input: Parameters<typeof realTokens.issueFeedbackToken>[0],
      ) => {
        if (input.recipientEmail && mintFailsFor.has(input.recipientEmail)) {
          throw new Error("could not mint a feedback link: connection reset");
        }
        return realTokens.issueFeedbackToken(input);
      },
    },
  });

  rounds = await import("@/lib/review-round-actions");
  feedback = await import("@/lib/customer-feedback-actions");
  gate = await import("@/lib/readers/review-rounds");
  FeedbackPage = (await import("@/app/(app)/contracts/[id]/feedback/page"))
    .default as unknown as typeof FeedbackPage;
  dbmod = await import("@/db/client");
  ({ renderToStaticMarkup } = (await import("react-dom/server")) as unknown as {
    renderToStaticMarkup: (el: unknown) => string;
  });

  admin = user(id("u"), "Ada", true);
  builderA = user(id("u"), "Ozy");
  builderB = user(id("u"), "Rae");
  for (const u of [admin, builderA, builderB]) {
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
  await pool.query(`DELETE FROM customer_feedback WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM customer_feedback_tokens WHERE context_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM engagement_review_rounds WHERE project_id IN ${inMine}`, [mine]);
  await pool.query(`DELETE FROM audit_log WHERE actor_user_id LIKE $1`, [`%_${run}_%`]).catch(() => {});
  await pool.query(`DELETE FROM notifications WHERE user_id LIKE $1`, [`%_${run}_%`]);
  await pool.query(`DELETE FROM projects WHERE title LIKE $1`, [mine]);
  await pool.query(`DELETE FROM clients WHERE display_name LIKE $1`, [mine]);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, [`%_${run}_%`]);
  await pool.end();
  const { pool: appPool } = dbmod as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

beforeEach(() => {
  actor = admin;
  sent = [];
  sendFailsFor = new Set();
  mintFailsFor = new Set();
  hubspotContacts = [];
  unexpectedHubspot = [];
});

// ── helpers ──────────────────────────────────────────────────────
const form = (fields: Record<string, string | number | undefined>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v !== undefined) f.set(k, String(v));
  return f;
};

const clientEmail = (who: string) => `${who}_${run}@client.example`;

/**
 * A completed contract with two Builders, an admin, and a client whose
 * primary contact is on file locally and whose other contacts come
 * from HubSpot, which is how openReviewRound finds them.
 */
async function completedContract(label: string, primaryContact: string) {
  const clientId = id("cl");
  await pool.query(
    `INSERT INTO clients (id, display_name, hubspot_company_id, primary_contact_name,
                          primary_contact_email, status, created_at)
     VALUES ($1, $2, $3, 'Pat Client', $4, 'active', now())`,
    [clientId, `Northwind ${tag}`, `hs_${run}_${randomBytes(2).toString("hex")}`, primaryContact],
  );
  const pid = id("p");
  const title = `${label} ${tag}`;
  await pool.query(
    `INSERT INTO projects (id, title, description, industry, budget, status, client_id, kind,
                           assigned_member_ids, admin_user_ids, client_ref_id)
     VALUES ($1, $2, 'review round test', 'software', 1000, 'completed', 'client_x', 'contract',
             $3, $4, $5)`,
    [pid, title, JSON.stringify([builderA.id, builderB.id]), JSON.stringify([admin.id]), clientId],
  );
  return { pid, title };
}

/** Start the draft and open it, as the admin does from the round panel. */
async function openRound(pid: string) {
  actor = admin;
  const draft = await rounds.ensureReviewRound(form({ projectId: pid }));
  assert.equal(draft.ok, true, draft.message);
  const opened = await rounds.openReviewRound(form({ projectId: pid }));
  assert.equal(opened.ok, true, opened.message);
  return opened;
}

/** The one link in an email body, read the way a mail client finds it. */
function linkIn(text: string): URL {
  const found = text.match(/https?:\/\/\S+/g) ?? [];
  assert.equal(found.length, 1, `expected exactly one link in:\n${text}`);
  return new URL(found[0]);
}

/** Open a link on the real feedback page, the way the client's browser would. */
async function openLink(link: URL): Promise<string> {
  const m = link.pathname.match(/^\/contracts\/([^/]+)\/feedback$/);
  assert.ok(m, `not a feedback link: ${link}`);
  const token = link.searchParams.get("token") ?? undefined;
  actor = null; // the client has no session
  try {
    return renderToStaticMarkup(
      await FeedbackPage({
        params: Promise.resolve({ id: decodeURIComponent(m[1]) }),
        searchParams: Promise.resolve(token === undefined ? {} : { token }),
      }),
    );
  } finally {
    actor = admin;
  }
}

async function recipients(pid: string) {
  const { rows } = await pool.query(
    `SELECT r.email, r.kind, r.delivery_status, r.delivery_error, r.delivered_at
       FROM engagement_review_recipients r
       JOIN engagement_review_rounds o ON o.id = r.round_id
      WHERE o.project_id = $1
      ORDER BY r.kind, r.email`,
    [pid],
  );
  return rows;
}

async function tokensFor(pid: string) {
  const { rows } = await pool.query(
    `SELECT token, recipient_email, used_at, revoked_at, context_kind
       FROM customer_feedback_tokens WHERE context_id = $1 ORDER BY recipient_email`,
    [pid],
  );
  return rows;
}

const INVALID = /This link isn(&#x27;|')t valid/;
const questionnaireFor = (title: string) =>
  new RegExp(`How did ${title.replace(/[[\]]/g, "\\$&")} land\\?`);

// ── the tests ────────────────────────────────────────────────────

test("each client contact is emailed their own link, and following it opens the questionnaire and takes an answer", async () => {
  const primary = clientEmail("pat");
  const second = clientEmail("sam");
  hubspotContacts = [second];
  const { pid, title } = await completedContract("Client link", primary);

  await openRound(pid);
  assert.deepEqual(unexpectedHubspot, [], "a HubSpot call the stub does not answer");

  // Who was written to: both Builders, the admin, both client contacts.
  const to = sent.map((m) => m.to).sort();
  assert.deepEqual(to, [admin.email, builderA.email, builderB.email, primary, second].sort());

  // Members are sent to the reviews page, which their session gates.
  // Under /contracts since 2026-12-21: a contract is not a project, and
  // its sub routes stopped being filed under one.
  for (const m of sent.filter((s) => !s.to.endsWith("@client.example"))) {
    assert.equal(linkIn(m.text).href, `${ORIGIN}/contracts/${pid}/reviews`);
  }

  // Each client gets the feedback page with a token of their own.
  const clientMail = sent.filter((s) => s.to.endsWith("@client.example"));
  assert.equal(clientMail.length, 2);
  const links = new Map(clientMail.map((m) => [m.to, linkIn(m.text)]));
  for (const link of links.values()) {
    assert.equal(link.origin, ORIGIN);
    assert.equal(link.pathname, `/contracts/${pid}/feedback`);
    assert.ok(link.searchParams.get("token"), `no token in ${link}`);
  }
  const tokenOf = (e: string) => links.get(e)!.searchParams.get("token")!;
  assert.notEqual(tokenOf(primary), tokenOf(second), "two contacts share one link");

  // The tokens on record are the ones in the emails, one per contact,
  // and minting the second did not revoke the first.
  assert.deepEqual(
    (await tokensFor(pid)).map((t) => [t.recipient_email, t.token, t.used_at, t.revoked_at, t.context_kind]),
    [
      [primary, tokenOf(primary), null, null, "contract"],
      [second, tokenOf(second), null, null, "contract"],
    ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  );

  // Every recipient is delivered, so reviewing is open.
  const rs = await recipients(pid);
  assert.equal(rs.length, 5);
  assert.ok(rs.every((r) => r.delivery_status === "delivered" && r.delivered_at), JSON.stringify(rs));
  const state = await gate.reviewGateState(pid);
  assert.equal(state.reason, "open");
  assert.equal(state.open, true);

  // Following each emailed link lands on the questionnaire.
  for (const [email, link] of links) {
    const html = await openLink(link);
    assert.match(html, questionnaireFor(title), `${email}'s link did not open the questionnaire`);
    assert.doesNotMatch(html, INVALID, `${email}'s link was refused`);
  }

  // The same address without its token is what the email used to
  // carry. It is refused, which is the dead end #357 describes.
  const bare = new URL(links.get(primary)!.href);
  bare.search = "";
  assert.match(await openLink(bare), INVALID);

  // The link is a credential for this contract only.
  const other = await completedContract("Another contract", clientEmail("other"));
  const elsewhere = new URL(links.get(primary)!.href);
  elsewhere.pathname = `/contracts/${other.pid}/feedback`;
  assert.match(await openLink(elsewhere), INVALID);

  // The client answers through the emailed link, with the token the
  // page carries into the form.
  actor = null;
  await feedback.submitCustomerFeedbackByLink(
    form({
      contextId: pid,
      token: tokenOf(primary),
      customerName: "Pat Client",
      customerEmail: primary,
      overallStars: 5,
      metExpectations: 5,
      communication: 4,
      wouldHireAgain: "yes",
      prose: "They kept us informed and shipped what they said they would.",
      attributionConsent: "name_and_org",
      googleReviewOptIn: "no",
    }),
  );
  actor = admin;

  const { rows: answers } = await pool.query(
    `SELECT customer_email, overall_stars FROM customer_feedback WHERE context_id = $1`,
    [pid],
  );
  assert.deepEqual(answers, [{ customer_email: primary, overall_stars: 10 }]);

  // The link is spent, and says so rather than calling itself invalid.
  const spent = (await tokensFor(pid)).find((t) => t.recipient_email === primary)!;
  assert.ok(spent.used_at, "the token was not spent");
  const again = await openLink(links.get(primary)!);
  assert.match(again, /This link has already been used/);
});

test("a client link that cannot be minted marks that contact failed with the reason, sends them nothing, and keeps the round shut", async () => {
  const primary = clientEmail("pat");
  const second = clientEmail("sam");
  hubspotContacts = [second];
  const { pid, title } = await completedContract("Mint fails", primary);
  mintFailsFor = new Set([second]);

  await openRound(pid);

  // Nothing went to the contact whose link could not be made. An
  // email without a working link is the bug, not a fallback.
  assert.ok(!sent.some((m) => m.to === second), "an email went out with no link behind it");
  assert.equal(
    sent.filter((m) => m.to.endsWith("@client.example")).map((m) => m.to).join(),
    primary,
  );

  const rs = await recipients(pid);
  const failed = rs.find((r) => r.email === second)!;
  assert.equal(failed.kind, "client");
  assert.equal(failed.delivery_status, "failed");
  assert.match(failed.delivery_error, /could not mint a feedback link/);
  assert.equal(failed.delivered_at, null);
  assert.ok(
    rs.filter((r) => r.email !== second).every((r) => r.delivery_status === "delivered"),
    JSON.stringify(rs),
  );

  // Reviewing does not start on a round a client cannot answer.
  const state = await gate.reviewGateState(pid);
  assert.equal(state.open, false);
  assert.equal(state.reason, "awaiting_delivery");
  assert.deepEqual(state.waitingOn.map((w) => w.email), [second]);

  // The contact who was reached still has a working link, and no
  // token exists for the one who was not.
  const toPrimary = sent.find((m) => m.to === primary)!;
  assert.match(await openLink(linkIn(toPrimary.text)), questionnaireFor(title));
  assert.deepEqual((await tokensFor(pid)).map((t) => t.recipient_email), [primary]);
});

test("a client invitation the mail server refuses is recorded failed with its reason, and the round stays shut", async () => {
  const primary = clientEmail("pat");
  const { pid } = await completedContract("Send fails", primary);
  sendFailsFor = new Set([primary]);

  await openRound(pid);

  const rs = await recipients(pid);
  const failed = rs.find((r) => r.email === primary)!;
  assert.equal(failed.kind, "client");
  assert.equal(failed.delivery_status, "failed");
  assert.match(failed.delivery_error, /550 mailbox unavailable/);
  assert.equal(failed.delivered_at, null);

  const state = await gate.reviewGateState(pid);
  assert.equal(state.open, false);
  assert.equal(state.reason, "awaiting_delivery");
  assert.deepEqual(state.waitingOn.map((w) => w.email), [primary]);

  // Every member was still reached. One refusal does not stop the pass.
  assert.deepEqual(
    rs.filter((r) => r.kind === "member").map((r) => r.delivery_status),
    ["delivered", "delivered", "delivered"],
  );
});
