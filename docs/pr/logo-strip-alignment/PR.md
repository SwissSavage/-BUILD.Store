## What this changes

The "Contributors have shipped work at" strip on the homepage (#391). Every logo was shrunk into the same 112×40 box with `object-contain`, so its size came from its shape rather than from how big it should look beside the others. The slots were centred correctly; the problem was optical.

- **Logos are balanced by area.** Each one is sized so width × height comes to the same target (2300px²), which is the usual way to make differently shaped marks read as one size. Heights now run 17 to 27px, where they ran 16 to 40px. A logo too wide for its column is capped at 124px and comes out slightly lighter instead of overflowing (Columbia Records, 6% under target; Smithsonian is capped too but lands within 1%).
- **Amazon is nudged down 4px.** Its wordmark fills the top 60% of the artwork and the smile the rest, so centring the artwork left the word above everyone else's text. The nudge is 0.2 of its height, so the word, not the smile, sits on the line.
- **The Smithsonian sunburst survives the grey filter.** In the source file the yellow sun is painted on top of a blue disc; the strip's `grayscale(1) brightness(0) invert(.7)` filter turns every opaque pixel the same grey, so the mark was a solid circle. The file is now a one-colour arrangement: the sun is cut out of the disc with a mask, and the disc sits left of the wordmark instead of above it, so "Smithsonian" is readable at strip size. The wordmark paths are unchanged. `SOURCES.md` records the derivation.
- **The strip is a grid that never leaves an orphan row.** 2 columns on phones, 4 (capped at 672px wide) from `sm`, 8 across from `xl`. It used to wrap six over two at about 1000px.

The sizes, offsets and grid live in `src/lib/contributor-affiliations.ts`, with a header that records each decision; the page reads them from there.

Closes #391. Bayu built the strip in #301, so the Smithsonian rearrangement in particular is his call; it changes how the artwork is laid out, not just how it is sized.

## Before and after, in the running app

Local `next dev`, the homepage, nothing else changed between the two. Before is `main` as it is today (the strip has not changed since `a9e3c6a`); after is this branch. [sizes.txt](sizes.txt) has every logo's rendered size and vertical centre at each width, measured in the page.

| | Before | After |
|---|---|---|
| 1440px | ![](before-1440.png) | ![](after-1440.png) |
| 997px | ![](before-997.png) | ![](after-997.png) |
| 390px | ![](before-390.png) | ![](after-390.png) |

With each logo drawn in dashed red and its cell in blue (added for the screenshot only):

| | Before | After |
|---|---|---|
| 1440px | ![](before-1440-guides.png) | ![](after-1440-guides.png) |
| 997px | ![](before-997-guides.png) | ![](after-997-guides.png) |
| 390px | ![](before-390-guides.png) | ![](after-390-guides.png) |

The "Color clarity" button over the bottom left corner is the page's fixed accessibility toggle, on both sides.

## The test catches it

`src/lib/contributor-affiliations.test.ts`, 8 unit tests, each holding one decision to the real files in `public/images/affiliations`:

- every listed logo has a file and every file is listed;
- each declared aspect ratio matches its SVG, so a swapped file cannot keep a stale size;
- every logo is within 15% of the target area (and the old one-box sizing is shown to fail that check);
- no logo is wider than its column or hangs below its row, nudge included;
- optical offsets are small and only where declared;
- every grid column count divides the number of logos, and the classes set exactly those counts;
- the Smithsonian sun is a mask cut-out, not yellow painted over the disc.

Each mutation applied to the real files, the test run, the files restored ([mutations.txt](mutations.txt)):

| | Mutation | Failing |
|---|---|---|
| M0 | none | 0/8 |
| M1 | the original Smithsonian file | 2/8 |
| M2 | every logo in one 112×40 box again | 1/8 |
| M3 | six columns at `sm` (the six over two wrap) | 1/8 |
| M4 | Amazon's nudge removed | 1/8 |
| M5 | a ninth logo file added but not listed | 1/8 |
| M6 | WebMD's aspect left stale after a file swap | 1/8 |

## Checks

- `npm run typecheck`: passes.
- `npm test`: 75/75 (67 before, plus these 8).
- No database, server action or migration changes; the integration suite is untouched and runs in CI.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
