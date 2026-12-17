import { Button } from "@/components/Button";
/**
 * Top navigation. Server component — reads session from auth-stub.
 *
 * Shape:
 *   - logged-out: home link + signup CTA
 *   - logged-in (member): dashboard, projects, wallet, showcase, profile
 *   - admin flag adds: an Admin dropdown with quick links + a
 *     "View site as" picker (Viewer / one user per membership tier /
 *     other admins). Picks land via the `viewAsUser` server action;
 *     the persistent ViewingAsBanner lives above this header and lets
 *     the admin flip back.
 *
 * Marquee banner stays as a Future Modern signature.
 */
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth-stub";
import { viewAsUser } from "@/lib/auth-actions";
import { cn } from "@/lib/cn";
import { adminNavGroups, type AdminQueueCounts } from "@/lib/admin-nav";
import { HoverDropdown } from "@/components/HoverDropdown";
import { getAllUsers } from "@/lib/readers/users";
import { safely } from "@/lib/readers";
import {
  unreadNotificationCount,
  unreadNotificationCountByKind,
} from "@/lib/readers/notifications";
import { CONTEXTUAL_NOTIFICATION_KINDS } from "@/lib/contextual-notifications";
import { getAdminQueueCounts } from "@/lib/readers/admin-queue-counts";
import { ContextualNotificationLink } from "@/components/ContextualNotificationLink";
import {
  TIER_LABELS,
  adminName,
  type MembershipTier,
  type User,
} from "@/lib/types";
import { StoreDropdown } from "@/components/StoreDropdown";
import { JobsDropdown } from "@/components/JobsDropdown";
import { ProfileMenu } from "@/components/ProfileMenu";
import { MobileMenuApp } from "@/components/MobileMenuApp";
import { Marquee } from "@/components/Marquee";

const VIEW_AS_TIER_ORDER: MembershipTier[] = [
  "partner", "member",
];

/**
 * Pick one representative member per tier for the admin view-as menu.
 *
 * Reader swap 2026-09-03. This read MOCK_USERS, so "view as" offered
 * seed accounts. Every one of them either fails to load (auth-stub is
 * database-only since the impersonation security fix) or shows an
 * admin a tour of fixture data and lets them believe it is the
 * product. View-as is a debugging tool whose entire value is seeing
 * what a real member sees.
 *
 * Sorted by id so the same person surfaces each render rather than
 * the menu reshuffling as the roster grows.
 */
function pickViewAsTargets(self: User, roster: User[]): {
  byTier: Array<{ tier: MembershipTier; user: User }>;
  otherAdmins: User[];
} {
  const sorted = [...roster].sort((a, b) => a.id.localeCompare(b.id));
  const byTier = VIEW_AS_TIER_ORDER.flatMap((tier) => {
    const u = sorted.find(
      (x) => x.id !== self.id && x.membershipTier === tier && !x.isAdmin,
    );
    return u ? [{ tier, user: u }] : [];
  });
  const otherAdmins = sorted.filter((u) => u.isAdmin && u.id !== self.id);
  return { byTier, otherAdmins };
}

export async function Nav() {
  const user = await getCurrentUser();
  const isLoggedIn = !!user;
  const [unread, projectActivityCount, orderActivityCount, walletActivityCount, communityActivityCount, adminQueueCounts] = isLoggedIn
    ? await Promise.all([
        unreadNotificationCount(user!.id),
        user!.isAdmin
          ? Promise.resolve(0)
          : unreadNotificationCountByKind(user!.id, CONTEXTUAL_NOTIFICATION_KINDS.projects),
        unreadNotificationCountByKind(user!.id, CONTEXTUAL_NOTIFICATION_KINDS.orders),
        unreadNotificationCountByKind(user!.id, CONTEXTUAL_NOTIFICATION_KINDS.wallet),
        unreadNotificationCountByKind(user!.id, CONTEXTUAL_NOTIFICATION_KINDS.community),
        user!.isAdmin ? getAdminQueueCounts() : Promise.resolve({}),
      ])
    : [0, 0, 0, 0, 0, {} as AdminQueueCounts];
  const adminQueueCount = (Object.values(adminQueueCounts) as Array<number | undefined>)
    .reduce<number>((total, count) => total + (count ?? 0), 0);
  const isDevelopmentBuild =
    process.env.DEV_BUILD?.trim().toLowerCase() === "true";

  return (
    <header
      className={cn(
        "sticky z-40 w-full border-b border-[var(--surface-border)] bg-[var(--surface)]/90 backdrop-blur-sm",
        isDevelopmentBuild ? "top-7" : "top-0",
      )}
    >
      <div className="mx-auto flex max-w-app items-center justify-between gap-4 px-6 py-4">
        <Link
          href="/"
          aria-label="Future Modern home"
          className="flex items-center gap-2.5 font-display text-xl font-semibold tracking-tight transition-opacity hover:opacity-80"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/brand/turtle.png"
            alt=""
            aria-hidden="true"
            className="h-9 w-9 object-contain"
          />
          <span>
            $BUILD<span style={{ color: "var(--fm-magenta-text)" }}>.</span>Store
          </span>
        </Link>

        <Marquee />

        {/* Desktop nav — hidden on mobile so 10+ auth links don't wrap
            into a mess. Mobile users get the MobileMenuApp drawer
            rendered further down. */}
        <nav className="hidden items-center gap-4 text-sm md:flex">
          {isLoggedIn ? (
            <>
              <Link href="/dashboard" className={navLink}>Dashboard</Link>
              <JobsDropdown
                projectCount={user!.isAdmin ? 0 : projectActivityCount}
                projectCountLabel={
                  "unread project updates"
                }
              />
              <StoreDropdown />
              <ContextualNotificationLink href="/orders" area="orders" className={cn(navLink, "inline-flex items-center gap-1.5")}>
                Orders
                {orderActivityCount > 0 && <NavCount count={orderActivityCount} singularLabel="unread order update" pluralLabel="unread order updates" />}
              </ContextualNotificationLink>
              <Link href="/portfolio" className={navLink}>Portfolio</Link>
              <ContextualNotificationLink href="/community" area="community" className={cn(navLink, "inline-flex items-center gap-1.5")}>
                Community
                {communityActivityCount > 0 && <NavCount count={communityActivityCount} singularLabel="unread community update" pluralLabel="unread community updates" />}
              </ContextualNotificationLink>
              {/* Artists (profileMode "epk") get a dedicated EPK editor
                  link — separate from the profile dropdown because EPK
                  is a distinct authoring surface, not a personal-scope
                  utility. */}
              {!user!.isAdmin && user!.profileMode === "epk" && (
                <Link href="/profile/epk" className={navLink}>EPK</Link>
              )}
              {user!.isAdmin && (
                <AdminDropdown
                  self={user!}
                  queueCounts={adminQueueCounts}
                  queueCount={adminQueueCount}
                />
              )}
              {/* Personal-scope surfaces (profile, notifications, locker,
                  wallet, agreements, jobs status, sign out) live inside
                  the avatar dropdown per Rob's beta note #2 / task #60.
                  Keeps the top nav focused on discovery + platform-wide
                  surfaces. */}
              <ProfileMenu user={user!} unreadNotificationCount={unread} walletNotificationCount={walletActivityCount} />
            </>
          ) : (
            <>
              <a href="https://afuturemodern.com" className={navLink}>Future Modern</a>
              <Link href="/about" className={navLink}>About</Link>
              <StoreDropdown />
              <JobsDropdown />
              <Link href="/portfolio" className={navLink}>Portfolio</Link>
              <Link href="/community" className={navLink}>Community</Link>
              <Link href="/partners" className={navLink}>Partners</Link>
              <Link href="/whitelist" className={navLink}>Whitelist</Link>
              {/* Talent application is a quiet text link — the contributor
                  path is real but earned-by-vouch by default; the loud CTA
                  stays on the client side ($BUILD a team) where the
                  revenue is. */}
              <Link href="/signup/join" className={navLink}>
                Join as talent
              </Link>
              <Link href="/signin" className={navLink}>
                Sign in
              </Link>
              <Link
                href="/signup"
                className="rounded-full bg-ink px-4 py-2 text-xs font-medium text-[var(--surface)] transition-colors hover:bg-brand-magenta hover:text-black"
              >
                $BUILD a team
              </Link>
            </>
          )}
        </nav>

        {/* Mobile hamburger — visible only on mobile. Opens a full-
            screen drawer with the same links stacked vertically, plus
            an Admin section (flattened, no view-as picker) when the
            user is an admin. */}
        <div className="md:hidden">
          <MobileMenuApp
            isLoggedIn={isLoggedIn}
            isAdmin={!!user?.isAdmin}
            isEpk={user?.profileMode === "epk"}
            unread={unread}
            projectActivityCount={projectActivityCount}
            orderActivityCount={orderActivityCount}
            walletActivityCount={walletActivityCount}
            communityActivityCount={communityActivityCount}
            adminQueueCounts={adminQueueCounts}
            adminQueueCount={adminQueueCount}
          />
        </div>
      </div>
    </header>
  );
}

const navLink = "text-ink-muted hover:text-ink transition-colors";

function NavCount({
  count,
  singularLabel,
  pluralLabel,
}: {
  count: number;
  singularLabel: string;
  pluralLabel: string;
}) {
  const label = count === 1 ? singularLabel : pluralLabel;
  return (
    <span
      className="inline-flex min-w-4 items-center justify-center rounded-full bg-brand-magenta px-1.5 py-0.5 text-[10px] font-semibold leading-none text-black"
      aria-label={`${count} ${label}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

/**
 * Admin nav button + view-as dropdown. Opens on hover
 * so it works without client JS. Submitting a "View as" button posts
 * to `viewAsUser`, which sets the session cookie to the chosen target
 * and redirects to /. The persistent ViewingAsBanner (above this nav)
 * handles the flip-back affordance.
 */
async function AdminDropdown({
  self,
  queueCounts,
  queueCount,
}: {
  self: User;
  queueCounts: AdminQueueCounts;
  queueCount: number;
}) {
  const { users: roster } = await safely(() => getAllUsers(), {
    users: [],
    source: "postgres" as const,
  });
  const { byTier, otherAdmins } = pickViewAsTargets(self, roster);

  return (
    <HoverDropdown
      label={
        <>
          <span>Admin</span>
          {queueCount > 0 && (
            <NavCount
              count={queueCount}
              singularLabel="admin item needs review"
              pluralLabel="admin items need review"
            />
          )}
        </>
      }
      href="/admin"
      width="w-72"
      triggerClassName={cn(navLink, "hover:opacity-80")}
      triggerStyle={{ color: "var(--fm-magenta-text)" }}
    >
        {/* Personal — admins land here for their own profile.
            Pulled out of the main nav row so the row stays scannable. */}
        <Link
          href="/profile"
          className="block rounded-lg px-3 py-2 hover:bg-[var(--surface-inset)]"
        >
          Profile
        </Link>
        <div className="my-2 border-t border-[var(--surface-border)]" />
        <Link
          href="/admin"
          className="block rounded-lg px-3 py-2 hover:bg-[var(--surface-inset)]"
        >
          Admin home
        </Link>

        {/* Rendered from ADMIN_NAV in src/lib/admin-nav.ts, which the
            admin home tiles and the mobile menu also read. These three
            used to be separate hand-kept lists and had drifted far
            enough apart that /admin/inbound, where every signup lands,
            appeared in none of them.

            Native <details> per section — same progressive-enhancement
            pattern as JobsDropdown/StoreDropdown. Each summary shows
            the count of items inside so admin can tell what's under
            the fold. */}
        {adminNavGroups().map((section) => (
          <AdminSection
            key={section.group}
            label={section.label}
            count={section.entries.length}
          >
            {section.entries.map((entry) => (
              <AdminLink
                key={entry.href}
                href={entry.href}
                count={queueCounts[entry.href] ?? 0}
              >
                {entry.label}
              </AdminLink>
            ))}
          </AdminSection>
        ))}

        <div className="my-2 border-t border-[var(--surface-border)]" />
        <p className="px-3 pt-1 text-[10px] uppercase tracking-wider text-ink-muted">
          View site as
        </p>
        <form action={viewAsUser} className="mt-1 space-y-0.5">
          <ViewAsButton target="viewer" label="Viewer (signed out)" />
          {byTier.map(({ tier, user }) => (
            <ViewAsButton
              key={user.id}
              target={user.id}
              label={`${adminName(user)} · ${TIER_LABELS[tier]}`}
            />
          ))}
          {otherAdmins.length > 0 && (
            <>
              <p className="px-3 pt-2 text-[10px] uppercase tracking-wider text-ink-muted">
                Other admins
              </p>
              {otherAdmins.map((u) => (
                <ViewAsButton
                  key={u.id}
                  target={u.id}
                  label={`${adminName(u)} · Admin`}
                />
              ))}
            </>
          )}
        </form>
        <p className="mt-2 px-3 pb-1 text-[10px] text-ink-faint">
          Sandbox preview only. A pink banner stays at the top until
          you flip back.
        </p>
    </HoverDropdown>
  );
}

function ViewAsButton({ target, label }: { target: string; label: string }) {
  return (
    <Button
      type="submit"
      name="target"
      value={target}
      className="block w-full rounded-lg px-3 py-1.5 text-left hover:bg-[var(--surface-inset)]"
    >
      {label}
    </Button>
  );
}

/**
 * Collapsible section inside the admin dropdown. Native <details> so
 * it works without client JS. Summary shows the section label and a
 * small item-count badge so admin can see what's under the fold
 * without opening it.
 */
function AdminSection({
  label,
  count,
  children,
}: {
  label: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between rounded-lg px-3 py-2 text-[11px] uppercase tracking-wider text-ink-muted hover:bg-[var(--surface-inset)]">
        <span>{label}</span>
        <span className="text-[10px] text-ink-faint">
          {count}
          <span className="ml-1 group-open:hidden">▸</span>
          <span className="ml-1 hidden group-open:inline">▾</span>
        </span>
      </summary>
      <div className="ml-2 border-l border-[var(--surface-border)] pl-1">
        {children}
      </div>
    </details>
  );
}

function AdminLink({
  href,
  children,
  count = 0,
}: {
  href: string;
  children: React.ReactNode;
  count?: number;
}) {
  return (
    <Link
      href={href}
      className="flex items-center justify-between gap-3 rounded-lg px-3 py-1.5 text-sm hover:bg-[var(--surface-inset)]"
    >
      <span>{children}</span>
      {count > 0 && (
        <NavCount
          count={count}
          singularLabel="item needs review"
          pluralLabel="items need review"
        />
      )}
    </Link>
  );
}
