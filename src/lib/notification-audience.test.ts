import assert from "node:assert/strict";
import test from "node:test";
import { isEmailedTo, isEverEmailed } from "@/lib/notification-audience";

const admin = { isAdmin: true };
const member = { isAdmin: false };

test("an admin is emailed about clients and leads, and nothing else", () => {
  for (const kind of ["candidate_deck_answered", "quote_approved", "quote_declined", "landing_submission", "project_application"] as const) {
    assert.equal(isEmailedTo(kind, admin), true, kind);
  }
  for (const kind of ["milestone_overdue", "direct_message", "split_distributed", "customer_feedback_received", "epk_submitted", "community_message"] as const) {
    assert.equal(isEmailedTo(kind, admin), false, kind);
  }
});

test("a member is emailed about their own work and messages", () => {
  for (const kind of ["split_distributed", "peer_review_requested", "rfp_quote_request", "direct_message", "engagement_terms_review"] as const) {
    assert.equal(isEmailedTo(kind, member), true, kind);
  }
});

test("a member's own application receipt does not become an email", () => {
  // Same kind as the admin's "New application", opposite audience.
  assert.equal(isEmailedTo("project_application", member), false);
  assert.equal(isEverEmailed("project_application"), true);
  assert.equal(isEverEmailed("community_message"), false);
});
