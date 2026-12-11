import assert from "node:assert/strict";
import test from "node:test";
import { engagementPanelView, termsAddressee, termsDecisionRefusal } from "./engagement-terms";

test("terms that name a Builder are theirs alone, whoever else is on the roster", () => {
  const terms = { talentUserId: "u_a" };
  assert.equal(termsAddressee(terms, ["u_a", "u_b"]), "u_a");
  assert.equal(termsDecisionRefusal("u_a", terms, ["u_a", "u_b"]), null);
  assert.match(termsDecisionRefusal("u_b", terms, ["u_a", "u_b"]) ?? "", /not addressed to you/);
});

test("the named Builder must still be on the engagement", () => {
  const terms = { talentUserId: "u_a" };
  assert.match(termsDecisionRefusal("u_a", terms, ["u_b"]) ?? "", /not addressed to you/);
  assert.match(termsDecisionRefusal("u_x", terms, []) ?? "", /not addressed to you/);
});

test("a row from before 0068 falls back to a roster of exactly one", () => {
  const legacy = { talentUserId: null };
  assert.equal(termsAddressee(legacy, ["u_a"]), "u_a");
  assert.equal(termsDecisionRefusal("u_a", legacy, ["u_a"]), null);
  assert.match(termsDecisionRefusal("u_b", legacy, ["u_a"]) ?? "", /not addressed to you/);
});

test("a row from before 0068 on a shared roster fails closed for everyone, with what to do", () => {
  const legacy = { talentUserId: null };
  assert.equal(termsAddressee(legacy, ["u_a", "u_b"]), null);
  assert.equal(termsAddressee(legacy, []), null);
  for (const who of ["u_a", "u_b"]) {
    const refusal = termsDecisionRefusal(who, legacy, ["u_a", "u_b"]);
    assert.match(refusal ?? "", /do not name the Builder/);
    assert.match(refusal ?? "", /leaving only that Builder on the engagement/);
    assert.doesNotMatch(refusal ?? "", /—/, "no em-dashes in shipped copy");
  }
});

// ── the engagement panel ─────────────────────────────────────────
const panel = (
  userId: string | null,
  assignedMemberIds: string[],
  talentUserId: string | null,
  amendmentPending = true,
  isAdmin = false,
) =>
  engagementPanelView({
    userId,
    isAdmin,
    assignedMemberIds,
    terms: { talentUserId },
    amendmentPending,
  });

test("the panel tells only the addressed Builder that amended terms wait on them", () => {
  const a = panel("u_a", ["u_a", "u_b"], "u_a");
  assert.equal(a.viewer, "talent");
  assert.equal(a.payCaption, "Paid to you");
  assert.match(a.amendment?.text ?? "", /waiting on you/);
  assert.equal(a.amendment?.linkLabel, "Review the change");
  assert.equal(a.showClientRate, false);
});

test("another Builder on the roster sees neither the pay, nor 'waiting on you', nor the review link", () => {
  const b = panel("u_b", ["u_a", "u_b"], "u_a");
  assert.equal(b.viewer, "teammate");
  assert.equal(b.payCaption, null, "another Builder's pay is not theirs to see");
  assert.equal(b.showClientRate, false);
  assert.doesNotMatch(b.amendment?.text ?? "", /waiting on you/);
  assert.match(b.amendment?.text ?? "", /another Builder/);
  assert.equal(b.amendment?.linkLabel, null);
  assert.match(b.teammateNote ?? "", /another Builder/);
  // Also when nothing is pending: the pay stays hidden.
  const quiet = panel("u_b", ["u_a", "u_b"], "u_a", false);
  assert.equal(quiet.payCaption, null);
  assert.equal(quiet.amendment, null);
});

test("the panel and the decision agree for every roster member", () => {
  const cases: Array<[string[], string | null]> = [
    [["u_a"], "u_a"],
    [["u_a", "u_b"], "u_a"],
    [["u_b", "u_a"], "u_a"],
    [["u_a"], null],
    [["u_a", "u_b"], null],
    [["u_b"], "u_a"],
  ];
  for (const [roster, talent] of cases) {
    for (const who of roster) {
      const decides = termsDecisionRefusal(who, { talentUserId: talent }, roster) === null;
      const view = panel(who, roster, talent);
      assert.equal(view.viewer === "talent", decides, `${who} on ${roster} for ${talent}`);
      assert.equal(view.payCaption !== null, decides, `${who} on ${roster} for ${talent}`);
      assert.equal(view.amendment?.linkLabel != null, decides, `${who} on ${roster} for ${talent}`);
    }
  }
});

test("terms that name nobody on a shared roster show the pay to nobody on it", () => {
  for (const who of ["u_a", "u_b"]) {
    const v = panel(who, ["u_a", "u_b"], null);
    assert.equal(v.viewer, "teammate");
    assert.equal(v.payCaption, null);
    assert.match(v.teammateNote ?? "", /do not say yet which Builder/);
    // The amendment line agrees with the note: it names no other Builder.
    assert.doesNotMatch(v.amendment?.text ?? "", /another Builder/);
    assert.match(v.amendment?.text ?? "", /do not say yet which Builder/);
  }
  // An engagement with no terms row at all is read the same way.
  const none = engagementPanelView({
    userId: "u_a",
    isAdmin: false,
    assignedMemberIds: ["u_a"],
    terms: null,
    amendmentPending: false,
  });
  assert.equal(none.viewer, "talent");
});

test("admins see the chain; somebody off the engagement sees no numbers", () => {
  const admin = panel("u_x", [], "u_a", true, true);
  assert.equal(admin.viewer, "admin");
  assert.equal(admin.showClientRate, true);
  assert.equal(admin.payCaption, "Builder is paid");
  assert.equal(admin.amendment?.linkLabel, "See what the Builder sees");

  for (const v of [panel("u_x", ["u_a"], "u_a"), panel(null, ["u_a"], "u_a")]) {
    assert.equal(v.viewer, "other");
    assert.equal(v.payCaption, null);
    assert.equal(v.showClientRate, false);
    assert.equal(v.amendment, null);
    assert.equal(v.teammateNote, null);
  }
});

test("nothing the panel says to a reader carries an em-dash", () => {
  for (const v of [
    panel("u_a", ["u_a", "u_b"], "u_a"),
    panel("u_b", ["u_a", "u_b"], "u_a"),
    panel("u_b", ["u_a", "u_b"], null),
    panel("u_x", [], "u_a", true, true),
  ]) {
    const copy = [v.payCaption, v.teammateNote, v.amendment?.text, v.amendment?.linkLabel].join(" ");
    assert.doesNotMatch(copy, /\u2014/);
  }
});
