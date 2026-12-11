/**
 * The emailed copy of a notification, and the unsubscribe link that
 * has to ride along with it (#323).
 *
 * Pure composition plus token maths — no database, no SMTP, no
 * "use server". The writer calls into this; the unsubscribe page
 * verifies against it. Keeping it dependency-free is what lets both
 * sides use the same token derivation without one importing the
 * other's world.
 */
import { createHmac, timingSafeEqual } from "crypto";

/**
 * Absolute base URL for links in email. Same env pair the invite and
 * engagement mailers read, same trailing-slash trim.
 *
 * A relative href in an email body is a dead link — there is no page
 * for the client to resolve it against — so every caller here must
 * end up with an absolute URL or no link at all.
 */
export function emailBaseUrl(): string {
  return (process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? "").replace(
    /\/$/,
    "",
  );
}

/**
 * Unsubscribe token: HMAC of the user id under the app secret.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY STATELESS
 *
 * The alternative is a token column on users, which then needs
 * generating on signup, backfilling for everyone who already exists,
 * and rotating when it leaks. An HMAC needs none of that: it is
 * derived on demand, identical every time, and verifiable without a
 * read. Rotating AUTH_SECRET invalidates every outstanding link,
 * which is the correct behaviour for a secret rotation.
 *
 * It is not a bearer credential for anything else. The only thing it
 * authorises is turning this one flag off for this one user, which
 * is why it can safely sit in a URL that will be logged by every
 * mail hop between here and the member.
 */
export function unsubscribeToken(userId: string): string {
  const secret =
    process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET ?? "";
  if (!secret) {
    throw new Error(
      "AUTH_SECRET not configured — cannot derive unsubscribe token.",
    );
  }
  return createHmac("sha256", secret)
    .update(`notification-unsubscribe:${userId}`)
    .digest("hex");
}

/**
 * Constant-time comparison. A plain `===` on a token leaks its prefix
 * through timing, and this one is handed to anybody who receives a
 * forwarded email.
 */
export function verifyUnsubscribeToken(
  userId: string,
  candidate: string,
): boolean {
  if (!userId || !candidate) return false;
  let expected: string;
  try {
    expected = unsubscribeToken(userId);
  } catch {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(candidate, "utf8");
  // timingSafeEqual throws on length mismatch, which would itself be
  // a timing signal. Check length first and return the same way.
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function unsubscribeUrl(userId: string): string | null {
  const base = emailBaseUrl();
  if (!base) return null;
  let token: string;
  try {
    token = unsubscribeToken(userId);
  } catch {
    return null;
  }
  // Top-level path, not /notifications/unsubscribe: the signed-in
  // inbox already owns /notifications, and this page has to render
  // for somebody who is not signed in at all.
  return `${base}/unsubscribe?u=${encodeURIComponent(userId)}&t=${token}`;
}

/** Minimal escaping for values interpolated into the HTML body. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface NotificationEmailInput {
  /** Recipient's first name or handle, for the greeting. */
  recipientName: string | null;
  title: string;
  body: string;
  /** App-relative href from the notification row. */
  href: string;
  userId: string;
}

export interface ComposedEmail {
  subject: string;
  text: string;
  html: string;
}

/**
 * Compose the member-facing email.
 *
 * The subject is the notification title verbatim. These are already
 * written as the thing that happened ("EPK needs revision", "Your
 * profile text needs an edit") and rewording them in a second place
 * is how the two drift apart.
 */
export function composeNotificationEmail(
  input: NotificationEmailInput,
): ComposedEmail {
  const base = emailBaseUrl();
  const link = input.href.startsWith("http")
    ? input.href
    : base
      ? `${base}${input.href.startsWith("/") ? "" : "/"}${input.href}`
      : null;
  const unsub = unsubscribeUrl(input.userId);
  const greeting = input.recipientName ? `Hey ${input.recipientName},` : "Hey,";

  const textParts = [
    greeting,
    "",
    input.body,
    "",
    link ? `Open it here: ${link}` : "Open $BUILD.Store to take a look.",
    "",
    "— Future Modern",
  ];
  if (unsub) {
    textParts.push(
      "",
      `Don't want these by email? Turn them off: ${unsub}`,
    );
  }

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:#0D0D0F;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#E8E8EA;">
    <div style="max-width:520px;margin:0 auto;">
      <p style="margin:0 0 16px;font-size:15px;line-height:1.5;">${escapeHtml(greeting)}</p>
      <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#FFFFFF;">${escapeHtml(input.title)}</h1>
      <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#B8B8BE;">${escapeHtml(input.body)}</p>
      ${
        link
          ? `<p style="margin:0 0 28px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#D828A0;color:#FFFFFF;text-decoration:none;font-size:14px;font-weight:600;">Open it in $BUILD.Store</a></p>`
          : ""
      }
      <p style="margin:0;font-size:13px;color:#8A8A92;">— Future Modern</p>
      ${
        unsub
          ? `<p style="margin:24px 0 0;font-size:12px;color:#6A6A72;">Don't want these by email? <a href="${escapeHtml(unsub)}" style="color:#8A8A92;">Turn them off</a>.</p>`
          : ""
      }
    </div>
  </body>
</html>`;

  return {
    subject: input.title,
    text: textParts.join("\n"),
    html,
  };
}
