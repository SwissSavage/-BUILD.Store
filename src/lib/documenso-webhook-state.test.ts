/**
 * Regression tests for the webhook's state rules (PR 1, 2026-12-11).
 *
 * normalizeEvent folds recipient-level signatures into "completed" for
 * the invite path. Everywhere else that fold filed two-signer documents
 * as fully signed after the first signature. And nothing stopped a late
 * or replayed event from moving a row backwards or stamping it twice.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { advances, isDocumentCompleted } from "./documenso-webhook-state";
import { newQuoteClientToken } from "./secure-token";

test("only document-level completion counts as complete", () => {
  assert.equal(isDocumentCompleted("document.completed", undefined), true);
  assert.equal(isDocumentCompleted("envelope.completed", undefined), true);
  assert.equal(isDocumentCompleted("DOCUMENT_COMPLETED" as never, undefined), true);
  // One recipient signing is not the document completing...
  assert.equal(isDocumentCompleted("document.signed", { status: "PENDING" }), false);
  assert.equal(isDocumentCompleted("recipient.completed", undefined), false);
  assert.equal(isDocumentCompleted("envelope.signed", {}), false);
  // ...unless Documenso reports the document itself as complete.
  assert.equal(isDocumentCompleted("document.signed", { status: "COMPLETED" }), true);
});

test("signature state only moves forward", () => {
  assert.equal(advances(null, "sent"), true);
  assert.equal(advances("sent", "viewed"), true);
  assert.equal(advances("viewed", "completed"), true);
  assert.equal(advances("sent", "rejected"), true);
  // Late, out-of-order and replayed events change nothing.
  assert.equal(advances("completed", "viewed"), false);
  assert.equal(advances("completed", "completed"), false);
  assert.equal(advances("viewed", "sent"), false);
  // Terminal states are final.
  assert.equal(advances("rejected", "completed"), false);
  assert.equal(advances("completed", "voided"), false);
});

test("quote client tokens are random and say nothing about the quote", () => {
  const a = newQuoteClientToken();
  const b = newQuoteClientToken();
  assert.match(a, /^q_[A-Za-z0-9_-]{22}$/);
  assert.notEqual(a, b);
});

test("statusesBelow: a completion can move a row that is sent or already viewed", async () => {
  const { statusesBelow } = await import("./documenso-webhook-state");
  assert.deepEqual(statusesBelow("completed").sort(), ["pending", "sent", "viewed"]);
  assert.deepEqual(statusesBelow("viewed").sort(), ["pending", "sent"]);
  // Terminal states never pull each other back.
  assert.ok(!statusesBelow("rejected").includes("completed"));
  assert.ok(!statusesBelow("viewed").includes("completed"));
});

test("completionTime: the document's completion time, else now", async () => {
  const { completionTime } = await import("./documenso-webhook-state");
  const now = "2026-12-11T18:00:00.000Z";
  assert.equal(completionTime("2026-12-11T16:00:00.000Z", now), "2026-12-11T16:00:00.000Z");
  // Normalized, so Postgres receives one shape whatever Documenso sent.
  assert.equal(completionTime("2026-12-11T16:00:00Z", now), "2026-12-11T16:00:00.000Z");
  assert.equal(completionTime(null, now), now);
  assert.equal(completionTime(undefined, now), now);
  assert.equal(completionTime("", now), now);
  assert.equal(completionTime("not a date", now), now);
});
