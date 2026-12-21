/**
 * The round's own controls: start it, open it, close it.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (2026-12-14)
 *
 * ensureReviewRound, openReviewRound and markReachedManually were all
 * written and none of them had a caller. A grep for them across every
 * .tsx in the app returned one hit, and it was a comment. So a round
 * could never be started, reviewGateState answered "no_round" on
 * every engagement, and submitPeerReview refused every submission
 * with "Nobody has been asked yet."
 *
 * The whole review mechanism was unreachable from the running app.
 * Everything downstream of it — the blend, the Bonus Margin, OVR —
 * was reading from a table nothing could write to.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY THE STATES ARE SPELLED OUT RATHER THAN A SINGLE BUTTON
 *
 * Draft, open and closed each mean a different thing to the person
 * standing here, and the difference matters: opening signals every
 * person on the engagement at once and cannot be taken back, and
 * closing freezes scores that may already have moved somebody's pay.
 *
 * A control that did "the next thing" would make both of those one
 * press away from each other.
 */
import Link from "next/link";
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { StatusPill } from "@/components/StatusPill";
import {
  closeReviewRoundForm,
  ensureReviewRoundForm,
  openReviewRoundForm,
} from "@/lib/review-round-actions";
import { reviewGateState } from "@/lib/readers/review-rounds";
import { safely } from "@/lib/readers";
import type { Project } from "@/lib/types";

export async function ReviewRoundPanel({ project }: { project: Project }) {
  const gate = await safely(() => reviewGateState(project.id), {
    open: false,
    round: null,
    waitingOn: [],
    reason: "no_round" as const,
  });
  const round = gate.round;

  return (
    <Card className="mt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <CardEyebrow>Round</CardEyebrow>
          <CardTitle className="mt-1 text-xl">
            {round === null
              ? "Not started"
              : round.status === "draft"
                ? "Draft — nobody has been asked yet"
                : round.status === "open"
                  ? gate.open
                    ? "Open"
                    : "Opening — not everyone holds the link"
                  : "Closed"}
          </CardTitle>
        </div>
        <StatusPill
          tone={
            round?.status === "open" && gate.open
              ? "good"
              : round?.status === "closed"
                ? "neutral"
                : "waiting"
          }
        >
          {round?.status ?? "none"}
        </StatusPill>
      </div>

      {/*
        The dead end. "Set up reviews" lands an admin here, and if the
        contract is not marked complete there is nothing on the page
        to press and nothing saying why. It named the rule without
        naming the status, so the reading was that the page was
        broken. It says where it stands and where to change it now.
      */}
      {project.status !== "completed" && round === null && (
        <>
          <p className="mt-3 text-sm text-ink-muted">
            A round starts once the engagement is marked complete, so
            that reviews are about work that has finished. This
            contract is{" "}
            <strong className="text-ink">{project.status}</strong>.
          </p>
          <Link
            href={`/admin/projects/${project.id}/edit`}
            className="mt-4 inline-block rounded-full border border-[var(--surface-border)] px-3 py-1.5 text-[11px] hover:border-brand-magenta hover:text-brand-magentaText"
          >
            Mark it complete
          </Link>
        </>
      )}

      {round === null && project.status === "completed" && (
        <>
          <p className="mt-3 text-sm text-ink-muted">
            Start a draft, set the roles and slots below, then open it.
            Opening signals everyone on the engagement and the client at
            the same moment.
          </p>
          <form action={ensureReviewRoundForm} className="mt-4">
            <input type="hidden" name="projectId" value={project.id} />
            <Button type="submit">Start a draft</Button>
          </form>
        </>
      )}

      {round?.status === "draft" && (
        <>
          <p className="mt-3 text-sm text-ink-muted">
            Roles and slots are editable until you open it, and after.
            Opening sends the link to every contributor, every admin on
            the deal, and the client, in one pass. It cannot be undone.
          </p>
          <form action={openReviewRoundForm} className="mt-4">
            <input type="hidden" name="projectId" value={project.id} />
            <Button type="submit">Open the round</Button>
          </form>
        </>
      )}

      {round?.status === "open" && !gate.open && (
        <p className="mt-3 text-sm text-ink-muted">
          Waiting on {gate.waitingOn.length}{" "}
          {gate.waitingOn.length === 1 ? "person" : "people"} to receive
          the link. Reviewing stays shut until everyone holds it —
          nobody should be rated by a partial room. Mark somebody
          reached by hand below if their address bounces.
        </p>
      )}

      {round?.status === "open" && gate.open && (
        <>
          <p className="mt-3 text-sm text-ink-muted">
            Everyone holds the link and reviewing is open. Scores can
            still be revised by whoever gave them, which is the point of
            leaving it open: a reviewer who changes their mind should
            correct the record rather than live with it.
          </p>
          <form action={closeReviewRoundForm} className="mt-4">
            <input type="hidden" name="projectId" value={project.id} />
            <Button
              type="submit"
              className="rounded-full border border-[#B4740F]/60 px-4 py-2 text-sm text-ink hover:border-brand-magenta"
            >
              Close the round
            </Button>
          </form>
          <p className="mt-2 text-[11px] text-ink-faint">
            Closing is final. Scores stop moving and the blend the Bonus
            Margin reads is fixed from that moment. If a round closes too
            early the answer is a new one, not reopening this.
          </p>
        </>
      )}

      {round?.status === "closed" && (
        <p className="mt-3 text-sm text-ink-muted">
          Scores are final.
          {round.closedAt
            ? ` Closed ${new Date(round.closedAt).toLocaleDateString(undefined, {
                year: "numeric",
                month: "short",
                day: "numeric",
              })}.`
            : ""}
        </p>
      )}
    </Card>
  );
}
