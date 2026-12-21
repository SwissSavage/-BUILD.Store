/**
 * Where you are, and the step that ends it.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-21)
 *
 * Jamar: "This layout without a clear progression from the review
 * seems confusing. There should be a next step confirming reviews
 * are done, with an option to go back and edit."
 *
 * The page was a stack of forms. Nothing said how many answers it
 * wanted from you, nothing said how many it had, and a submitted
 * review looked exactly like an unsubmitted one. You could leave
 * having answered everything and not know it, or leave one unanswered
 * believing you were finished.
 *
 * So: one line per thing you are being asked, ticked or not, and a
 * plain statement when they are all in. It counts answers rather than
 * trusting the page above it, so it cannot drift out of step with
 * what was actually stored.
 *
 * It does not close the round. Closing is an admin act with its own
 * consequences, and a participant announcing they are done is not the
 * same as the room being done.
 * ─────────────────────────────────────────────────────────────
 */
import Link from "next/link";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { StatusPill } from "@/components/StatusPill";
import { adminReviewReader, getReviewsBy, safely } from "@/lib/readers";
import { getAllUsers } from "@/lib/readers/users";
import { publicName, type Project, type User } from "@/lib/types";

export async function ReviewProgress({
  project,
  user,
}: {
  project: Project;
  user: User;
}) {
  const contributors = (project.assignedMemberIds ?? []).filter(
    (id) => id !== user.id,
  );
  const admins = (project.adminUserIds ?? []).filter((id) => id !== user.id);
  const isAdminOnThis = (project.adminUserIds ?? []).includes(user.id);

  const [{ users: roster }, peer, adminRows] = await Promise.all([
    safely(() => getAllUsers(), { users: [], source: "postgres" as const }),
    safely(() => getReviewsBy(user.id), []),
    safely(() => adminReviewReader.all(), []),
  ]);
  const byId = new Map(roster.map((u) => [u.id, u]));

  const peerDone = new Set(
    peer.filter((r) => r.contextId === project.id).map((r) => r.revieweeId),
  );
  const adminDone = new Set(
    adminRows
      .filter(
        (r) => r.projectId === project.id && r.reviewerUserId === user.id,
      )
      .map((r) => r.subjectUserId),
  );

  type Item = { key: string; label: string; done: boolean; anchor: string };
  const items: Item[] = [
    ...contributors.map((id) => ({
      key: `peer-${id}`,
      label: `Your review of ${publicName(byId.get(id))}`,
      done: peerDone.has(id),
      anchor: `#review-${id}`,
    })),
    ...admins.map((id) => ({
      key: `admin-${id}`,
      label: `How ${publicName(byId.get(id))} ran it`,
      done: adminDone.has(id),
      anchor: `#admin-review-${id}`,
    })),
  ];

  // The admin's own reading of the engagement. Not a review of a
  // person, and it does not wait on the round, but it is one of the
  // answers this page is asking them for, so it is counted here.
  if (isAdminOnThis) {
    items.push({
      key: "engagement",
      label: "Your rating of the engagement itself",
      done: project.pmEngagementRating != null,
      anchor: "#engagement-rating",
    });
  }

  if (items.length === 0) return null;

  const outstanding = items.filter((i) => !i.done);
  const allIn = outstanding.length === 0;

  return (
    <Card className={allIn ? "border-[#007048]/50" : undefined}>
      <CardEyebrow>{allIn ? "Done" : "Where you are"}</CardEyebrow>
      <CardTitle className="mt-2">
        {allIn
          ? "Everything you were asked for is in"
          : `${outstanding.length} of ${items.length} still to answer`}
      </CardTitle>
      <p className="mt-2 text-sm text-ink-muted">
        {allIn
          ? "Nothing else is waiting on you. Your answers stay editable until an admin closes the round, so you can change any of them from here."
          : "Each answer saves on its own. You can leave and come back; nothing is lost."}
      </p>

      <ul className="mt-4 space-y-2">
        {items.map((i) => (
          <li
            key={i.key}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--surface-border)] px-3 py-2"
          >
            <span className="text-sm">{i.label}</span>
            <span className="flex items-center gap-3">
              <StatusPill tone={i.done ? "good" : "waiting"}>
                {i.done ? "Answered" : "Not yet"}
              </StatusPill>
              <Link
                href={i.anchor}
                className="text-[11px] text-brand-magentaText hover:underline"
              >
                {i.done ? "Review it" : "Answer it"} →
              </Link>
            </span>
          </li>
        ))}
      </ul>

      {allIn && (
        <p className="mt-4 text-[11px] text-ink-faint">
          What happens next: an admin closes the round once everyone
          has answered, and the scores blend into the engagement
          rating. Nobody rated ever learns who said what.
        </p>
      )}
    </Card>
  );
}
