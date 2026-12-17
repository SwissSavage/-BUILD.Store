/**
 * parseWholeStars: the one conversion every whole-star form goes
 * through on its way into a half-step column (drizzle/0054).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HALF_STEP_MIN,
  HALF_STEP_MAX,
  HALF_STEPS,
  formatStarsOutOfFive,
  isHalfStep,
  parseWholeStars,
  toStars,
} from "./ratings";

test("1..5 stars become half-steps 2..10, the scale the PM and admin writers use", () => {
  assert.deepEqual(
    ["1", "2", "3", "4", "5"].map(parseWholeStars),
    [2, 4, 6, 8, 10],
  );
  assert.equal(parseWholeStars("1"), HALF_STEP_MIN);
  assert.equal(parseWholeStars("5"), HALF_STEP_MAX);
  for (const s of ["1", "2", "3", "4", "5"]) {
    const hs = parseWholeStars(s);
    assert.ok(isHalfStep(hs), `${s} lands inside the column's CHECK`);
    assert.equal(toStars(hs as number), Number(s), "and reads back as the stars asked");
  }
});

test("a skip is null, not a low score", () => {
  assert.equal(parseWholeStars(null), null);
  assert.equal(parseWholeStars(""), null);
  assert.equal(parseWholeStars("  "), null);
});

test("anything that is not a whole star from 1 to 5 is refused, never rounded or clamped", () => {
  // 10 is a valid half-step, but a whole-star form never sends it.
  // Accepting it would store 20, and rounding 2.5 would store a
  // rating nobody picked.
  for (const raw of ["0", "6", "10", "2.5", "-1", "abc", "NaN", "Infinity"]) {
    assert.equal(parseWholeStars(raw), null, raw);
  }
});

test("formatStarsOutOfFive: every half-step, converted, reads as its stars out of 5", () => {
  assert.deepEqual(
    HALF_STEPS.map((hs) => formatStarsOutOfFive(toStars(hs))),
    ["1 / 5", "1.5 / 5", "2 / 5", "2.5 / 5", "3 / 5", "3.5 / 5", "4 / 5", "4.5 / 5", "5 / 5"],
  );
  // Averages and composites are stars too, and are not half-steps.
  assert.equal(formatStarsOutOfFive(4.25), "4.3 / 5");
  assert.equal(formatStarsOutOfFive(0), "0 / 5");
});

test("formatStarsOutOfFive: a value that cannot be stars is refused, never printed over 5", () => {
  // 8 is the reserve page's PM chip before #372: 4.0 stars as stored.
  for (const v of [8, 10, 5.01, 9.99, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(formatStarsOutOfFive(v), null, String(v));
  }
});
