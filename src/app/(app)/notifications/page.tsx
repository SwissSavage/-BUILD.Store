import { Button } from "@/components/Button";
/**
 * Notifications inbox (Phase 2.4 sandbox).
 *
 * One screen, two lanes:
 *   - Unread (top) — anything still flagged readAt: null
 *   - Earlier (bottom) — already-acknowledged entries, kept around so
 *     a member can re-find a deep link they followed last week
 *
 * Each row is its own form so clicking the title both marks the entry
 * read AND redirects the user to the underlying surface (order detail,
 * admin queue, etc.). Mark-all-read is a single button at the top.
 *
 * REPLACE WITH: a Drizzle query on the `notifications` table filtered
 * to the current user, ordered by createdAt desc. Server actions stay
 * the same shape.
 */
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth-stub";
import {
  notificationsForUser,
  unreadNotificationCount,
} from "@/lib/readers/notifications";
import { eq } from "drizzle-orm";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import {
  markAllNotificationsRead,
  markNotificationRead,
  setEmailNotificationPreference,
} from "@/lib/notification-actions";
import { NOTIFICATION_KIND_LABELS, type NotificationKind } from "@/lib/types";
import { Card, CardEyebrow } from "@/components/Card";

const KIND_ACCENT: Record<NotificationKind, string> = {
  order_status: "#5070F0",
  order_tracking: "#5070F0",
  split_distributed: "#007048",
  contract_stage: "#5070F0",
  invoice_received: "#007048",
  rfp_status: "#D828A0",
  // Magenta, the loudest accent available. A contract waiting on you
  // is the highest-consequence thing in a member's inbox.
  engagement_terms_review: "#D828A0",
  engagement_terms_accepted: "#007048",
  engagement_terms_declined: "#D828A0",
  membership_decision: "#D828A0",
  seller_application: "#D828A0",
  whitelist_decision: "#007048",
  direct_message: "#D828A0",
  landing_submission: "#5070F0",
  community_message: "#007048",
  project_application: "#5070F0",
  project_application_decision: "#D828A0",
  prospective_contribution: "#007048",
  internal_initiative: "#5070F0",
  member_initiative: "#5070F0",
  partner_initiative: "#5070F0",
  peer_review_requested: "#5070F0",
  customer_feedback_received: "#D828A0",
  customer_review_optin: "#5070F0",
  testimonial_published: "#007048",
  epk_submitted: "#5070F0",
  epk_published: "#007048",
  epk_revision_requested: "#D828A0",
  booking_request_received: "#5070F0",
  booking_request_approved: "#007048",
  booking_request_declined: "#D828A0",
  booking_confirmed: "#007048",
  milestone_due_soon: "#5070F0",
  milestone_due_important: "#D828A0",
  milestone_due_urgent: "#D828A0",
  milestone_overdue: "#D828A0",
  milestone_status_changed: "#5070F0",
  milestone_blocked: "#D828A0",
  project_weekly_rollup: "#5070F0",
  agreement_renewal_sixty_days: "#5070F0",
  agreement_renewal_thirty_days: "#5070F0",
  agreement_renewal_seven_days: "#D828A0",
  agreement_renewal_day_of: "#D828A0",
  agreement_renewal_overdue: "#D828A0",
  portfolio_fraud_flag: "#D828A0",
  rfp_quote_request: "#5070F0",
  quote_approved: "#007048",
  quote_declined: "#D828A0",
  candidate_deck_answered: "#007048",
  agreement_signature_completed: "#007048",
  documenso_account_ready: "#007048",
  // Circumvention. Amber rather than red: the member is being
  // asked to change something, not disciplined.
  profile_disclosure_fix: "#B4740F",
  profile_hidden_pending_fix: "#B4740F",
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export default async function NotificationsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/signin?next=/notifications");

  const all = await notificationsForUser(user.id);
  const unread = all.filter((n) => n.readAt === null);
  const earlier = all.filter((n) => n.readAt !== null);
  const unreadCount = await unreadNotificationCount(user.id);

  // Read the switch straight from the row rather than the session
  // object: the unsubscribe link flips it without a session, so a
  // cached session value would show the member the opposite of what
  // they just did.
  let emailEnabled = true;
  try {
    const [prefRow] = await db
      .select({ enabled: users.emailNotificationsEnabled })
      .from(users)
      .where(eq(users.id, user.id))
      .limit(1);
    emailEnabled = prefRow?.enabled ?? true;
  } catch (err) {
    console.error(`NOTIFICATION_PREF_READ_FAILED user=${user.id}`, err);
  }

  return (
    <div className="mx-auto max-w-app px-6 py-12">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <CardEyebrow>Inbox</CardEyebrow>
          <h1 className="mt-2 font-display text-4xl font-semibold">
            Notifications
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-ink-muted">
            Order transitions, RFP status changes, payouts, and admin
            messages routed to you. The same fan-out runs in production —
            this is the sandbox-shape.
          </p>
        </div>
        {unreadCount > 0 && (
          <form action={markAllNotificationsRead}>
            <Button
              type="submit"
              className="rounded-full border border-[var(--surface-border)] px-4 py-2 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
            >
              Mark all read ({unreadCount})
            </Button>
          </form>
        )}
      </div>

      {/*
        The member's control over the emailed copy (#323). It lives
        here rather than on a settings page nobody opens: this is the
        screen somebody lands on when they want these to stop, and the
        unsubscribe link in every email points back to it.
      */}
      <Card className="mt-8">
        <CardEyebrow>By email</CardEyebrow>
        <form
          action={setEmailNotificationPreference}
          className="mt-3 flex flex-wrap items-center justify-between gap-4"
        >
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              name="enabled"
              defaultChecked={emailEnabled}
              className="mt-1 h-4 w-4 accent-[var(--brand-magenta)]"
            />
            <span>
              {user.isAdmin
                ? "Email me when a client or a new lead does something"
                : "Email me when something is waiting on me"}
              <span className="mt-1 block text-xs text-ink-muted">
                {user.isAdmin
                  ? "Candidates picked, quotes approved or declined, website inquiries, bids and job applications. Everything else stays in the app."
                  : "Direct messages, changes requested on your work, decisions on what you submitted, quotes and reviews asked of you, a contract needing your signature, your share of a contract settling, and milestones due today or already late. Everything else stays in the app."}
              </span>
            </span>
          </label>
          <Button
            type="submit"
            className="rounded-full border border-[var(--surface-border)] px-4 py-2 text-xs hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Save
          </Button>
        </form>
      </Card>

      {all.length === 0 ? (
        <Card className="mt-10">
          <p className="text-sm text-ink-muted">
            Nothing in the inbox yet. As soon as anything moves on a
            contract, order, or application that touches you, it lands
            here.{" "}
            <Link href="/dashboard" className="text-brand-magentaText hover:underline">
              Back to dashboard →
            </Link>
          </p>
        </Card>
      ) : (
        <>
          <section className="mt-8">
            <h2 className="text-xs uppercase tracking-wider text-ink-muted">
              Unread ({unread.length})
            </h2>
            {unread.length === 0 ? (
              <p className="mt-3 text-sm text-ink-faint">
                All caught up.
              </p>
            ) : (
              <div className="mt-3 space-y-2">
                {unread.map((n) => (
                  <NotificationRow key={n.id} n={n} unread />
                ))}
              </div>
            )}
          </section>

          {earlier.length > 0 && (
            <section className="mt-10">
              <h2 className="text-xs uppercase tracking-wider text-ink-muted">
                Earlier ({earlier.length})
              </h2>
              <div className="mt-3 space-y-2">
                {earlier.map((n) => (
                  <NotificationRow key={n.id} n={n} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function NotificationRow({
  n,
  unread = false,
}: {
  n: Awaited<ReturnType<typeof notificationsForUser>>[number];
  unread?: boolean;
}) {
  const accent = KIND_ACCENT[n.kind];
  return (
    <form action={markNotificationRead}>
      <input type="hidden" name="id" value={n.id} />
      <input type="hidden" name="next" value={n.href} />
      <Button
        type="submit"
        className={`block w-full rounded-2xl border px-5 py-4 text-left transition-colors ${
          unread
            ? "border-brand-magenta/40 bg-[var(--surface-elevated)] hover:border-brand-magenta"
            : "border-[var(--surface-border)] bg-[var(--surface)] hover:border-brand-magenta/40"
        }`}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider">
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: accent }}
              />
              <span style={{ color: accent }}>
                {NOTIFICATION_KIND_LABELS[n.kind]}
              </span>
              {unread && (
                <span className="fm-btn-primary ml-1 rounded-full px-1.5 py-0.5 text-[9px] font-medium">
                  NEW
                </span>
              )}
            </div>
            <div className="mt-1 font-medium text-ink">{n.title}</div>
            <p className="mt-1 text-sm text-ink-muted">{n.body}</p>
          </div>
          <div className="shrink-0 text-right text-[11px] text-ink-faint">
            {formatTime(n.createdAt)}
          </div>
        </div>
      </Button>
    </form>
  );
}
