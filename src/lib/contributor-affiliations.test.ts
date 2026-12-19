/**
 * Guards the homepage affiliation strip against drifting back out of
 * alignment. See the header of contributor-affiliations.ts for what was
 * decided; each test below holds one of those decisions to the real
 * files in public/images/affiliations.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  AFFILIATIONS,
  AFFILIATION_GRID,
  LOGO_AREA,
  LOGO_MAX_WIDTH,
  LOGO_ROW_HEIGHT,
  logoSize,
} from "./contributor-affiliations";

const DIR = join(process.cwd(), "public", "images", "affiliations");

/** width / height from the root <svg> element: viewBox first, else width and height. */
function fileAspect(logo: string): number {
  const svg = readFileSync(join(DIR, `${logo}.svg`), "utf8");
  const root = svg.match(/<svg\b[^>]*>/);
  assert.ok(root, `${logo}.svg has no <svg> root element`);
  const viewBox = root[0].match(/\sviewBox="([^"]+)"/);
  if (viewBox) {
    const [, , w, h] = viewBox[1].trim().split(/[\s,]+/).map(Number);
    return w / h;
  }
  const w = root[0].match(/\swidth="([\d.]+)/);
  const h = root[0].match(/\sheight="([\d.]+)/);
  assert.ok(w && h, `${logo}.svg has neither a viewBox nor a width and height`);
  return Number(w[1]) / Number(h[1]);
}

test("every listed logo has a file, and every file in the folder is listed", () => {
  const files = readdirSync(DIR)
    .filter((f) => f.endsWith(".svg"))
    .map((f) => f.replace(/\.svg$/, ""))
    .sort();
  assert.ok(files.length > 0, "found no logo files; refusing to pass on nothing");
  assert.deepEqual([...AFFILIATIONS.map((a) => a.logo)].sort(), files);
});

test("each declared aspect matches its SVG, so a swapped logo cannot keep a stale size", () => {
  for (const { logo, aspect } of AFFILIATIONS) {
    const actual = fileAspect(logo);
    assert.ok(
      Math.abs(actual / aspect - 1) < 0.01,
      `${logo}: declared aspect ${aspect}, file is ${actual.toFixed(3)}`,
    );
  }
});

test("logos are balanced by area: none reads more than 15% heavier or lighter than the target", () => {
  for (const { logo, aspect } of AFFILIATIONS) {
    const { width, height } = logoSize(aspect);
    const ratio = (width * height) / LOGO_AREA;
    assert.ok(
      ratio > 0.85 && ratio < 1.15,
      `${logo} renders ${width}x${height}, ${(ratio * 100).toFixed(0)}% of the target area`,
    );
  }
});

test("no logo is wider than its column or taller than its row", () => {
  for (const { logo, aspect, nudgeY = 0 } of AFFILIATIONS) {
    const { width, height } = logoSize(aspect);
    assert.ok(width <= LOGO_MAX_WIDTH, `${logo} is ${width}px wide`);
    const bottom = (LOGO_ROW_HEIGHT + height) / 2 + nudgeY * height;
    assert.ok(bottom <= LOGO_ROW_HEIGHT, `${logo} hangs ${bottom - LOGO_ROW_HEIGHT}px below its row`);
  }
});

test("the old one-box sizing would fail the balance check, so the test can tell", () => {
  // Every logo contained in a 112x40 box, as before this change.
  const areas = AFFILIATIONS.map(({ aspect }) => {
    const width = Math.min(112, 40 * aspect);
    return width * (width / aspect);
  });
  const outside = areas.filter((a) => a / LOGO_AREA <= 0.85 || a / LOGO_AREA >= 1.15);
  assert.ok(outside.length > 0, "the balance check would not have caught the old strip");
});

test("only optical offsets that are small, and only where declared", () => {
  for (const { logo, nudgeY } of AFFILIATIONS) {
    if (nudgeY === undefined) continue;
    assert.ok(Math.abs(nudgeY) <= 0.25, `${logo} is nudged by ${nudgeY} of its height`);
  }
  assert.equal(AFFILIATIONS.find((a) => a.logo === "amazon")?.nudgeY, 0.2);
});

test("every grid column count divides the logos evenly, so the strip never leaves an orphan row", () => {
  for (const cols of AFFILIATION_GRID.columns) {
    assert.equal(
      AFFILIATIONS.length % cols,
      0,
      `${AFFILIATIONS.length} logos in ${cols} columns leaves a short last row`,
    );
    assert.match(AFFILIATION_GRID.className, new RegExp(`(^|\\s|:)grid-cols-${cols}(\\s|$)`));
  }
  assert.equal(
    AFFILIATION_GRID.className.match(/grid-cols-\d+/g)?.length,
    AFFILIATION_GRID.columns.length,
    "the class list sets a column count the test does not know about",
  );
});

test("the Smithsonian sunburst is cut out of the disc, so the one-grey filter keeps it", () => {
  const svg = readFileSync(join(DIR, "smithsonian.svg"), "utf8");
  assert.match(svg, /<mask\b[^>]*id="sun-knockout"/);
  assert.match(svg, /<circle\b[^>]*mask="url\(#sun-knockout\)"/);
  assert.doesNotMatch(svg, /#ffcd00/i, "the yellow sun is painted over the disc again");
});
