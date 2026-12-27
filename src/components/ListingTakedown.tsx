/**
 * The admin control for pulling a live opportunity off the board.
 *
 * On the contract itself, because that is where an admin is standing
 * when they find out the work is not happening. Jamar: "Everything
 * needs to be intuitive and accessible directly from the contract
 * page."
 *
 * Presentational. The rules live in listing-takedown-actions.ts.
 */
import { Button } from "@/components/Button";
import { Card, CardEyebrow, CardTitle } from "@/components/Card";
import { StatusPill } from "@/components/StatusPill";
import {
  relistContract,
  withdrawContractListing,
} from "@/lib/listing-takedown-actions";
import type { Project, User } from "@/lib/types";

export function ListingTakedown({
  project,
  user,
  pendingBids = 0,
}: {
  project: Project;
  user: User;
  /** Bids still waiting on an answer, so the admin knows who hears. */
  pendingBids?: number;
}) {
  if (user.isAdmin !== true) return null;
  // Only a published listing, or one that was pulled down. An awarded
  // or running contract is work, not an advert.
  const live = project.isRfp === true && project.status === "open" && Boolean(project.rfpApprovedAt);
  const down = project.status === "cancelled" && Boolean(project.rfpApprovedAt);
  if (!live && !down) return null;

  return (
    <Card className={down ? undefined : "border-[#B4740F]/40"}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <CardEyebrow>Listing</CardEyebrow>
          <CardTitle className="mt-1 text-xl">
            {down ? "Taken down" : "Live on the public board"}
          </CardTitle>
        </div>
        <StatusPill tone={down ? "neutral" : "good"}>
          {down ? "not listed" : "listed"}
        </StatusPill>
      </div>

      {down ? (
        <>
          <p className="mt-2 text-sm text-ink-muted">
            This is off /contracts and out of the job feeds. Bids that
            were open were answered when it came down. Putting it back
            publishes it again under the same link, with those bids
            still attached.
          </p>
          {project.rfpAdminNote && (
            <p className="mt-2 rounded-lg bg-[var(--surface-raised)] px-3 py-2 text-sm">
              {project.rfpAdminNote}
            </p>
          )}
          <form action={relistContract} className="mt-4">
            <input type="hidden" name="projectId" value={project.id} />
            <Button type="submit" variant="secondary" size="compact">
              Put it back on the board
            </Button>
          </form>
        </>
      ) : (
        <>
          <p className="mt-2 text-sm text-ink-muted">
            Anyone can see this one, and it is in the Google Jobs feed.
            If the work is not going ahead, take it down rather than
            leaving it open.
            {pendingBids > 0
              ? ` ${pendingBids} ${pendingBids === 1 ? "person has" : "people have"} a bid waiting, and will be told why.`
              : " Nobody has a bid waiting on it."}
          </p>
          <form action={withdrawContractListing} className="mt-4 space-y-2">
            <input type="hidden" name="projectId" value={project.id} />
            <label className="block text-[11px] uppercase tracking-wider text-ink-muted">
              Why it is coming down
            </label>
            <input
              type="text"
              name="reason"
              required
              minLength={3}
              placeholder="The client put it on hold until Q2."
              className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface)] px-3 py-2 text-sm"
            />
            <p className="text-[11px] text-ink-faint">
              The bidders read this. It is kept on the record either way.
            </p>
            <Button type="submit" variant="secondary" size="compact">
              Take it off the board
            </Button>
          </form>
        </>
      )}
    </Card>
  );
}
