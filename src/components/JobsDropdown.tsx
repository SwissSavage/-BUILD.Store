/**
 * Jobs nav dropdown. Consolidates the three related surfaces —
 * public Listings (/jobs), Contracts (/contracts), and signed-in Projects
 * (/projects) — under one nav entry so the header row stays
 * scannable (Rob beta note #1, task #59).
 *
 * Opens on hover via the shared HoverDropdown — see that file for why
 * the native <details> pattern was dropped (panels stayed open when
 * you moved to another nav item).
 */
import Link from "next/link";
import { HoverDropdown } from "@/components/HoverDropdown";
import { ContextualNotificationLink } from "@/components/ContextualNotificationLink";

const navLink = "text-ink-muted hover:text-ink transition-colors";

interface JobsDropdownItem {
  href: string;
  label: string;
  blurb: string;
}

const ITEMS: JobsDropdownItem[] = [
  {
    href: "/jobs",
    label: "Listings",
    blurb: "Open roles — full-time, part-time, contract-to-hire.",
  },
  {
    href: "/contracts",
    label: "Contracts",
    blurb: "Short-term gigs open for bids.",
  },
  {
    href: "/projects",
    label: "Projects",
    blurb: "Active builds recruiting contributors.",
  },
  {
    href: "/case-studies",
    label: "Case studies",
    blurb: "Completed contracts delivered through the cooperative.",
  },
];

export function JobsDropdown({
  projectCount = 0,
  projectCountLabel = "unread project updates",
}: {
  projectCount?: number;
  projectCountLabel?: string;
}) {
  return (
    <HoverDropdown
      label={
        <>
          <span>Jobs</span>
          {projectCount > 0 && (
            <span
              className="inline-flex min-w-4 items-center justify-center rounded-full bg-brand-magenta px-1.5 py-0.5 text-[10px] font-semibold leading-none text-black"
              aria-label={`${projectCount} ${projectCountLabel}`}
            >
              {projectCount > 99 ? "99+" : projectCount}
            </span>
          )}
        </>
      }
      href="/jobs"
      triggerClassName={navLink}
    >
      {ITEMS.map((item) => (
        item.href === "/projects" ? (
          <ContextualNotificationLink
            key={item.href}
            href={item.href}
            area="projects"
            className="block rounded-lg px-3 py-2 hover:bg-[var(--surface-inset)]"
          >
            <span className="flex items-center justify-between gap-3 font-medium">
              {item.label}
              {projectCount > 0 && (
                <span
                  className="inline-flex min-w-4 items-center justify-center rounded-full bg-brand-magenta px-1.5 py-0.5 text-[10px] font-semibold leading-none text-black"
                  aria-label={`${projectCount} ${projectCountLabel}`}
                >
                  {projectCount > 99 ? "99+" : projectCount}
                </span>
              )}
            </span>
            <span className="mt-0.5 block text-[11px] text-ink-faint">
              {item.blurb}
            </span>
          </ContextualNotificationLink>
        ) : (
          <Link
            key={item.href}
            href={item.href}
            className="block rounded-lg px-3 py-2 hover:bg-[var(--surface-inset)]"
          >
            <span className="flex items-center justify-between gap-3 font-medium">
              {item.label}
            </span>
            <span className="mt-0.5 block text-[11px] text-ink-faint">
              {item.blurb}
            </span>
          </Link>
        )
      ))}
    </HoverDropdown>
  );
}
