import assert from "node:assert/strict";
import test from "node:test";
import { termsAddressee, termsDecisionRefusal } from "./engagement-terms";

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
