/**
 * The rating control. One of them, everywhere.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-21)
 *
 * Jamar, looking at one page: "There should not be a mix of dropdown
 * and click ratings. Half stars should be literal, like through
 * shading, like on review sites: you shade the amount of the star
 * that reflects your rating."
 *
 * The page had three. Peer review used a dropdown of whole stars
 * written out as ★★★★ Strong. The admin review used a row of chips
 * reading 1, 1.5, 2, 2.5 and so on, which is a scale drawn as a
 * number line. The engagement rating used a third dropdown. Same
 * question, same scale, three instruments, and the chips in
 * particular read as data entry rather than as a rating.
 *
 * So: five stars, each one two clickable halves. Clicking the left
 * half of the fourth star is 3.5 and it shades half of that star,
 * which is what the score means. Nothing to read, nothing to decode.
 *
 * ─────────────────────────────────────────────────────────────
 * HALF-STEPS, ALWAYS
 *
 * It posts 2..10, the storage unit since drizzle/0054, never 1..5.
 * The old peer dropdown posted whole stars and the action doubled
 * them on the way in, so the two scales met in a converter and a
 * reviewer who meant 3.5 had nowhere to say it. One unit from the
 * click to the column.
 *
 * Presentational. Everything arrives as a prop, nothing here reaches
 * the database.
 * ─────────────────────────────────────────────────────────────
 */
"use client";

import { useId, useState } from "react";
import { HALF_STEPS, formatStars } from "@/lib/ratings";

const GOLD = "#F0B429";
const EMPTY = "#3A3A42";

/**
 * One star, shaded none, half or full. A gradient stop at 50%, not
 * two glyphs side by side.
 *
 * The gradient id comes from useId, not Math.random. A random id is a
 * different string on the server than in the browser, so React
 * reports a hydration mismatch and, worse, the two halves can end up
 * pointing at a definition that is not there.
 */
function Star({ fill, idSeed }: { fill: "none" | "half" | "full"; idSeed: string }) {
  const id = `half-${idSeed}`;
  const path =
    "M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5L2.6 9.4l6.5-.9z";
  return (
    <svg viewBox="0 0 24 24" className="h-7 w-7" aria-hidden="true">
      {fill === "half" && (
        <defs>
          <linearGradient id={id}>
            <stop offset="50%" stopColor={GOLD} />
            <stop offset="50%" stopColor={EMPTY} />
          </linearGradient>
        </defs>
      )}
      <path
        d={path}
        fill={fill === "none" ? EMPTY : fill === "full" ? GOLD : `url(#${id})`}
      />
    </svg>
  );
}

export function StarPicker({
  name,
  defaultValue = null,
  // Accepted so call sites read the same as the fields beside them.
  // Not passed to an input: the only control carrying the value is
  // hidden, and a hidden required field makes the browser refuse to
  // submit while being unable to focus what it is complaining about.
  // The actions validate the value and say so in words.
  required = false,
  allowSkip = false,
  onChangeValue,
  label,
  autoFocus,
}: {
  /** Form field name. Posts half-steps 2..10, or "" when skipped. */
  name: string;
  defaultValue?: number | null;
  required?: boolean;
  /** A skip affordance, for questions a reviewer may have no view on. */
  allowSkip?: boolean;
  onChangeValue?: (value: number | null) => void;
  label?: string;
  /**
   * Accepted and ignored, so the feedback rails keep reading the way
   * they did. A rating control that takes focus on load scrolls the
   * reader past the question it answers.
   */
  autoFocus?: boolean;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [value, setValue] = useState<number | null>(defaultValue);
  const [hover, setHover] = useState<number | null>(null);
  void required;
  void autoFocus;
  const shown = hover ?? value;

  function pick(next: number | null) {
    setValue(next);
    onChangeValue?.(next);
  }

  return (
    <div>
      {label && (
        <span className="block text-[11px] uppercase tracking-wider text-ink-muted">
          {label}
        </span>
      )}
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <div
          className="flex items-center"
          onMouseLeave={() => setHover(null)}
          role="group"
          aria-label={label ?? "Rating"}
        >
          {[1, 2, 3, 4, 5].map((star) => {
            // Half-steps run 2..10, so star n is covered by 2n-1 and 2n.
            const halfValue = star * 2 - 1;
            const fullValue = star * 2;
            const fill =
              shown === null || shown < halfValue
                ? "none"
                : shown === halfValue
                  ? "half"
                  : "full";
            return (
              <span key={star} className="relative inline-block">
                <Star fill={fill} idSeed={`${uid}-${star}`} />
                {/*
                  Two hit areas over one star. The left half is the
                  .5, which is the whole point of drawing it this way:
                  the thing you click is the thing you see shaded.
                */}
                {[halfValue, fullValue].map((hs, i) =>
                  // 1 is not a legal half-step (the scale starts at
                  // 2, one full star), so the first star's left half
                  // takes the minimum rather than an invalid value.
                  {
                    const posts = hs === 1 ? 2 : hs;
                    return (
                      <button
                        key={hs}
                        type="button"
                        aria-label={`${formatStars(posts)} stars`}
                        onMouseEnter={() => setHover(posts)}
                        onClick={() => pick(posts)}
                        className="absolute top-0 h-full w-1/2 cursor-pointer"
                        style={{ left: i === 0 ? 0 : "50%" }}
                      />
                    );
                  },
                )}
              </span>
            );
          })}
        </div>

        <span className="text-xs tabular-nums text-ink-muted">
          {shown === null ? "Not rated" : `${formatStars(shown)} of 5`}
        </span>

        {allowSkip && (
          <button
            type="button"
            onClick={() => pick(null)}
            className="text-[11px] text-ink-faint underline-offset-2 hover:text-ink-muted hover:underline"
          >
            skip
          </button>
        )}
      </div>

      {/*
        The value the form actually posts. A hidden input rather than
        a radio group because the stars are the control: a visible
        radio beside them is a second answer to the same question.
        Keyboard users get the radios below, visually hidden.
      */}
      <input type="hidden" name={name} value={value ?? ""} />
      {/*
        Which unit the value above is in.
        ─────────────────────────────────────────────────────────
        A posted 5 is a legal half-step (2.5 stars) and a legal whole
        star (5 stars), so the number cannot say which was meant. The
        readers used to infer it, which turned every integration test
        posting whole stars red and, worse, would have halved a
        rating posted by a form that was already open in somebody's
        tab when this control shipped.
        So the control states its unit, the readers believe it, and a
        post without this field is read the old way.
      */}
      <input type="hidden" name={`${name}__unit`} value="half" />
      <div className="sr-only">
        {HALF_STEPS.map((hs) => (
          <label key={hs}>
            <input
              type="radio"
              name={`${name}__a11y`}
              value={hs}
              checked={value === hs}
              onChange={() => pick(hs)}
            />
            {formatStars(hs)} stars
          </label>
        ))}
      </div>
    </div>
  );
}
