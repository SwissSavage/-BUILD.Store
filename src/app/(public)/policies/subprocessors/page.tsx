/**
 * /policies/subprocessors — Subprocessor Registry.
 *
 * The list of third parties that process cooperative data. ISO 27001
 * A.15.1 (Supplier security) + GDPR Art. 28 (Processors) evidence.
 * Public route so Members and Partners can see who touches their
 * data before they decide to participate.
 *
 * 30-day advance notice pattern: adding a new subprocessor requires
 * a 30-day advance notice period during which Members can raise
 * objections. Removal or replacement follows the same window.
 *
 * ─────────────────────────────────────────────────────────────
 * REWRITTEN AGAINST THE REAL STACK (2026-12-20)
 *
 * This listed Vercel for hosting, a managed Postgres provider still
 * to be chosen, an auth provider still to be chosen and an email
 * provider still to be chosen, and told the reader that "sandbox
 * routes no data to any of these. All state is in-memory locally."
 *
 * None of that had been true for weeks. The app runs on Hetzner
 * through Dokploy, against a Postgres on that same box holding real
 * client and member records, with files in Cloudflare R2 and
 * agreements in a self-hosted Documenso.
 *
 * This is the one page where being wrong is not a copy problem. It is
 * the GDPR Art. 28 record a data subject reads before deciding whether
 * to hand us anything, and it was naming processors we do not use
 * while omitting the ones that hold their data.
 * ─────────────────────────────────────────────────────────────
 */
import { Card, CardEyebrow } from "@/components/Card";

/** Static-rendered. Subprocessor Registry is a published document. */

interface Subprocessor {
  name: string;
  purpose: string;
  dataCategories: string[];
  jurisdiction: string;
  dpaStatus: "signed" | "pending" | "planned";
  addedAt: string;
}

const SUBPROCESSORS: Subprocessor[] = [
  {
    name: "Hetzner Online GmbH",
    purpose:
      "Application hosting and the database host. The app, its Postgres and the self-hosted Documenso instance all run here.",
    dataCategories: [
      "Everything the cooperative stores: identity and contact, engagement and contract records, timesheets and invoices, ratings and reviews, notifications, audit log",
    ],
    jurisdiction: "Germany",
    dpaStatus: "planned",
    addedAt: "2026-12-20 (recorded; in use before this date)",
  },
  {
    name: "Cloudflare, Inc. (R2 object storage)",
    purpose:
      "Files Members and clients upload: portfolio pieces, engagement attachments, signed copies, media served from media.afuturemodern.com.",
    dataCategories: [
      "Uploaded file content and its filenames",
      "Anything a Member chose to put in a portfolio piece or an attachment",
    ],
    jurisdiction: "United States (storage region to confirm)",
    dpaStatus: "planned",
    addedAt: "2026-12-20 (recorded; in use before this date)",
  },
  {
    name: "HubSpot, Inc.",
    purpose: "CRM for client companies, contacts and the deal pipeline.",
    dataCategories: [
      "Client contact details (name, email, company)",
      "Deal records tied to engagements",
    ],
    jurisdiction: "United States (SOC 2 Type II attested)",
    dpaStatus: "planned",
    addedAt: "2026-12-20 (recorded; in use before this date)",
  },
  {
    name: "Transactional email provider (SMTP)",
    purpose:
      "Delivery of sign-in links, notification emails, review invitations and the client feedback link. Sent from mail.afuturemodern.com.",
    dataCategories: [
      "Recipient email address",
      "Message content, which can name an engagement and what is waiting on the person",
    ],
    jurisdiction: "To confirm",
    dpaStatus: "planned",
    addedAt: "2026-12-20 (recorded; in use before this date)",
  },
  {
    name: "Meeting transcript providers (member-configured)",
    purpose:
      "Ingestion of meeting recordings and transcripts for the internal minutes rail. Only when a Member connects their own account.",
    dataCategories: [
      "Meeting content (audio, transcript text, attendee list) for meetings the Member uploads",
    ],
    jurisdiction:
      "Varies by provider, and by whose account it is (Otter, Granola, Fireflies, Zoom Cloud Recording)",
    dpaStatus: "planned",
    addedAt: "2026-07-01",
  },
  {
    name: "Stripe, Inc.",
    purpose:
      "Card payments and payouts. Not in use yet: no card payment or payout has been processed through the platform.",
    dataCategories: [
      "Payment and payout details, once this is in use",
    ],
    jurisdiction: "United States and Ireland (SOC 1 and SOC 2 attested)",
    dpaStatus: "planned",
    addedAt: "Listed ahead of use, not yet processing",
  },
  {
    name: "Phygital print partner (not yet chosen)",
    purpose:
      "Fulfilment of physical canonization cards, when a Member asks for one.",
    dataCategories: [
      "Identity and contact (shipping address, name)",
      "Contribution record (card art, tier, year)",
    ],
    jurisdiction: "Provider not chosen",
    dpaStatus: "planned",
    addedAt: "Listed ahead of use, not yet processing",
  },
];

const DPA_LABEL: Record<Subprocessor["dpaStatus"], string> = {
  signed: "DPA signed",
  pending: "DPA in negotiation",
  planned: "Not yet executed",
};
const DPA_COLOR: Record<Subprocessor["dpaStatus"], string> = {
  signed: "#007048",
  pending: "#5070F0",
  planned: "#A3A3A3",
};

export default function SubprocessorRegistry() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <CardEyebrow>Policy</CardEyebrow>
      <h1 className="mt-2 font-display text-4xl font-semibold">
        Subprocessor Registry
      </h1>
      <p className="mt-2 text-xs text-ink-faint">
        Version 0.2 · Pending counsel review
      </p>

      <div
        className="mt-6 rounded-2xl border px-5 py-4"
        style={{
          borderColor: "rgba(80, 112, 240, 0.35)",
          backgroundColor: "rgba(80, 112, 240, 0.06)",
        }}
      >
        <p
          className="text-[11px] uppercase tracking-wider"
          style={{ color: "var(--fm-blue-text)" }}
        >
          Pending counsel review
        </p>
        <p className="mt-1 text-sm text-ink">
          These are the third parties that process cooperative data
          today, not a plan. Where a DPA has not been executed yet, the
          entry says so rather than implying one is in place.
        </p>
      </div>

      <section className="mt-8 space-y-3 text-sm">
        <div className="text-ink-muted">
          <p>
            The Cooperative shares personal data only with the third
            parties below, and only for the purposes described. Adding a
            new subprocessor requires a 30-day advance notice period
            during which Members may object; removal or replacement
            follows the same window.
          </p>
        </div>

        {SUBPROCESSORS.map((s) => (
          <Card key={s.name}>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h3 className="font-display text-lg font-semibold text-ink">
                {s.name}
              </h3>
              <span
                className="rounded-full px-2.5 py-0.5 text-[10px] uppercase tracking-wider"
                style={{
                  color: DPA_COLOR[s.dpaStatus],
                  borderColor: DPA_COLOR[s.dpaStatus],
                  borderWidth: 1,
                  borderStyle: "solid",
                }}
              >
                {DPA_LABEL[s.dpaStatus]}
              </span>
            </div>
            <p className="mt-2 text-sm text-ink-muted">{s.purpose}</p>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              <div>
                <p className="text-[10px] uppercase tracking-wider text-ink-faint">
                  Data categories
                </p>
                <ul className="mt-1 space-y-0.5 text-xs text-ink-muted">
                  {s.dataCategories.map((cat) => (
                    <li key={cat}>· {cat}</li>
                  ))}
                </ul>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-ink-faint">
                  Jurisdiction
                </p>
                <p className="mt-1 text-xs text-ink-muted">
                  {s.jurisdiction}
                </p>
              </div>
              <div>
                <p className="text-[10px] uppercase tracking-wider text-ink-faint">
                  Added
                </p>
                <p className="mt-1 text-xs text-ink-muted">{s.addedAt}</p>
              </div>
            </div>
          </Card>
        ))}
      </section>

      <div className="mt-10 rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] px-5 py-4">
        <p className="text-[11px] uppercase tracking-wider text-ink-muted">
          Change notification
        </p>
        <p className="mt-2 text-sm text-ink-muted">
          Members are notified of subprocessor additions or replacements
          at least 30 days before the change takes effect. Notification
          fires via the in-app notification rail plus a covenant-level
          email. Members who object can exercise their data rights at{" "}
          <a
            href="/profile/data-rights"
            className="text-brand-magentaText hover:underline"
          >
            /profile/data-rights
          </a>{" "}
          before the effective date.
        </p>
      </div>
    </div>
  );
}
