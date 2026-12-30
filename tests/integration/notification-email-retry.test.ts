/**
 * A member email that failed to send is sent later, once, and only if
 * it should still go, against a real Postgres (#356).
 *
 * The notification writer used to log a failed send and forget it. The
 * member still had the notice in the app, and heard nothing unless they
 * opened it.
 *
 * Runs the real notify, notifyMany, retryNotificationEmails, the real
 * EPK revision action and the real daily sweep route. Only the edges
 * are stubbed: next/*, the session, the sweep's other jobs, and the
 * mailer, which records what it was asked to send and can be told to
 * refuse, or to hang.
 *
 * Test files share one database and run side by side, so every check
 * here reads this run's own rows, and rows are made due by moving
 * their own email_retry_at into the past.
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
process.env.AUTH_URL = "https://fm.test";
process.env.CRON_SECRET = "cron_test_secret";

const pool = new Pool({ connectionString: url });
const run = randomBytes(4).toString("hex");
const id = (p: string) => `${p}_${run}_${randomBytes(3).toString("hex")}`;

interface Mail {
  to: string;
  subject: string;
  text: string;
}
let sent: Mail[] = [];
/** Every address the mailer was asked for, whether or not it accepted. */
let tried: string[] = [];
/** What the mail server does with a message. The default accepts it. */
let server: (m: Mail) => Promise<void> = async () => {};
const down = async () => {
  throw new Error("connect ECONNREFUSED 203.0.113.9:587");
};

let admin: { id: string; isAdmin: boolean; firstName: string; lastName: string; membershipTier: string };
let writer: typeof import("@/lib/writers/notifications");
let epk: typeof import("@/lib/artist-epk-actions");
let cron: typeof import("@/app/api/cron/sweep-milestones/route");
let dbmod: typeof import("@/db/client");
/** Makes the first of the sweep's other jobs throw. */
let milestoneSweepFails = false;

before(async () => {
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
    },
  });
  const realAuth = await import("@/lib/auth-stub");
  mock.module("@/lib/auth-stub", {
    namedExports: {
      ...realAuth,
      getCurrentUser: async () => admin,
      requireAdmin: async () => admin,
    },
  });
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: {
      ...realEmail,
      sendTransactionalEmail: async (m: Mail) => {
        tried.push(m.to);
        await server(m);
        sent.push({ to: m.to, subject: m.subject, text: m.text });
      },
    },
  });
  // The sweep's other jobs walk every row in the shared database, so
  // the route is run with them stubbed.
  mock.module("@/lib/milestone-core", {
    namedExports: {
      runMilestoneSweep: async () => {
        if (milestoneSweepFails) throw new Error("milestone sweep failed");
        return { preDuePings: 0, overduePings: 0, scanned: 0 };
      },
      runWeeklyProjectRollup: async () => ({ digestsSent: 0 }),
    },
  });
  mock.module("@/lib/agreement-renewal-actions", {
    namedExports: { runAgreementRenewalSweep: async () => ({}) },
  });
  mock.module("@/lib/fraud-scan", { namedExports: { runFraudScan: async () => ({}) } });
  mock.module("@/lib/disclosure-sweep", {
    namedExports: { runDisclosureSweep: async () => ({ scanned: 0, hidden: 0 }) },
  });
  mock.module("@/lib/project-retention-sweep", {
    namedExports: { purgeExpiredProjects: async () => ({}) },
  });
  mock.module("@/lib/writers/mvp-score", {
    namedExports: { recomputeAllMvpScores: async () => ({ recomputed: 0 }) },
  });

  writer = await import("@/lib/writers/notifications");
  epk = await import("@/lib/artist-epk-actions");
  cron = await import("@/app/api/cron/sweep-milestones/route");
  dbmod = await import("@/db/client");

  const a = await person("Ada", { admin: true });
  admin = { id: a.id, isAdmin: true, firstName: "Ada", lastName: "Test", membershipTier: "member" };
});

after(async () => {
  const mine = [`%_${run}_%`];
  await pool.query(`DELETE FROM audit_log_entries WHERE actor_user_id LIKE $1`, mine);
  await pool.query(`DELETE FROM users WHERE id LIKE $1`, mine);
  await pool.end();
  const { pool: appPool } = dbmod as unknown as { pool?: { end: () => Promise<void> } };
  await appPool?.end?.();
});

beforeEach(() => {
  sent = [];
  tried = [];
  server = async () => {};
  milestoneSweepFails = false;
  // The writer logs every failure it swallows, by design.
  mock.method(console, "error", () => {});
  mock.method(console, "info", () => {});
});

// ── helpers ──────────────────────────────────────────────────────
async function person(first: string, opts: { admin?: boolean; email?: boolean } = {}) {
  const uid = id("u");
  const email = `${uid}@test.example`;
  await pool.query(
    `INSERT INTO users (id, email, handle, first_name, last_name, is_admin, email_notifications_enabled)
     VALUES ($1, $2, $1, $3, 'Test', $4, $5)`,
    [uid, email, first, opts.admin ?? false, opts.email ?? true],
  );
  return { id: uid, email };
}

const change = {
  kind: "profile_disclosure_fix" as const,
  title: "Your profile text needs an edit",
  body: "Take the phone number out of your bio.",
  href: "/profile/edit/identity",
};

interface Row {
  id: string;
  kind: string;
  emailed: boolean;
  owed: boolean;
  wait_minutes: number | null;
}
async function rowsOf(userId: string): Promise<Row[]> {
  const { rows } = await pool.query(
    `SELECT id, kind, emailed_at IS NOT NULL AS emailed, email_retry_at IS NOT NULL AS owed,
            EXTRACT(EPOCH FROM email_retry_at - now())::float / 60 AS wait_minutes
       FROM notifications WHERE user_id = $1 ORDER BY created_at, id`,
    [userId],
  );
  return rows;
}
async function onlyRow(userId: string): Promise<Row> {
  const rows = await rowsOf(userId);
  assert.equal(rows.length, 1, "the member has exactly one notice in the app");
  return rows[0];
}
/** Let the wait run out. Far enough back that these rows go first. */
async function makeDue(...userIds: string[]) {
  await pool.query(
    `UPDATE notifications SET email_retry_at = '2000-01-01'
      WHERE user_id = ANY($1) AND email_retry_at IS NOT NULL`,
    [userIds],
  );
}
const mailTo = (email: string) => sent.filter((m) => m.to === email);
const triesTo = (email: string) => tried.filter((t) => t === email).length;
async function until(what: string, ok: () => Promise<boolean> | boolean) {
  // By the clock, so a slow database gets its time. setImmediate,
  // because one test here stops setTimeout.
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    if (await ok()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`never happened: ${what}`);
}

// ── tests ────────────────────────────────────────────────────────

// First in the file: the writer keeps one timer at a time, so a timer
// started by an earlier test would be on the real clock.
test("a failed email is tried again 15 minutes later without waiting for the daily sweep", async () => {
  const m = await person("Mia");
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    server = down;
    await writer.notify({ userId: m.id, ...change });
    await makeDue(m.id);
    server = async () => {};

    mock.timers.tick(14 * 60_000);
    await new Promise((r) => setImmediate(r));
    assert.equal(triesTo(m.email), 1, "nothing before the 15 minutes are up");

    mock.timers.tick(60_000);
    await until("the email is sent and stamped", async () => (await onlyRow(m.id)).emailed);
    assert.equal(mailTo(m.email).length, 1);
  } finally {
    mock.timers.reset();
  }
});

test("mail server down: the change request stands, and the daily sweep sends its email once the server is back", async () => {
  const m = await person("Mia");
  await pool.query(
    `INSERT INTO artist_epks (user_id, status, bio_short, created_at, updated_at)
     VALUES ($1, 'submitted', 'Bio', now(), now())`,
    [m.id],
  );
  const f = new FormData();
  f.set("userId", m.id);
  f.set("adminRevisionNote", "Please swap the hero image for a wider one.");

  server = down;
  await epk.requestEpkRevision(f);

  const { rows } = await pool.query(`SELECT status FROM artist_epks WHERE user_id = $1`, [m.id]);
  assert.equal(rows[0].status, "needs_revision", "the action is not undone by the failed email");
  let row = await onlyRow(m.id);
  assert.equal(row.emailed, false);
  assert.equal(row.owed, true, "the email is still owed");
  assert.ok(row.wait_minutes! > 14 && row.wait_minutes! <= 15.1, `tried again in 15 minutes, not ${row.wait_minutes}`);

  server = async () => {};
  await makeDue(m.id);
  const res = await cron.GET(
    new Request("https://fm.test/api/cron/sweep-milestones", {
      headers: { authorization: "Bearer cron_test_secret" },
    }),
  );
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.ok(body.notificationEmailRetry.sent >= 1, JSON.stringify(body.notificationEmailRetry));

  const [mail, ...more] = mailTo(m.email);
  assert.equal(more.length, 0);
  assert.equal(mail.subject, "EPK needs revision");
  assert.match(mail.text, /https:\/\/fm\.test\/profile\/epk/);
  assert.match(mail.text, /We wrote this on \d+ \w+ at \d\d:\d\d UTC and it was delayed/);
  row = await onlyRow(m.id);
  assert.equal(row.emailed, true);
  assert.equal(row.owed, false);

  // Nothing left to send: another run does not repeat it.
  await writer.retryNotificationEmails();
  assert.equal(mailTo(m.email).length, 1);
});

test("the sweep still retries emails on a day when another of its jobs throws", async () => {
  const m = await person("Mia");
  server = down;
  await writer.notify({ userId: m.id, ...change });
  server = async () => {};
  await makeDue(m.id);
  milestoneSweepFails = true;
  await assert.rejects(
    cron.GET(
      new Request("https://fm.test/api/cron/sweep-milestones", {
        headers: { authorization: "Bearer cron_test_secret" },
      }),
    ),
    /milestone sweep failed/,
  );
  assert.equal(mailTo(m.email).length, 1);
});

test("a failed recipient lookup leaves the email owed", async () => {
  const m = await person("Mia");
  const lookup = mock.method(dbmod.db, "select", () => {
    throw new Error("Connection terminated unexpectedly");
  });
  await writer.notify({ userId: m.id, ...change });
  lookup.mock.restore();
  assert.equal(triesTo(m.email), 0);
  assert.equal((await onlyRow(m.id)).owed, true);

  await makeDue(m.id);
  await writer.retryNotificationEmails();
  assert.equal(mailTo(m.email).length, 1);
  assert.equal((await onlyRow(m.id)).emailed, true);
});

test("an email interrupted before it was sent is still owed, and is not taken while a send may be running", async () => {
  const m = await person("Mia");
  let giveUp: (e: Error) => void = () => {};
  server = () => new Promise<void>((_, reject) => (giveUp = reject));
  // Never settles, as when the process is killed mid-send.
  const interrupted = writer.notify({ userId: m.id, ...change });
  await until("the first try reaches the mail server", () => triesTo(m.email) === 1);
  server = async () => {};

  await writer.retryNotificationEmails();
  assert.equal(triesTo(m.email), 1, "a send in progress is left alone");

  await makeDue(m.id);
  await writer.retryNotificationEmails();
  assert.equal(mailTo(m.email).length, 1);
  assert.equal((await onlyRow(m.id)).emailed, true);

  giveUp(new Error("socket closed"));
  await interrupted;
  assert.equal((await onlyRow(m.id)).owed, false, "the late failure does not make it owed again");
});

test("a retry goes by the member's settings now: opted out is dropped for good, a new address is used", async () => {
  const [out, moved] = [await person("Oli"), await person("Mo")];
  server = down;
  for (const m of [out, moved]) await writer.notify({ userId: m.id, ...change });
  server = async () => {};

  const newAddress = `new_${moved.email}`;
  await pool.query(`UPDATE users SET email_notifications_enabled = false WHERE id = $1`, [out.id]);
  await pool.query(`UPDATE users SET email = $2 WHERE id = $1`, [moved.id, newAddress]);
  await makeDue(out.id, moved.id);
  await writer.retryNotificationEmails();

  assert.equal(mailTo(out.email).length, 0);
  assert.equal(mailTo(moved.email).length, 0);
  assert.equal(mailTo(newAddress).length, 1);
  const row = await onlyRow(out.id);
  assert.equal(row.emailed, false);
  assert.equal(row.owed, false);

  // Turning email back on does not bring old notices with it.
  await pool.query(`UPDATE users SET email_notifications_enabled = true WHERE id = $1`, [out.id]);
  await writer.retryNotificationEmails();
  assert.equal(mailTo(out.email).length, 0);
});

test("a notice the member has read in the app is not emailed afterwards", async () => {
  const m = await person("Mia");
  server = down;
  await writer.notify({ userId: m.id, ...change });
  server = async () => {};
  await pool.query(`UPDATE notifications SET read_at = now() WHERE user_id = $1`, [m.id]);
  await makeDue(m.id);
  const result = await writer.retryNotificationEmails();
  assert.ok(result.alreadyRead >= 1);
  assert.equal(mailTo(m.email).length, 0);
  assert.equal((await onlyRow(m.id)).owed, false);
});

test("two retries at the same moment send one email", async () => {
  const people = await Promise.all(["A", "B", "C", "D"].map((n) => person(n)));
  server = down;
  for (const m of people) await writer.notify({ userId: m.id, ...change });
  server = () => new Promise((r) => setTimeout(r, 20));
  await makeDue(...people.map((m) => m.id));
  await Promise.all([writer.retryNotificationEmails(), writer.retryNotificationEmails()]);
  assert.deepEqual(people.map((m) => mailTo(m.email).length), [1, 1, 1, 1]);
});

test("only a member who should get the email is ever owed one", async () => {
  const [mia, boss, off] = [
    await person("Mia"),
    await person("Bo", { admin: true }),
    await person("Off", { email: false }),
  ];
  await writer.notifyMany([mia.id, boss.id, off.id], change);
  await writer.notify({ userId: mia.id, kind: "epk_published", title: "Live", body: "Live.", href: "/u/mia" });

  assert.deepEqual(sent.map((m) => m.to), [mia.email]);
  assert.doesNotMatch(sent[0].text, /delayed/, "an email sent on time does not say it is late");
  const rows = [...(await rowsOf(mia.id)), ...(await rowsOf(boss.id)), ...(await rowsOf(off.id))];
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.filter((r) => r.owed), []);
  assert.equal(rows.filter((r) => r.emailed).length, 1);
});

test("an admin is emailed about a client's answer, and a member is not", async () => {
  const [mia, boss, off] = [
    await person("Mia"),
    await person("Bo", { admin: true }),
    await person("Off", { admin: true, email: false }),
  ];
  await writer.notifyMany([mia.id, boss.id, off.id], {
    kind: "candidate_deck_answered",
    title: "A client wants to meet Dana W.",
    body: "Set up the conversation.",
    href: "/admin/jobs/j/deck/d",
  });
  assert.deepEqual(sent.map((m) => m.to), [boss.email]);
  const rows = [...(await rowsOf(mia.id)), ...(await rowsOf(boss.id)), ...(await rowsOf(off.id))];
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.filter((r) => r.owed), []);
});

test("old news is dropped: over a week old, or 'Due today' from another day", async () => {
  const [stale, recent, yesterday, today] = await Promise.all(["S", "R", "Y", "T"].map((n) => person(n)));
  const due = { kind: "milestone_due_urgent" as const, title: "Due today: Rough cut", body: "Due today.", href: "/x" };
  server = down;
  await writer.notify({ userId: stale.id, ...change });
  await writer.notify({ userId: recent.id, ...change });
  await writer.notify({ userId: yesterday.id, ...due });
  await writer.notify({ userId: today.id, ...due });
  server = async () => {};
  const age = (uid: string, interval: string) =>
    pool.query(`UPDATE notifications SET created_at = now() - $2::interval WHERE user_id = $1`, [uid, interval]);
  await age(stale.id, "7 days 1 minute");
  await age(recent.id, "6 days 23 hours");
  await age(yesterday.id, "24 hours");
  await makeDue(stale.id, recent.id, yesterday.id, today.id);
  await writer.retryNotificationEmails();

  assert.equal(mailTo(stale.email).length, 0);
  assert.equal((await onlyRow(stale.id)).owed, false);
  assert.equal(mailTo(yesterday.email).length, 0);
  assert.equal((await onlyRow(yesterday.id)).owed, false);
  assert.equal(mailTo(recent.email).length, 1);
  assert.equal(mailTo(today.email).length, 1);
});

test("a late email does not follow the newer one that took it back", async () => {
  const m = await person("Mia");
  const decision = { userId: m.id, kind: "project_application_decision" as const, body: "Body." };
  server = down;
  await writer.notify({ ...decision, title: "You're on the team: Site", href: "/contracts/p_1" });
  await writer.notify({ ...decision, title: "Not this round: Film", href: "/contracts" });
  await writer.notify({ ...decision, title: "Not this round: Radio", href: "/contracts" });
  server = async () => {};
  await new Promise((r) => setTimeout(r, 5));
  await writer.notify({ ...decision, title: "On hold: Site", href: "/contracts/p_1" });
  await writer.notify({ ...decision, title: "You're on the team: Tour", href: "/contracts/p_2" });
  await makeDue(m.id);
  await writer.retryNotificationEmails();

  assert.deepEqual(
    mailTo(m.email).map((x) => x.subject).sort(),
    ["Not this round: Film", "Not this round: Radio", "On hold: Site", "You're on the team: Tour"],
  );
  assert.deepEqual((await rowsOf(m.id)).filter((r) => r.owed), []);
});

test("a newer notice that is not emailed does not cancel an owed email", async () => {
  const m = await person("Mia");
  server = down;
  await writer.notify({ userId: m.id, kind: "engagement_terms_review", title: "Terms", body: "Read them.", href: "/contracts/p_3" });
  server = async () => {};
  await new Promise((r) => setTimeout(r, 5));
  await writer.notify({ userId: m.id, kind: "milestone_due_soon", title: "Soon", body: "Soon.", href: "/contracts/p_3" });
  await makeDue(m.id);
  await writer.retryNotificationEmails();
  assert.deepEqual(mailTo(m.email).map((x) => x.subject), ["Terms"]);
});

test("a server that starts picks up what the last one still owed", async () => {
  const m = await person("Mia");
  server = down;
  await writer.notify({ userId: m.id, ...change });
  server = async () => {};
  await makeDue(m.id);
  const { register } = await import("@/instrumentation");

  process.env.NEXT_RUNTIME = "edge";
  await register();
  assert.equal(triesTo(m.email), 1, "only the Node server has a database");

  process.env.NEXT_RUNTIME = "nodejs";
  try {
    await register();
    await until("the email is sent and stamped", async () => (await onlyRow(m.id)).emailed);
  } finally {
    delete process.env.NEXT_RUNTIME;
  }
  assert.equal(mailTo(m.email).length, 1);
});

test("with the server down, a run stops after three failures and everyone is still owed", async () => {
  const people = await Promise.all(["A", "B", "C", "D", "E"].map((n) => person(n)));
  server = down;
  await writer.notifyMany(people.map((m) => m.id), change);
  assert.equal(tried.length, 3, "the caller is not held for every recipient");
  for (const m of people) assert.equal((await onlyRow(m.id)).owed, true);

  server = async () => {};
  await makeDue(...people.map((m) => m.id));
  await writer.retryNotificationEmails();
  assert.deepEqual(people.map((m) => mailTo(m.email).length), [1, 1, 1, 1, 1]);
});

test("waits grow with age, up to 12 hours, and one bad address does not hold up the rest", async () => {
  const [bad, good] = [await person("Bad"), await person("Good")];
  server = down;
  await writer.notify({ userId: bad.id, ...change });
  await writer.notify({ userId: good.id, ...change });
  server = async (m) => {
    if (m.to === bad.email) throw new Error("550 mailbox unavailable");
  };
  const failAtAge = async (interval: string) => {
    await pool.query(`UPDATE notifications SET created_at = now() - $2::interval WHERE user_id = $1`, [bad.id, interval]);
    await makeDue(bad.id, good.id);
    await writer.retryNotificationEmails();
    return Math.round((await onlyRow(bad.id)).wait_minutes!);
  };
  assert.equal(await failAtAge("2 hours"), 120);
  assert.equal(mailTo(good.email).length, 1);
  assert.equal(await failAtAge("3 days"), 12 * 60);
});
