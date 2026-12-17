/**
 * The links in the account menus: the desktop profile menu
 * (`ProfileMenu`) and the mobile menu (`MobileMenuApp`). Plain data,
 * so the menus render it and a test can check it.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-11)
 *
 * Both menus had "Signed agreements" and "Open agreements", each
 * pointing at /profile/edit/paperwork. That page has one list, with
 * unsigned rows shown in it as unsigned, so the second entry promised
 * a view that does not exist. Both menus key their rows on the href,
 * so the pair also collided: React warned on every page with the
 * profile menu, and may drop or duplicate one of the rows. One entry
 * now, and src/lib/account-menu-links.test.ts fails if any list here
 * repeats an href.
 * ─────────────────────────────────────────────────────────────
 */
import type { ContextualNotificationArea } from "@/lib/contextual-notifications";

export interface MenuLink {
  href: string;
  label: string;
}

export interface ProfileMenuLink extends MenuLink {
  blurb?: string;
  icon?: string; // simple emoji/glyph: Rob asked for a bell on notifications
  /** Which count the menu shows as a badge on this row, if any. */
  count?: "notifications" | "wallet";
  area?: ContextualNotificationArea;
}

const AGREEMENTS = {
  href: "/profile/edit/paperwork",
  label: "Agreements",
} as const;

/** The desktop profile menu, behind the avatar. */
export const PROFILE_MENU_LINKS: readonly ProfileMenuLink[] = [
  { href: "/profile", label: "Profile", blurb: "Edit your name, tagline, skills, portfolio." },
  {
    href: "/notifications",
    label: "Notifications",
    icon: "🔔",
    blurb: "Activity, mentions, and system pings.",
    count: "notifications",
  },
  {
    href: "/locker",
    label: "Locker",
    blurb: "Your media assets, uploads, and in-review submissions.",
  },
  {
    href: "/wallet",
    label: "Wallet",
    blurb: "$BUILD balance, payout method, transaction ledger.",
    count: "wallet",
    area: "wallet",
  },
  {
    ...AGREEMENTS,
    blurb: "Everything you have signed, and anything waiting for your signature.",
  },
  {
    href: "/projects?status=active",
    label: "Current jobs",
    blurb: "Contracts and projects in flight.",
  },
  {
    href: "/projects?status=completed",
    label: "Completed jobs",
    blurb: "Wrapped work and case studies.",
  },
  {
    href: "/policies/covenant",
    label: "Review T&C",
    blurb: "The Cooperative Covenant: what you agreed to. Always browseable.",
  },
];

/** Mobile menu, signed in: the main destinations. */
export const MOBILE_MEMBER_LINKS: readonly MenuLink[] = [
  { href: "/dashboard", label: "Dashboard" },
  { href: "/jobs", label: "Jobs" },
  { href: "/contracts", label: "Contracts" },
  { href: "/projects", label: "Projects" },
  { href: "/store", label: "Store" },
  { href: "/orders", label: "Orders" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/community", label: "Community" },
];

/** Mobile menu, signed in: the account section. */
export const MOBILE_ACCOUNT_LINKS: readonly MenuLink[] = [
  { href: "/profile", label: "Profile" },
  { href: "/locker", label: "Locker" },
  { href: "/wallet", label: "Wallet" },
  AGREEMENTS,
];

/** Mobile menu, signed out. */
export const MOBILE_PUBLIC_LINKS: readonly MenuLink[] = [
  { href: "https://afuturemodern.com", label: "Future Modern" },
  { href: "/about", label: "About" },
  { href: "/store", label: "Store" },
  { href: "/jobs", label: "Jobs" },
  { href: "/contracts", label: "Contracts" },
  { href: "/portfolio", label: "Portfolio" },
  { href: "/community", label: "Community" },
  { href: "/cohort", label: "Cohort" },
  { href: "/articles", label: "Articles" },
  { href: "/partners", label: "Partners" },
  { href: "/whitelist", label: "Whitelist" },
];

/** Mobile menu, signed out: the way in. */
export const MOBILE_PUBLIC_AUTH_LINKS: readonly MenuLink[] = [
  { href: "/signup/join", label: "Join as talent" },
  { href: "/signin", label: "Sign in" },
];
