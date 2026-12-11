/**
 * No work on a contract before its paperwork (contract flow PR 5).
 *
 * Decision 4: a contract is awarded when the client picks a crew, or
 * the Builder accepts direct terms, and nothing may start until its
 * statement of work is executed: signed by the client and countersigned
 * by the account owner. The one exception is a returning client, which
 * an admin records on the contract with a reason (sowWaivedAt).
 *
 * Every writer that starts or records work calls workBlockedReason:
 * moving a contract to in_progress, logging time, issuing a timesheet,
 * creating or advancing milestones, and creating or issuing invoices.
 * The pages read paperworkFor / paperworkForProjects to say why a
 * control is missing. One test, here, so the gate and the page that
 * explains it cannot disagree.
 *
 * Internal projects are not contracts and are never gated.
 *
 * Plain server module: imports db, so never import it from a client
 * component (scripts/check-client-boundary.mjs enforces that).
 */
import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { db } from "@/db/client";
import { agreements, projects, sows, sowVersions, users } from "@/db/schema";

export type PaperworkState =
  /** Not a contract. Never gated. */
  | { kind: "not_required" }
  /** The current SOW is signed by the client and countersigned. */
  | { kind: "executed"; versionId: string; executedAt: string }
  /** An admin recorded the returning-client exception. */
  | { kind: "waived"; at: string; by: string | null; reason: string }
  /**
   * An amended SOW is out for signature and an earlier version was
   * executed. Attaching a new version supersedes the old one at once,
   * but the executed version governs until its replacement is signed,
   * so work carries on (PR 5 review).
   */
  | { kind: "amending"; executedVersionId: string; pendingVersionId: string }
  /** A SOW is attached and not executed yet. */
  | { kind: "awaiting_signature"; versionId: string; signed: boolean }
  /** No SOW attached at all. */
  | { kind: "missing" };

/** Whether work may start or be recorded under this state. */
export function workAllowed(state: PaperworkState): boolean {
  return (
    state.kind === "not_required" ||
    state.kind === "executed" ||
    state.kind === "amending" ||
    state.kind === "waived"
  );
}

/** The one definition of an executed SOW version. */
export function isExecutedVersion(v: {
  signatureStatus: string | null;
  countersignedAt: string | null;
  supersededAt: string | null;
}): boolean {
  return v.signatureStatus === "signed" && Boolean(v.countersignedAt) && !v.supersededAt;
}

type ProjectFacts = {
  id: string;
  kind: string | null;
  sowWaivedAt: string | null;
  sowWaiverReason: string | null;
  waivedByName: string | null;
};

type CurrentVersion = {
  projectId: string;
  id: string;
  signatureStatus: string | null;
  countersignedAt: string | null;
  supersededAt: string | null;
  signedAt: string | null;
};

function stateOf(
  p: ProjectFacts,
  current: CurrentVersion | undefined,
  lastExecutedId: string | undefined,
): PaperworkState {
  if (p.kind !== "contract") return { kind: "not_required" };
  if (current && isExecutedVersion(current)) {
    return {
      kind: "executed",
      versionId: current.id,
      executedAt: current.countersignedAt ?? current.signedAt ?? "",
    };
  }
  if (current && lastExecutedId) {
    return { kind: "amending", executedVersionId: lastExecutedId, pendingVersionId: current.id };
  }
  if (p.sowWaivedAt) {
    return {
      kind: "waived",
      at: p.sowWaivedAt,
      by: p.waivedByName,
      reason: p.sowWaiverReason ?? "",
    };
  }
  if (current) {
    return {
      kind: "awaiting_signature",
      versionId: current.id,
      signed: current.signatureStatus === "signed",
    };
  }
  return { kind: "missing" };
}

/**
 * Paperwork state for several projects in two queries, for list pages
 * and dashboards. Projects not found are absent from the map.
 */
export async function paperworkForProjects(
  projectIds: readonly string[],
  executor: Pick<typeof db, "select"> = db,
): Promise<Map<string, PaperworkState>> {
  const ids = [...new Set(projectIds)].filter(Boolean);
  const out = new Map<string, PaperworkState>();
  if (ids.length === 0) return out;

  const facts = await executor
    .select({
      id: projects.id,
      kind: projects.kind,
      sowWaivedAt: projects.sowWaivedAt,
      sowWaiverReason: projects.sowWaiverReason,
      waivedByFirst: users.firstName,
      waivedByLast: users.lastName,
    })
    .from(projects)
    .leftJoin(users, eq(users.id, projects.sowWaivedByUserId))
    .where(inArray(projects.id, ids));

  const versions = await executor
    .select({
      projectId: sows.projectId,
      id: sowVersions.id,
      signatureStatus: sowVersions.signatureStatus,
      countersignedAt: sowVersions.countersignedAt,
      supersededAt: sowVersions.supersededAt,
      signedAt: sowVersions.signedAt,
      versionNumber: sowVersions.versionNumber,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .where(and(inArray(sows.projectId, ids), isNull(sowVersions.supersededAt)));

  // Versions that were executed, superseded or not: an amendment out
  // for signature does not stop work an executed version allowed.
  const everExecuted = await executor
    .select({
      projectId: sows.projectId,
      id: sowVersions.id,
      versionNumber: sowVersions.versionNumber,
    })
    .from(sowVersions)
    .innerJoin(sows, eq(sows.id, sowVersions.sowId))
    .where(
      and(
        inArray(sows.projectId, ids),
        eq(sowVersions.signatureStatus, "signed"),
        isNotNull(sowVersions.countersignedAt),
      ),
    );
  const lastExecuted = new Map<string, { id: string; versionNumber: number }>();
  for (const v of everExecuted) {
    const had = lastExecuted.get(v.projectId);
    if (!had || v.versionNumber > had.versionNumber) lastExecuted.set(v.projectId, v);
  }

  // The current version is the newest one not superseded.
  const current = new Map<string, CurrentVersion & { versionNumber: number }>();
  for (const v of versions) {
    const had = current.get(v.projectId);
    if (!had || v.versionNumber > had.versionNumber) current.set(v.projectId, v);
  }

  for (const f of facts) {
    const name = [f.waivedByFirst, f.waivedByLast ? `${f.waivedByLast.charAt(0)}.` : null]
      .filter(Boolean)
      .join(" ");
    out.set(
      f.id,
      stateOf({ ...f, waivedByName: name || null }, current.get(f.id), lastExecuted.get(f.id)?.id),
    );
  }
  return out;
}

/** Paperwork state for one project; null when it does not exist. */
export async function paperworkFor(
  projectId: string,
  executor: Pick<typeof db, "select"> = db,
): Promise<PaperworkState | null> {
  return (await paperworkForProjects([projectId], executor)).get(projectId) ?? null;
}

/** What a refused writer says. Plain words, the same everywhere. */
export function workBlockedMessage(state: PaperworkState): string | null {
  if (workAllowed(state)) return null;
  const why =
    state.kind === "missing"
      ? "No statement of work is attached yet."
      : state.kind === "awaiting_signature" && state.signed
        ? "The client has signed the statement of work, and it is waiting on the account owner's countersignature."
        : "The statement of work is out for signature.";
  return `Work on this contract waits on its statement of work. ${why} It starts once the client and the account owner have both signed it, or once an admin records a returning-client exception on the contract page.`;
}

/**
 * Why work may not start or be recorded on this project, or null when
 * it may. A project that does not exist is not this gate's business:
 * the caller's own not-found check answers that.
 */
export async function workBlockedReason(
  projectId: string | null | undefined,
  executor: Pick<typeof db, "select"> = db,
): Promise<string | null> {
  if (!projectId) return null;
  const state = await paperworkFor(projectId, executor);
  return state ? workBlockedMessage(state) : null;
}

/**
 * The client's other completed contracts: the evidence that makes this
 * one a returning client, so the contract page can suggest the
 * exception. Keyed on clients.id (client_ref_id), never on the old
 * free-text client name, which is not an identity. Contracts without a
 * client record get no suggestion, and an admin can still grant the
 * exception with a reason.
 */
export async function completedContractsForSameClient(
  projectId: string,
): Promise<Array<{ id: string; title: string }>> {
  const [p] = await db
    .select({ clientRefId: projects.clientRefId })
    .from(projects)
    .where(eq(projects.id, projectId))
    .limit(1);
  if (!p?.clientRefId) return [];
  return db
    .select({ id: projects.id, title: projects.title })
    .from(projects)
    .where(
      and(
        eq(projects.clientRefId, p.clientRefId),
        eq(projects.kind, "contract"),
        eq(projects.status, "completed"),
        isNull(projects.deletedAt),
        ne(projects.id, projectId),
      ),
    );
}

/** The agreements row filed for this SOW version, if it has been filed. */
export async function filedAgreementFor(versionId: string): Promise<{ id: string } | null> {
  const [row] = await db
    .select({ id: agreements.id })
    .from(agreements)
    .where(eq(agreements.sowVersionId, versionId))
    .limit(1);
  return row ?? null;
}
