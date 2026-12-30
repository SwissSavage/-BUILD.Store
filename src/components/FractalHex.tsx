/**
 * The hexagon field behind Future Modern card art.
 *
 * Nested hexagons and a centre dot, one shape at three scales inside
 * a single tile. Lines take `currentColor`, so the caller tints it.
 * Drawn once here so card backs and document covers stay the same
 * pattern rather than two that look nearly alike.
 */
import { useId } from "react";
import { cn } from "@/lib/cn";

export function FractalHex({
  color,
  className,
  tile,
}: {
  color: string;
  className?: string;
  /**
   * Hexagon width in pixels. Leave it out on a card, where the field
   * scales with the card. Set it on anything wide, where scaling would
   * blow one hexagon up to the size of a hand.
   */
  tile?: number;
}) {
  const patternId = `fm-fractal-hex-${useId().replace(/:/g, "")}`;
  return (
    <svg
      className={cn("pointer-events-none absolute inset-0 h-full w-full", className)}
      viewBox={tile ? undefined : "0 0 100 100"}
      preserveAspectRatio="xMidYMid slice"
      style={{ color }}
      aria-hidden
    >
      <defs>
        <pattern
          id={patternId}
          x="0"
          y="0"
          width="18"
          height="15.6"
          patternUnits="userSpaceOnUse"
          patternTransform={tile ? `scale(${tile / 18})` : undefined}
        >
          <polygon
            points="9,0 18,4.6 18,11.5 9,15.6 0,11.5 0,4.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.4"
            opacity="0.55"
          />
          <polygon
            points="9,3 15.5,7 15.5,12 9,13 2.5,12 2.5,7"
            fill="none"
            stroke="currentColor"
            strokeWidth="0.3"
            opacity="0.75"
          />
          <circle cx="9" cy="8" r="0.55" fill="currentColor" opacity="0.9" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${patternId})`} />
    </svg>
  );
}
