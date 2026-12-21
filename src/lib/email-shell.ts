/**
 * The house email. One shell, every transactional message.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-21)
 *
 * Jamar, on the review invitation: "email looks good, but it needs
 * our branding just like the Documenso sign up did."
 *
 * The branding already existed. It was written inline inside
 * composeNotificationEmail and nowhere else, so notifications went
 * out in the dark house style with the magenta action, and the
 * review invitation, the nudge and the client questionnaire went out
 * as bare plain text. Same product, three different first
 * impressions, and the one a client sees was the plainest of them.
 *
 * So the shell comes out here and everything renders through it. A
 * message gets a greeting, a heading, its paragraphs, one action, and
 * an optional footnote. That is the whole vocabulary on purpose: a
 * template with more knobs than that drifts back into a message
 * writing its own layout.
 *
 * ─────────────────────────────────────────────────────────────
 * TEXT IS NOT THE FALLBACK, IT IS HALF THE MESSAGE
 *
 * Every caller renders both, from the same inputs, in one pass. A
 * review request that arrives as broken HTML gets deleted, and a
 * plain-text part that drifts from the HTML is how a client reads one
 * thing and the record says another.
 * ─────────────────────────────────────────────────────────────
 */

/** The house palette, as literals: an email cannot read CSS vars. */
const INK = "#E8E8EA";
const INK_MUTED = "#B8B8BE";
const INK_FAINT = "#8A8A92";
const INK_GHOST = "#6A6A72";
const PAPER = "#0D0D0F";
const MAGENTA = "#D828A0";
const WHITE = "#FFFFFF";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface BrandedEmailInput {
  /** "Hey Rob," or similar. Omitted for a message with no addressee. */
  greeting?: string | null;
  heading: string;
  /** One paragraph per entry. Plain strings; escaped here. */
  paragraphs: string[];
  action?: { label: string; url: string } | null;
  /** Small print under the signature: unsubscribe, "no reply needed". */
  footnote?: { text: string; linkLabel?: string; url?: string } | null;
  /** Overrides the "Future Modern" signature where a product signs. */
  signature?: string;
}

export interface BrandedEmail {
  text: string;
  html: string;
}

/**
 * Renders both parts. The caller owns the subject, because a subject
 * is the message's own words and a shell that rewrote it would be a
 * second place for the copy to live.
 */
export function brandedEmail(input: BrandedEmailInput): BrandedEmail {
  const signature = input.signature ?? "Future Modern";

  const textParts: string[] = [];
  if (input.greeting) textParts.push(input.greeting, "");
  textParts.push(input.heading, "");
  for (const p of input.paragraphs) textParts.push(p, "");
  if (input.action) textParts.push(input.action.url, "");
  textParts.push(`— ${signature}`);
  if (input.footnote) {
    textParts.push(
      "",
      input.footnote.url
        ? `${input.footnote.text} ${input.footnote.url}`
        : input.footnote.text,
    );
  }

  // A line break inside a paragraph is kept. Some of these messages
  // carry a short labelled block (scope, terms, the files attached),
  // and collapsing those into one run of prose loses the structure
  // the writer put there.
  const paragraphs = input.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:${INK_MUTED};">${escapeHtml(p).replace(/\n/g, "<br />")}</p>`,
    )
    .join("\n      ");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:24px;background:${PAPER};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:${INK};">
    <div style="max-width:520px;margin:0 auto;">
      <p style="margin:0 0 24px;font-size:13px;letter-spacing:0.14em;text-transform:uppercase;color:${INK_FAINT};">$BUILD<span style="color:${MAGENTA};">.</span>Store</p>
      ${
        input.greeting
          ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.5;">${escapeHtml(input.greeting)}</p>`
          : ""
      }
      <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:${WHITE};">${escapeHtml(input.heading)}</h1>
      ${paragraphs}
      ${
        input.action
          ? `<p style="margin:12px 0 28px;"><a href="${escapeHtml(input.action.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:${MAGENTA};color:${WHITE};text-decoration:none;font-size:14px;font-weight:600;">${escapeHtml(input.action.label)}</a></p>`
          : ""
      }
      <p style="margin:0;font-size:13px;color:${INK_FAINT};">— ${escapeHtml(signature)}</p>
      ${
        input.footnote
          ? `<p style="margin:24px 0 0;font-size:12px;color:${INK_GHOST};">${escapeHtml(input.footnote.text)}${
              input.footnote.url
                ? ` <a href="${escapeHtml(input.footnote.url)}" style="color:${INK_FAINT};">${escapeHtml(input.footnote.linkLabel ?? "Open")}</a>.`
                : ""
            }</p>`
          : ""
      }
    </div>
  </body>
</html>`;

  return { text: textParts.join("\n"), html };
}
