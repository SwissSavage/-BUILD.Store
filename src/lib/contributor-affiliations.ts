/**
 * The "Contributors have shipped work at" strip on the homepage.
 *
 * Every logo used to be shrunk into the same 112x40 box, so its size came
 * from its shape rather than from how big it should look beside the
 * others: Columbia Records rendered 16px tall, the stacked Smithsonian
 * lockup 40px, and Amazon's wordmark sat about 4px high because its smile
 * hangs below the text (#391). Bayu built the strip (#301).
 *
 * What is decided here:
 *
 * - Logos are balanced by AREA, not by height or by box. Each one gets the
 *   height at which width x height comes to LOGO_AREA, which is the usual
 *   way to make a row of differently shaped marks read as one size. A logo
 *   too wide for its column is capped at LOGO_MAX_WIDTH and comes out a
 *   little lighter rather than overflowing.
 * - `aspect` is the artwork's own width / height, read off the SVG. The
 *   files are trimmed to their ink (measured), so the viewBox ratio is the
 *   ink ratio. The unit test re-reads every file and fails if a logo is
 *   swapped without its aspect being updated.
 * - `nudgeY` is an optical offset as a fraction of the rendered height.
 *   Only Amazon has one: its wordmark fills the top 60% of the artwork and
 *   the smile the rest, so centring the artwork leaves the word high.
 * - The strip is a grid whose column counts all divide the number of
 *   logos, so it never wraps to a short orphan row (it used to break six
 *   over two at about 1000px). Adding a ninth logo fails the test until
 *   the grid is revisited.
 * - Logos are rendered in one grey by CSS, so a logo must not depend on a
 *   second colour painted over the first. The Smithsonian sunburst was
 *   yellow painted on a blue disc and collapsed to a solid grey circle;
 *   its file is now a one-colour arrangement with the sun cut out of the
 *   disc (public/images/affiliations/SOURCES.md).
 */

export type Affiliation = {
  name: string;
  logo: string;
  aspect: number;
  nudgeY?: number;
};

export const AFFILIATIONS: readonly Affiliation[] = [
  { name: "Microsoft", logo: "microsoft", aspect: 4.689 },
  { name: "Amazon", logo: "amazon", aspect: 5.115, nudgeY: 0.2 },
  { name: "Caltech", logo: "caltech", aspect: 4.149 },
  { name: "Cal Berkeley", logo: "berkeley", aspect: 3.183 },
  { name: "Smithsonian", logo: "smithsonian", aspect: 6.741 },
  { name: "Columbia Records", logo: "columbia-records", aspect: 7.143 },
  { name: "WebMD", logo: "webmd", aspect: 4.393 },
  { name: "Complex", logo: "complex", aspect: 3.883 },
];

/** Target ink area per logo, in CSS px squared. */
export const LOGO_AREA = 2300;
/**
 * Narrowest grid column at any breakpoint, less a little air: the strip is
 * capped at max-w-2xl (672px) below xl, so four columns are 144px wide, and
 * eight columns inside max-w-app at xl are 126px.
 */
export const LOGO_MAX_WIDTH = 124;
/** The row height every logo is centred in (h-10). */
export const LOGO_ROW_HEIGHT = 40;

/**
 * Column counts at each breakpoint, and the classes that set them. Kept
 * together so the test can check the counts the page actually uses.
 */
export const AFFILIATION_GRID = {
  columns: [2, 4, 8],
  className: "grid-cols-2 sm:grid-cols-4 xl:grid-cols-8",
} as const;

export function logoSize(aspect: number): { width: number; height: number } {
  let height = Math.sqrt(LOGO_AREA / aspect);
  let width = height * aspect;
  if (width > LOGO_MAX_WIDTH) {
    width = LOGO_MAX_WIDTH;
    height = width / aspect;
  }
  return { width: Math.round(width * 10) / 10, height: Math.round(height * 10) / 10 };
}
