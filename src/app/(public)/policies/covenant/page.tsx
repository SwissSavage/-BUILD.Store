/**
 * /policies/covenant — Cooperative Covenant, pending counsel review.
 *
 * The behavior expected of every Member and Partner, and the
 * consequences for departing from it. Public route because the
 * cooperative wants outsiders to see the terms of participation
 * before they decide to enter — this is a screening tool as much as
 * a governance document.
 *
 * SOC 2 CC1.1 evidence path (control environment / integrity + ethical
 * values). Sourced from _memory/legal.md and _memory/future-modern.md.
 */
import Link from "next/link";
import { CardEyebrow } from "@/components/Card";
import { DefinedTermSchema } from "@/components/DefinedTermSchema";
import { TncSummary } from "@/components/TncSummary";
import { getEntriesForPage } from "@/lib/glossary";

const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL ?? "https://buildstore.example";

/** Static-rendered. Cooperative Covenant is a published document. */

export default function CovenantPolicy() {
  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      {/* DefinedTerm JSON-LD for through-and-out + bicameral governance
          which the covenant authoritatively anchors. */}
      <DefinedTermSchema
        entries={getEntriesForPage("/policies/covenant")}
        pageUrl={`${SITE_URL}/policies/covenant`}
      />
      <CardEyebrow>Policy</CardEyebrow>
      <h1 className="mt-2 font-display text-4xl font-semibold">
        Cooperative Covenant
      </h1>
      <p className="mt-2 text-xs text-ink-faint">
        Version 0.1 · Pending counsel review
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
          Working draft. Production version carries counsel review and a
          signed effective-date footer counter-signed by the founding
          Members.
        </p>
      </div>

      {/* Plain-language summary — same source (src/components/TncSummary.tsx)
          the invite acceptance ceremony renders. Ensures the summary
          shown at consent time and the summary browseable here can't
          drift. Full canonical text follows below. */}
      <div className="mt-6">
        <TncSummary variant="policy" />
      </div>

      <section className="mt-8 space-y-6 text-sm text-ink-muted">
        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            What the cooperative is for
          </h2>
          <p className="mt-2">
            $BUILD.Store is a shared professional infrastructure owned
            and operated by its Members. It exists to make it possible
            to do serious, well-compensated creative and technical work
            without surrendering the upside to an employer, a
            marketplace platform, or a private-equity aggregator. The
            Covenant is the shared operating agreement that keeps the
            cooperative worth belonging to.
          </p>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Governance principle: bicameral, one voice per body
          </h2>
          <p className="mt-2">
            Governance runs in two chambers, both one-person-one-vote
            inside their own body. Token holdings never weight votes —
            anti-whale at the governance layer. Partners vote in the
            Partner body on operational rules (matching, RFP flow,
            moderator selection, admin approvals, cohort spotlights).
            Members vote in the Member body on existential rules
            (treasury, covenant amendments, tier structure changes,
            direction pivots, admissions) and ratify structural
            proposals sent up from the Partner body.
          </p>
          <p className="mt-2">
            Relationships inside project teams and client engagements
            are hierarchical when the work requires it. Someone owns
            delivery, someone owns account, someone owns direction.
            That hierarchy is confined to the engagement. Governance
            is not for sale, and leadership on one project confers no
            permanent authority over another.
          </p>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            What every Member commits to
          </h2>
          <ul className="mt-2 space-y-2 pl-6">
            <li>
              <strong className="text-ink">Deliver work you agreed to.</strong>{" "}
              Missing milestones without communication is the number-one
              trigger for the compliance ladder below.
            </li>
            <li>
              <strong className="text-ink">Communicate at least weekly.</strong>{" "}
              Silence is a signal, and the cooperative reads it. Say
              you&apos;re heads-down, say you&apos;re stuck, say you&apos;re
              overextended. Just say something.
            </li>
            <li>
              <strong className="text-ink">Route through the platform.</strong>{" "}
              Client relationships originated through the cooperative
              stay on the cooperative. Direct-hire circumvention is a
              covenant violation.
            </li>
            <li>
              <strong className="text-ink">Give peer review honestly.</strong>{" "}
              The MVP score depends on peer input being useful, not
              polite. Ratings that don&apos;t match the work devalue the
              system for everyone.
            </li>
            <li>
              <strong className="text-ink">Respect the confidentiality
              stance.</strong> Members see each other. Outsiders see what
              Members choose to publish. Client-privileged information
              stays with the engagement.
            </li>
          </ul>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            MVP score. How standing is measured.
          </h2>
          <p className="mt-2">
            Every active Member carries an OVR (0-99) computed from
            seven sub-ratings: quality, outcomes, reliability, hustle,
            collaboration, attendance, referrals + BD. Twelve-month
            rolling window, weighted to recent work. Provisional new
            Members do not carry a public OVR until they cross the
            promotion threshold (roughly three completed engagements +
            two peer reviews received).
          </p>
          <p className="mt-2">
            <strong className="text-ink">Bands:</strong> 90+ Champion&apos;s
            Court eligible. 75-89 Promotion eligible. 65-74 Good
            standing. Below 65 Probation.
          </p>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Compliance ladder. The penalty mechanic.
          </h2>
          <p className="mt-2">
            Covenant violations produce compliance penalties. Each
            penalty is -9 OVR for 90 days, stacking. The math is
            deliberate: three penalties inside 90 days moves a
            middle-band Member into probation; four moves them toward
            removal. Real-time impact prevents the pattern where a
            Member&apos;s slow decline is only recognized after a year
            of accumulated damage.
          </p>
          <p className="mt-2">
            Penalties are admin-recorded with an arbitration record.
            The reason text is preserved in the immutable audit log.
            Rescission by admin is possible and itself audit-logged. A
            Member facing a penalty they believe is mistaken can invoke
            the cooperative arbitration process; the formal Arbitration
            Procedure document lands with the production LLC operating-
            agreement rewrite (see{" "}
            <code>production-swap-checklist.md</code> §9).
          </p>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Recognition rails. How excellence is surfaced.
          </h2>
          <ul className="mt-2 space-y-2 pl-6">
            <li>
              <strong className="text-ink">Future Modernist of the
              Month:</strong> admin editorial pick while the cooperative
              is small, Member vote once voting Membership is large
              enough to make the outcome meaningful. Open to Members and
              Partners; recognition unlocks a public-discovery window for
              Partners.
            </li>
            <li>
              <strong className="text-ink">Constellation of [Year]:</strong>{" "}
              annual cohort of Members who held Champion&apos;s Court
              standing during the year.
            </li>
            <li>
              <strong className="text-ink">Champion&apos;s Court:</strong>{" "}
              standing tier for Members in the top 10% AND at OVR ≥ 90.
              Refreshes with each daily compute.
            </li>
            <li>
              <strong className="text-ink">Annual canonization:</strong> at
              the end of every calendar year, each active Member (and
              any Partner who held a recognition during the year) mints
              an ERC-721 canonization card with ERC-6551 token-bound
              account. Tier locks to year-end rarity band.
            </li>
          </ul>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Cooperative canon starts at zero
          </h2>
          <p className="mt-2">
            The first canonization runs at the end of the cooperative&apos;s
            first full calendar year of operation. No retroactive canon.
            Members do not receive credit for pre-launch work through
            the cooperative record, because retroactive minting would
            invent standing that nobody earned through the system. This
            is the integrity floor.
          </p>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            How the Covenant changes
          </h2>
          <p className="mt-2">
            The Covenant is existential — hard to reverse, sets the
            terms every Member signs — so amendments route through
            the Member body, not the Partner body. Proposed changes
            are posted at least 30 days before the vote so Members
            have time to read, discuss, and weigh in. Voting is
            one-person-one-vote; token holdings do not weight the
            vote. Proposing a change is admin-only today. The Member
            vote itself is not built yet, and this says so rather than
            implying a ballot nobody can cast.
          </p>
        </div>

        <div>
          <h2 className="font-display text-2xl font-semibold text-ink">
            Exit
          </h2>
          <p className="mt-2">
            Members can exit voluntarily at any time. Contribution
            record + canonization cards remain. The cooperative record
            does not retroactively erase what someone contributed. Data
            subject erasure is available at{" "}
            <Link
              href="/profile/data-rights"
              className="text-brand-magentaText hover:underline"
            >
              /profile/data-rights
            </Link>{" "}
            and covers personal data; the financial subset is retained
            per legal-hold policy documented in{" "}
            <Link
              href="/policies/privacy"
              className="text-brand-magentaText hover:underline"
            >
              the Privacy Policy
            </Link>
            .
          </p>
        </div>
      </section>
    </div>
  );
}
