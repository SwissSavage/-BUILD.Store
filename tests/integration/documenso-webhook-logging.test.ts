/**
 * The Documenso webhook never writes its secret, or anything derived
 * from it, or the credential a caller sent, to the logs.
 *
 * The header Documenso sends IS the shared secret, so a log line that
 * echoes "the first few characters" of it, or a hash computed with it,
 * hands the secret (or a head start on it) to whoever reads the logs,
 * and anyone who can reach the URL can make the route write that line.
 * This calls the real route POST with a wrong secret, with no secret,
 * with an oversized body and with a body that is not JSON, captures
 * every console line, and fails if any of it leaks. It also proves a
 * correct secret is still accepted, so the fix cannot lock Documenso
 * out of signing.
 *
 * Only the edges are stubbed (next/headers, next/cache, next/navigation,
 * email, HubSpot); the route and the real verifier run as shipped.
 * No path exercised here writes to the database, but the route imports
 * the db client, which needs a DATABASE_URL.
 *
 *   npm run test:integration
 */
import assert from "node:assert/strict";
import { before, mock, test } from "node:test";
import { createHash, createHmac } from "node:crypto";
import { format } from "node:util";

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  throw new Error(
    "TEST_DATABASE_URL is not set. Point it at a throwaway, migrated database.",
  );
}
process.env.DATABASE_URL = url;

// Letters and digits that spell nothing, so a 4-character window of
// either value cannot turn up in a log line by coincidence (a hex
// secret would: "headers" contains "eade").
const SECRET = "Qz7Kp9Wx2Lm5Vb8Rt3Yh6Nj4Gs0XcUo";
const WRONG = "Zy8Jq3Hn6Bv1Ck4Mx9Tw2Pd5Lr7Gf0Sa";
process.env.DOCUMENSO_WEBHOOK_SECRET = SECRET;

const ENDPOINT = "http://localhost/api/hooks/documenso";
let POST: (req: Request) => Promise<Response>;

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
  const realEmail = await import("@/lib/email");
  mock.module("@/lib/email", {
    namedExports: { ...realEmail, sendTransactionalEmail: async () => ({ id: "test" }) },
  });
  const realCrm = await import("@/lib/crm-stub");
  mock.module("@/lib/crm-stub", {
    namedExports: { ...realCrm, updateHubspotDealStage: async () => true },
  });
  ({ POST } = await import("@/app/api/hooks/documenso/route"));
});

const METHODS = ["log", "info", "warn", "error", "debug"] as const;

/** Run the route with every console method captured. */
async function call(req: Request): Promise<{ status: number; body: unknown; logs: string }> {
  const lines: string[] = [];
  const saved = METHODS.map((m) => console[m]);
  for (const m of METHODS) {
    console[m] = (...args: unknown[]) => {
      lines.push(format(...args));
    };
  }
  let res: Response;
  try {
    res = await POST(req);
  } finally {
    METHODS.forEach((m, i) => {
      console[m] = saved[i];
    });
  }
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep the text
  }
  return { status: res.status, body, logs: lines.join("\n") };
}

function windows(value: string, size = 4): string[] {
  const out: string[] = [];
  for (let i = 0; i + size <= value.length; i++) out.push(value.slice(i, i + size));
  return out;
}

/** Fail if any 4-character piece of `value` appears in the logs. */
function assertNoWindow(logs: string, value: string, label: string) {
  for (const w of windows(value)) {
    assert.ok(!logs.includes(w), `logs contain "${w}" from the ${label}:\n${logs}`);
  }
}

/** Everything the old debug line printed, and anything like it. */
function assertNoLeak(logs: string, body: string, received: string | null) {
  assertNoWindow(logs, SECRET, "configured secret");
  if (received) assertNoWindow(logs, received, "received header value");
  // No hex digest of any kind: the old line printed 12 hex characters
  // of an HMAC keyed with the secret.
  assert.doesNotMatch(logs, /[0-9a-f]{12,}/i, `logs contain a hex digest:\n${logs}`);
  for (const digest of [
    createHmac("sha256", SECRET).update(body).digest("hex"),
    createHash("sha256").update(SECRET).digest("hex"),
    createHash("sha256").update(received ?? "").digest("hex"),
  ]) {
    assertNoWindow(logs.toLowerCase(), digest.slice(0, 16), "digest");
  }
}

const EVENT = JSON.stringify({ event: "document.unrouted_test_event", payload: { id: 1 } });

function post(body: BodyInit, headers: Record<string, string> = {}, init: RequestInit = {}) {
  return new Request(ENDPOINT, { method: "POST", headers, body, ...init });
}

test("a wrong secret is refused and nothing about either secret is logged", async () => {
  const r = await call(post(EVENT, { "x-documenso-secret": WRONG }));
  assert.equal(r.status, 401);
  assertNoLeak(r.logs, EVENT, WRONG);
  // It still says what arrived, by name, so a misconfiguration can be
  // diagnosed from the deploy log.
  assert.match(r.logs, /secret mismatch/);
  assert.match(r.logs, /x-documenso-secret/);
});

test("a wrong secret in the legacy header is refused without a leak", async () => {
  const r = await call(post(EVENT, { "x-documenso-signature": WRONG }));
  assert.equal(r.status, 401);
  assertNoLeak(r.logs, EVENT, WRONG);
});

test("a guess that shares the secret's prefix and length leaks nothing", async () => {
  const guess = `${SECRET.slice(0, 8)}${WRONG.slice(8)}`;
  const r = await call(post(EVENT, { "x-documenso-secret": guess }));
  assert.equal(r.status, 401);
  assertNoLeak(r.logs, EVENT, null);
  assertNoWindow(r.logs, guess.slice(8), "received header value");
});

test("a missing secret header is refused without a leak", async () => {
  const r = await call(post(EVENT));
  assert.equal(r.status, 401);
  assertNoLeak(r.logs, EVENT, null);
  assert.match(r.logs, /no secret header/);
});

test("an oversized body with a wrong secret is refused as unauthenticated, before it is read", async () => {
  const big = `{"event":"document.sent","pad":"${"a".repeat(1024 * 1024 + 10)}"}`;
  const r = await call(post(big, { "x-documenso-secret": WRONG }));
  assert.equal(r.status, 401);
  assertNoLeak(r.logs, big, WRONG);
});

test("an oversized body with the right secret is refused with 413", async () => {
  const big = `{"event":"document.sent","pad":"${"a".repeat(1024 * 1024 + 10)}"}`;
  const r = await call(post(big, { "x-documenso-secret": SECRET }));
  assert.equal(r.status, 413);
  assertNoLeak(r.logs, big, SECRET);
});

test("a declared Content-Length over the limit is refused without reading the body", async () => {
  const r = await call(
    post(EVENT, { "x-documenso-secret": SECRET, "content-length": String(2 * 1024 * 1024) }),
  );
  assert.equal(r.status, 413);
  assertNoLeak(r.logs, EVENT, SECRET);
});

test("an oversized body with no Content-Length is still cut off at the limit", async () => {
  // A streamed body carries no Content-Length, so only counting the
  // bytes as they arrive catches it.
  const chunk = new Uint8Array(64 * 1024).fill(0x61);
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent > 4 * 1024 * 1024) {
        controller.close();
        return;
      }
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const req = post(stream, { "x-documenso-secret": SECRET }, { duplex: "half" } as RequestInit);
  assert.equal(req.headers.get("content-length"), null);
  const r = await call(req);
  assert.equal(r.status, 413);
  assert.ok(sent < 4 * 1024 * 1024, `read ${sent} bytes; the route did not stop early`);
  assertNoLeak(r.logs, "", SECRET);
});

test("a body that is not JSON is refused with 400 and is not echoed to the logs", async () => {
  const junk = "Pw4Xn8Hk2Tq6Jd0Vf3 not json";
  const r = await call(post(junk, { "x-documenso-secret": SECRET }));
  assert.equal(r.status, 400);
  assertNoLeak(r.logs, junk, SECRET);
  assertNoWindow(r.logs, "Pw4Xn8Hk2Tq6Jd0Vf3", "request body");
});

test("JSON that is not an object is refused with 400, not a crash", async () => {
  for (const body of ["null", "42", '"text"', "[]"]) {
    const r = await call(post(body, { "x-documenso-secret": SECRET }));
    assert.equal(r.status, 400, `body ${body} gave ${r.status}`);
    assertNoLeak(r.logs, body, SECRET);
  }
});

test("the right secret is still accepted, so Documenso is not locked out", async () => {
  const r = await call(post(EVENT, { "x-documenso-secret": SECRET, "content-type": "application/json" }));
  assert.notEqual(r.status, 401);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { received: true, handled: false, event: "document.unrouted_test_event" });
  assertNoLeak(r.logs, EVENT, SECRET);
});

test("the right secret is accepted without a Content-Type and in the legacy header", async () => {
  const bare = await call(post(EVENT, { "x-documenso-secret": SECRET }));
  assert.equal(bare.status, 200);
  const legacy = await call(post(EVENT, { "x-documenso-signature": SECRET }));
  assert.equal(legacy.status, 200);
  assertNoLeak(bare.logs + legacy.logs, EVENT, SECRET);
});
