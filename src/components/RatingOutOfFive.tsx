/**
 * Ratings on /admin/reserve, shown as stars out of 5.
 *
 * Every rating column holds integer half-steps 2..10 since
 * drizzle/0054 (8 is 4.0 stars). The reserve page printed them in two
 * places with the stars scale implied, and both leaked half-steps:
 *
 *   - the PM chip over the graduated release form read "8.0 / 5" for
 *     a 4-star rating until #372 converted it at the read;
 *   - the composite snapshots the release writes kept the half-step
 *     itself until #372 (admin 8.00, composite 8.000), and the page
 *     still prints those rows as stored.
 *
 * Both now go through formatStarsOutOfFive in src/lib/ratings.ts, the
 * shared formatter, which refuses anything outside 0..5. Refused, a
 * value is flagged off scale and shown as stored. It is never halved
 * here: below 5 a half-step and a star value look the same, so
 * converting only what is above 5 would be a guess, and the release a
 * snapshot drove is already recorded beside it.
 *
 * Takes values in stars. Converting a stored half-step is the
 * caller's job, with toStars; this is the guard behind it.
 *
 * No database imports: presentational, data comes in as props.
 */
import { formatStarsOutOfFive } from "@/lib/ratings";
import { StatusPill } from "@/components/StatusPill";

/** A stored rating that cannot be stars: flagged, shown as stored. */
export function OffScale({ value }: { value: number }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <StatusPill tone="bad" className="px-2 py-0 text-[10px]">
        Off scale
      </StatusPill>
      <span className="font-mono text-[11px] text-ink-muted">
        stored {String(value)}, not 0 to 5 stars
      </span>
    </span>
  );
}

/**
 * Read-only rating display with source attribution. Admin cannot
 * edit; they see the value and where it came from. Renders a
 * "missing" state when the source hasn't submitted yet.
 */
export function RatingChip({
  label,
  value,
  source,
  compact,
}: {
  label: string;
  /** In stars, already converted from half-steps. */
  value: number | null;
  source: string;
  compact?: boolean;
}) {
  const missing = value === null;
  const shown = missing ? null : formatStarsOutOfFive(value);
  return (
    <div
      className={`rounded-md border px-3 py-2 ${
        missing
          ? "border-brand-magenta/30 bg-brand-magenta/5"
          : "border-[var(--surface-border)] bg-[var(--surface-inset)]"
      } ${compact ? "text-[11px]" : ""}`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-[11px] uppercase tracking-wider text-ink-muted">
          {label}
        </span>
        <span
          className={`font-mono text-sm ${
            missing ? "text-brand-magentaText" : "text-ink"
          }`}
        >
          {missing ? "not rated" : (shown ?? <OffScale value={value} />)}
        </span>
      </div>
      <p className="mt-0.5 text-[10px] text-ink-faint">source: {source}</p>
    </div>
  );
}

/**
 * One value from a composite snapshot: "4 / 5", "not rated" when the slot was
 * empty, or flagged off scale. The numeric columns arrive from
 * node-postgres as strings, so it takes either.
 */
export function SnapshotStars({ value }: { value: number | string | null }) {
  if (value === null || value === undefined) return <>not rated</>;
  const n = Number(value);
  return <>{formatStarsOutOfFive(n) ?? <OffScale value={n} />}</>;
}

/** True when any value in a snapshot cannot be stars. */
export function snapshotOffScale(
  values: Array<number | string | null | undefined>,
): boolean {
  return values.some(
    (v) => v !== null && v !== undefined && formatStarsOutOfFive(Number(v)) === null,
  );
}
