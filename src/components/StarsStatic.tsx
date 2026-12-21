/**
 * A rating that has been given, drawn the way it was given.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-21)
 *
 * Jamar: "There should be something that makes feedback static. Like
 * a next step confirming reviews are done, with an option to go back
 * and edit."
 *
 * A submitted review rendered as the same open form with the values
 * filled in, which was a deliberate choice: an earlier read-only stub
 * made a correction look impossible. But a form that looks identical
 * before and after answers the wrong question. Standing in front of
 * it, you cannot tell whether you have reviewed Ozy or are about to.
 *
 * So the answer is static and the edit is a step you take. Same
 * stars, no hit areas.
 *
 * Takes half-steps 2..10, the storage unit, and converts for the
 * label. Presentational.
 * ─────────────────────────────────────────────────────────────
 */
import { formatStars } from "@/lib/ratings";

const GOLD = "#F0B429";
const EMPTY = "#3A3A42";
const PATH =
  "M12 2.6l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5L2.6 9.4l6.5-.9z";

export function StarsStatic({
  value,
  label,
  size = "md",
}: {
  /** Half-steps 2..10, or null for an unanswered question. */
  value: number | null;
  label?: string;
  size?: "sm" | "md";
}) {
  const px = size === "sm" ? "h-4 w-4" : "h-6 w-6";
  return (
    <div>
      {label && (
        <span className="block text-[11px] uppercase tracking-wider text-ink-muted">
          {label}
        </span>
      )}
      <div className="mt-0.5 flex items-center gap-2">
        <div className="flex items-center">
          {[1, 2, 3, 4, 5].map((star) => {
            const half = star * 2 - 1;
            const full = star * 2;
            const fill =
              value === null || value < half
                ? "none"
                : value === half
                  ? "half"
                  : "full";
            const gid = `s-${label ?? "r"}-${value ?? "x"}-${star}`;
            return (
              <svg
                key={star}
                viewBox="0 0 24 24"
                className={px}
                aria-hidden="true"
              >
                {fill === "half" && (
                  <defs>
                    <linearGradient id={gid}>
                      <stop offset="50%" stopColor={GOLD} />
                      <stop offset="50%" stopColor={EMPTY} />
                    </linearGradient>
                  </defs>
                )}
                <path
                  d={PATH}
                  fill={
                    fill === "none"
                      ? EMPTY
                      : fill === "full"
                        ? GOLD
                        : `url(#${gid})`
                  }
                />
              </svg>
            );
          })}
        </div>
        <span className="text-xs tabular-nums text-ink-muted">
          {value === null ? "Not answered" : `${formatStars(value)} of 5`}
        </span>
      </div>
    </div>
  );
}
