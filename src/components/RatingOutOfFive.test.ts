/**
 * The reserve page's rating displays never print a half-step as stars.
 *
 * Renders the real components. A chip handed 8 is what the PM chip got
 * before #372 converted it, and a snapshot of "8.00" / "8.000" is what
 * the release saved before #372: both must be flagged off scale, never
 * "8.0 / 5" or a bare 8.00 next to stars.
 */
import assert from "node:assert/strict";
import { before, test } from "node:test";

let React: typeof import("react");
let renderToStaticMarkup: (el: unknown) => string;
let mod: typeof import("./RatingOutOfFive");

before(async () => {
  // Compiled with the classic JSX runtime under tsx.
  React = await import("react");
  (globalThis as { React?: unknown }).React = React;
  ({ renderToStaticMarkup } = (await import("react-dom/server")) as unknown as {
    renderToStaticMarkup: (el: unknown) => string;
  });
  mod = await import("./RatingOutOfFive");
});

const text = (html: string) =>
  html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const chip = (value: number | null) =>
  text(
    renderToStaticMarkup(
      React.createElement(mod.RatingChip, {
        label: "Admin (PM)",
        value,
        source: "project.pmEngagementRating",
      }),
    ),
  );

const snap = (value: number | string | null) =>
  text(renderToStaticMarkup(React.createElement(mod.SnapshotStars, { value })));

test("a chip shows stars out of 5 through the shared formatter", () => {
  assert.equal(chip(4), "Admin (PM) 4 / 5 source: project.pmEngagementRating");
  assert.equal(chip(3.5), "Admin (PM) 3.5 / 5 source: project.pmEngagementRating");
  assert.equal(chip(null), "Admin (PM) not rated source: project.pmEngagementRating");
});

test("a chip handed an unconverted half-step says off scale, never 8.0 / 5", () => {
  const shown = chip(8);
  assert.doesNotMatch(shown, /8(\.0)? \/ 5/);
  assert.match(shown, /Off scale stored 8, not 0 to 5 stars/);
});

test("a snapshot value in stars reads out of 5; a pre-#372 half-step is flagged as stored", () => {
  assert.equal(snap("4.00"), "4 / 5");
  assert.equal(snap("3.733"), "3.7 / 5");
  assert.equal(snap(null), "not rated");
  for (const legacy of ["8.00", "8.000", 10]) {
    const shown = snap(legacy);
    assert.doesNotMatch(shown, /\/ 5/, String(legacy));
    assert.match(shown, /Off scale stored (8|10), not 0 to 5 stars/, String(legacy));
  }
});

test("snapshotOffScale is true only when some value cannot be stars", () => {
  assert.equal(mod.snapshotOffScale(["4.00", null, null, "4.000"]), false);
  assert.equal(mod.snapshotOffScale(["8.00", null, null, "8.000"]), true);
  assert.equal(mod.snapshotOffScale(["4.00", "4.50", "5.00", "9.990"]), true);
  assert.equal(mod.snapshotOffScale([null, undefined]), false);
});
