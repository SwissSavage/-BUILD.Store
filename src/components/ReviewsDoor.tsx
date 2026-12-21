/**
 * The way in to reviews, on the deal. Not the reviews themselves.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY ONLY A DOOR (2026-11-25)
 *
 * Jamar: "We don't want reviews literally happening on the deal",
 * and "Reviews need their own section, just like settlement."
 *
 * PeerReviewSection and AdminReviewSection used to render right here,
 * so rating a person sat on the page about the work and went live the
 * moment the contract hit completed. Settlement has never worked that
 * way — it is a section you go to, reachable from several places —
 * and reviews are at least as consequential, because the blend they
 * produce decides what share of the Bonus Margin is earned.
 *
 * So this is a pointer. The forms are at /contracts/[id]/reviews.
 *
 * ─────────────────────────────────────────────────────────────
 * THE PATHWAY IS ALWAYS HERE
 *
 * First version only rendered once a round was open, which meant the
 * deal page showed nothing about reviews most of the time. Jamar: "I
 * asked for a pathway to reviews, not to have them right on the page.
 * You over corrected."
 *
 * Exactly right. Taking the forms off was the ask; taking the way in
 * off with them was not. A door that appears only when somebody else
 * has already opened the room is not a door.
 *
 * So the pathway stands on every completed engagement whatever the
 * round is doing, and what changes is what it says and where it
 * points. An admin gets the management surface as well, because an
 * admin standing on the deal had no route to it at all.
 *
 * ─────────────────────────────────────────────────────────────
 * CURSORY FOR EVERYONE, CONCRETE FOR PARTICIPANTS
 *
 * I had this render nothing at all for anyone off the engagement.
 * Jamar: "I don't mind people seeing project stages in a cursory
 * manner as long as nothing concrete is leaked."
 *
 * So the stage is public and the substance is not. A passer-by learns
 * that this engagement reached its review stage, which is no more
 * than the pipeline already tells them. What they do not get is the
 * action, who still owes one, how many came back, or anything a
 * score could be inferred from.
 *
 * The line is "concrete", not "exists". Hiding the stage entirely was
 * me reading "only people on the deal should be involved with the
 * review process" as a visibility rule when it is a participation
 * rule.
 *
 * ─────────────────────────────────────────────────────────────
 * THE STEPS HAPPEN HERE TOO (2026-12-21)
 *
 * Jamar: "Everything needs to be intuitive and accessible directly
 * from the contract page. I've said this numerous times."
 *
 * The door pointed at the admin dashboard and stopped. So an admin
 * standing on the deal pressed "Set up reviews", arrived somewhere
 * else, and the thing to press there was below the blend and below
 * three nudge buttons for a round that did not exist. Four screens to
 * answer one question, and the first three of them look broken.
 *
 * The lifecycle runs from here now: mark complete, start the draft,
 * open the round, answer. Each state shows the one control that moves
 * it forward, on the contract. The admin dashboard is still there for
 * roles, slots and chasing, which are the parts that genuinely need a
 * surface of their own, and it is a link beside the action rather
 * than instead of it.
 *
 * And the door no longer waits for completed. An engagement that has
 * not finished says so, which is a state, not a reason to render
 * nothing.
 * ─────────────────────────────────────────────────────────────
 */
import Link from "next/link";
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import {
  ensureReviewRoundForm,
  openReviewRoundForm,
} from "@/lib/review-round-actions";
import { reviewGateState } from "@/lib/readers/review-rounds";
import { safely } from "@/lib/readers";
import { formatStars } from "@/lib/ratings";
import type { Project, User } from "@/lib/types";

const PRIMARY =
  "rounded-full px-5 py-2 text-sm font-medium text-white";
const SECONDARY =
  "rounded-full border border-[var(--surface-border)] px-4 py-2 text-sm hover:border-brand-magenta hover:text-brand-magentaText";

export async function ReviewsDoor({
  project,
  user,
}: {
  project: Project;
  user: User;
}) {
  // Everyone the split pays. Same union the review surfaces use,
  // because an engagement's membership is whoever the money reaches.
  const onEngagement = new Set([
    ...(project.assignedMemberIds ?? []),
    ...(project.adminUserIds ?? []),
  ]);
  const participant = onEngagement.has(user.id);
  const isAdmin = user.isAdmin === true;

  const gate = await safely(() => reviewGateState(project.id), {
    open: false,
    round: null,
    waitingOn: [],
    reason: "no_round" as const,
  });
  const status = gate.round?.status ?? null;
  const done = project.status === "completed";

  // The cursory view: the stage, and nothing a score or a person
  // could be read out of.
  if (!participant) {
    if (!status || !done) return null;
    return (
      <Card className="mt-6">
        <CardEyebrow>Reviews</CardEyebrow>
        <CardTitle className="mt-2">
          {status === "closed" ? "Reviewed" : "In review"}
        </CardTitle>
        <p className="mt-2 text-sm text-ink-muted">
          Everyone who worked on this was asked about it together.
          Results stay with the people involved.
        </p>
      </Card>
    );
  }

  // One line of truth about where the round stands, and the single
  // control that moves it on. Written as a ladder because the steps
  // are a ladder: a person should never have to work out which rung
  // they are on.
  const title = !done
    ? "Reviews open when the work is done"
    : status === null
      ? "Reviews have not been set up yet"
      : status === "draft"
        ? "Set up, not sent"
        : status === "closed"
          ? "Reviews are closed"
          : gate.open
            ? "Reviews are open"
            : "Going out now";

  const line = !done
    ? `Reviews are about work that has finished. This contract is ${project.status}.`
    : status === null
      ? "Nobody has been asked yet. Starting a draft lets you set who answers what before anything goes out."
      : status === "draft"
        ? "Roles and slots are set. Opening sends the link to every contributor, every admin on the deal, and the client, in one pass. It cannot be undone."
        : status === "closed"
          ? "This round is finished. Scores are visible to the person rated; who said what is not."
          : gate.open
            ? "Everyone on this engagement was asked at the same time. Scores reach the person rated; who said what does not."
            : `Waiting on ${gate.waitingOn.length} ${gate.waitingOn.length === 1 ? "person" : "people"} to receive the link. Reviewing stays shut until everyone holds it, so nobody is rated by a partial room.`;

  return (
    <Card className="mt-6 border-[#5070F0]/40">
      <CardEyebrow>Reviews</CardEyebrow>
      <CardTitle className="mt-2">{title}</CardTitle>
      <p className="mt-2 text-sm text-ink-muted">{line}</p>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        {/* The rung they are on, as a control, not a signpost. */}
        {!done && isAdmin && (
          <Link href={`/admin/projects/${project.id}/edit`} className={SECONDARY}>
            Mark the engagement complete →
          </Link>
        )}

        {done && status === null && isAdmin && (
          <form action={ensureReviewRoundForm}>
            <input type="hidden" name="projectId" value={project.id} />
            <Button
              type="submit"
              className={PRIMARY}
              style={{ backgroundColor: "#5070F0" }}
            >
              Start the review round
            </Button>
          </form>
        )}

        {status === "draft" && isAdmin && (
          <form action={openReviewRoundForm}>
            <input type="hidden" name="projectId" value={project.id} />
            <Button
              type="submit"
              className={PRIMARY}
              style={{ backgroundColor: "#5070F0" }}
            >
              Open it and ask everyone
            </Button>
          </form>
        )}

        {gate.open && (
          <Link
            href={`/contracts/${project.id}/reviews`}
            className={PRIMARY}
            style={{ backgroundColor: "#5070F0" }}
          >
            Answer the questionnaire →
          </Link>
        )}

        {/*
          The admin's own rating of the engagement is not a peer
          review and does not wait on the round, so the way to it
          stands whatever the round is doing.
        */}
        {isAdmin && done && (
          <Link href={`/contracts/${project.id}/reviews`} className={SECONDARY}>
            {project.pmEngagementRating
              ? `Your rating: ${formatStars(project.pmEngagementRating)}★`
              : "Rate this engagement →"}
          </Link>
        )}

        {/*
          Roles, slots and chasing. A genuine second surface, so it
          stays a link, but it is beside the action now instead of
          standing in for it.
        */}
        {isAdmin && (
          <Link href={`/admin/contracts/${project.id}/reviews`} className={SECONDARY}>
            {status ? "Manage the round" : "Roles and slots"} →
          </Link>
        )}
      </div>
    </Card>
  );
}
