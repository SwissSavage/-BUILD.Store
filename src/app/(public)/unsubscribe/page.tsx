/**
 * /unsubscribe — turn notification email off from the email itself.
 *
 * Public by necessity (#323). The member who most needs this link is
 * the one who is not signed in; requiring a session to stop email
 * would be the same miss the feature exists to fix, pointed the other
 * way. Authorisation is the HMAC in the link, derived in
 * src/lib/notification-email.ts.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THE BUTTON, AND NOT A ONE-CLICK GET
 *
 * A link in an email gets fetched by things that are not the member:
 * scanners, link-safety proxies, preview fetchers, the recipient's
 * own mail client warming a cache. If the GET flipped the flag, a
 * corporate mail gateway would unsubscribe people who never read the
 * message, and nobody would ever find out why their email stopped.
 *
 * So the GET only verifies and renders. The flag moves on a POST the
 * member has to press.
 */
import Link from "next/link";
import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { users } from "@/db/schema";
import { verifyUnsubscribeToken } from "@/lib/notification-email";
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";

async function confirmUnsubscribe(formData: FormData) {
  "use server";
  // No session check, and that is the point — see the header. The
  // token IS the authorisation, and it only ever authorises setting
  // this one boolean to false for this one user.
  const userId = String(formData.get("u") ?? "");
  const token = String(formData.get("t") ?? "");
  if (!verifyUnsubscribeToken(userId, token)) {
    throw new Error("This unsubscribe link is not valid.");
  }
  await db
    .update(users)
    .set({ emailNotificationsEnabled: false })
    .where(eq(users.id, userId));
  revalidatePath("/notifications");
  revalidatePath("/unsubscribe");
}

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ u?: string; t?: string }>;
}) {
  const params = await searchParams;
  const userId = params.u ?? "";
  const token = params.t ?? "";
  const valid = verifyUnsubscribeToken(userId, token);

  let alreadyOff = false;
  if (valid) {
    try {
      const [row] = await db
        .select({ enabled: users.emailNotificationsEnabled })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      alreadyOff = row ? !row.enabled : false;
    } catch (err) {
      console.error(`UNSUBSCRIBE_STATE_READ_FAILED user=${userId}`, err);
    }
  }

  return (
    <div className="mx-auto max-w-lg px-6 py-20">
      <Card>
        <CardEyebrow>Email preferences</CardEyebrow>
        {!valid ? (
          <>
            <CardTitle className="mt-2 text-2xl">
              This link isn&apos;t valid
            </CardTitle>
            <p className="mt-3 text-sm text-ink-muted">
              It may have been truncated by a mail client, or it may be
              from before a security key rotation. You can turn these
              emails off from your notifications page instead.
            </p>
            <Link
              href="/notifications"
              className="mt-5 inline-block text-sm underline"
            >
              Go to notifications
            </Link>
          </>
        ) : alreadyOff ? (
          <>
            <CardTitle className="mt-2 text-2xl">
              You&apos;re already unsubscribed
            </CardTitle>
            <p className="mt-3 text-sm text-ink-muted">
              You won&apos;t get these by email. They still show up in
              the app whenever you sign in.
            </p>
            <Link
              href="/notifications"
              className="mt-5 inline-block text-sm underline"
            >
              Go to notifications
            </Link>
          </>
        ) : (
          <>
            <CardTitle className="mt-2 text-2xl">
              Stop these emails?
            </CardTitle>
            <p className="mt-3 text-sm text-ink-muted">
              We only email you when something is waiting on you — a
              change requested on your work, a decision on something
              you submitted, a contract needing your signature. Turning
              this off means those stay in the app only, and you&apos;ll
              see them next time you sign in.
            </p>
            <form action={confirmUnsubscribe} className="mt-5">
              <input type="hidden" name="u" value={userId} />
              <input type="hidden" name="t" value={token} />
              <Button type="submit">Turn off notification emails</Button>
            </form>
            <p className="mt-4 text-xs text-ink-muted">
              You can turn them back on any time from your
              notifications page.
            </p>
          </>
        )}
      </Card>
    </div>
  );
}
