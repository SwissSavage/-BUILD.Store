/**
 * The list of contracts the settle page reconciled that also have
 * reserve payout debits, for SwissSavage to read before anything is
 * done about them.
 *
 * ─────────────────────────────────────────────────────────────
 * WHY (2026-12-17, review of #371)
 *
 * The settle page's executeBonusDecision pays the margin through
 * revenue splits (source_kind 'bonus_release') and records
 * bonus_decision = 'reconciled'. The graduated release on
 * /admin/reserve pays the same margin as reserve_pool_ledger debits:
 * bonus_release to the contributor, peer_coverage to whoever covered
 * the work, recovery_pool for the residual. Before #371 the graduated
 * release refused only 'released' and 'reclaimed', and wrote its debits
 * before its claim, so it could run on a contract the settle page had
 * already reconciled. Before that, it did not record a decision at all,
 * so the settle page could reconcile a contract it had already paid.
 * Either order leaves the same shape.
 *
 * SwissSavage, approving #371: "Run the production query before this
 * deploys ... a contract with bonus_decision = 'reconciled' that also
 * has bonus_release, peer_coverage or recovery_pool debits in
 * reserve_pool_ledger. That is a contract that was paid twice ... Read
 * only, no corrections, same posture as the one-hour credits list.
 * Send me the list."
 *
 * So this writes nothing. It runs inside a READ ONLY transaction, which
 * Postgres enforces, and rolls it back. It lists exactly that shape and
 * nothing else. For each contract: when the settle page decided it,
 * what that reconcile recorded (earned, uncommitted, blend) and the
 * bonus_release revenue splits it wrote, the recovery pool beside them,
 * and every bonus_release, peer_coverage and recovery_pool debit in the
 * reserve with its recipient and date. It is a list for a person to
 * read. It does not say what anyone should get back or pay, and it
 * proposes no correction.
 *
 * $BUILD vouchers the reconcile minted are not listed: they carry
 * source_type 'project_completion' and the project id, the same as the
 * vouchers contract settlement mints, so their columns cannot tell the
 * two apart.
 * ─────────────────────────────────────────────────────────────
 *
 * Read-only. Safe to run against production. Run it from a checkout,
 * not the container: the image ships only migrate.mjs. DATABASE_URL is
 * production's, from Dokploy.
 *
 *   DATABASE_URL=... npm run report:double-paid-bonus
 *   DATABASE_URL=... npm run report:double-paid-bonus -- --json
 */
import { Pool, type PoolClient } from "pg";
import { pathToFileURL } from "node:url";

/** The reserve debits that pay out the margin, as SwissSavage named them. */
export const PAYOUT_DEBIT_REASONS = ["bonus_release", "peer_coverage", "recovery_pool"] as const;
type PayoutDebitReason = (typeof PAYOUT_DEBIT_REASONS)[number];

type Money = number; // cents

interface SplitLine {
  id: string;
  recipientId: string;
  recipient: string;
  pool: string;
  amountCents: Money;
  payoutStatus: string;
  decidedAt: string | null;
}

interface DebitLine {
  id: string;
  reason: PayoutDebitReason;
  /** As recorded in the ledger: a debit is negative. */
  ledgerAmountCents: Money;
  recipientId: string | null;
  recipient: string;
  createdAt: string;
  /** Where the entry sits against the settle page's decision. */
  whenAgainstDecision: "before the decision" | "after the decision" | "decision time not recorded";
}

interface ListedContract {
  contractId: string;
  title: string;
  deletedAt: string | null;
  members: string[];
  bonusDecision: string;
  bonusDecidedAt: string | null;
  recordedEarnedCents: Money | null;
  recordedUncommittedCents: Money | null;
  blendStars: number | null;
  reconcileSplits: SplitLine[];
  /** Sum of the bonus_release revenue splits; null when it cannot be computed. */
  reconcilePaidCents: Money | null;
  reconcileContributorCents: Money | null;
  cannotCompute: string | null;
  reconcileNote: string | null;
  recoveryPool: { balanceCents: Money; drawnCents: Money; status: string } | null;
  debits: DebitLine[];
  debitCents: Record<PayoutDebitReason, Money>;
  debitTotalCents: Money;
  reserveBalanceCents: Money;
}

const cents = (v: string | number | null | undefined): Money => Math.round((Number(v ?? 0) || 0) * 100);
const usd = (c: Money | null): string =>
  c === null ? "n/a" : `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toFixed(2)}`;
const iso = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : new Date(String(v)).toISOString();

const SENTINELS: Record<string, string> = {
  house_treasury: "Treasury",
  house_liquidity_pool: "Liquidity pool",
  client: "the client",
};

async function main(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  const json = process.argv.includes("--json");

  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    // Enforced by Postgres: any write in here fails.
    await client.query("BEGIN TRANSACTION READ ONLY");
    const report = await build(client);
    await client.query("ROLLBACK");
    process.stdout.write(json ? JSON.stringify(report, null, 2) + "\n" : render(report));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

export async function build(db: PoolClient) {
  // The guarantee that this writes nothing lives here, not only in
  // main(): whoever calls build() gets a refusal unless Postgres is
  // already enforcing read-only. A guard has to fail closed.
  const ro = await db.query<{ transaction_read_only: string }>("SHOW transaction_read_only");
  if (ro.rows[0]?.transaction_read_only !== "on") {
    throw new Error("The double-paid bonus report runs only inside a READ ONLY transaction.");
  }

  const reasons = [...PAYOUT_DEBIT_REASONS];

  // Counted from the data, so an empty list can be told from a broken
  // one: how many contracts were looked at on each side of the shape.
  const checked = (
    await db.query<{ reconciled: number; with_debits: number }>(
      `SELECT (SELECT COUNT(*)::int FROM projects WHERE bonus_decision = 'reconciled') AS reconciled,
              (SELECT COUNT(DISTINCT project_id)::int FROM reserve_pool_ledger
                WHERE debit_reason = ANY($1)) AS with_debits`,
      [reasons],
    )
  ).rows[0];

  // ────────────────────────────────────────────────────────────
  // SETTLEMENT'S OWN DEBITS ARE NOT EVIDENCE (2026-12-18)
  //
  // When this was written, executeBonusDecision paid only through
  // revenue splits and never touched reserve_pool_ledger, so any payout
  // debit beside a 'reconciled' decision meant a second payment. That
  // is no longer true. The settle page now spends the reserve it holds:
  // one bonus_release for what the blend earned, one recovery_pool for
  // the rest of the margin, both with no recipient, both written after
  // the decision. Left as it was, this report would list every settled
  // contract and find nothing.
  //
  // So the shape is now a payout debit settlement itself cannot have
  // written. Three signals, any one of which lists the contract:
  //
  //   a recipient    Settlement names nobody: the reserve paid a split,
  //                  not a person. The graduated release always names
  //                  one on bonus_release and peer_coverage.
  //   before the     Settlement writes after it claims the decision. A
  //   decision       debit older than bonus_decided_at was written by
  //                  something else, or while the bonus was pending and
  //                  reconciled afterwards. A contract with debits and
  //                  no bonus_decided_at at all cannot be vouched for
  //                  either way, so it is listed.
  //   overdrawn      Settlement spends exactly what the reserve holds,
  //                  so a contract it settled sits at zero. Payout
  //                  debits totalling more than the credits means more
  //                  left the reserve than the margin ever put in, and
  //                  that is the harm itself rather than a proxy for
  //                  it. It is the only signal that catches a second
  //                  payout which named nobody and was written after
  //                  the decision. Credits and payout debits only: a
  //                  client_rebate is a different decision and does not
  //                  make a contract double paid.
  //
  // No direction filter, as before: a row carrying one of these reasons
  // is read whatever its direction says.
  // ────────────────────────────────────────────────────────────
  const contracts = await db.query(
    `SELECT p.id, p.title, p.deleted_at, p.assigned_member_ids, p.bonus_decision, p.bonus_decided_at,
            p.bonus_earned_amount, p.bonus_uncommitted_amount, p.bonus_blend_half_steps
       FROM projects p
      WHERE p.bonus_decision = 'reconciled'
        AND (
              EXISTS (
                SELECT 1 FROM reserve_pool_ledger l
                 WHERE l.project_id = p.id
                   AND l.debit_reason = ANY($1)
                   AND (
                         l.recipient_id IS NOT NULL
                      OR p.bonus_decided_at IS NULL
                      OR l.created_at < p.bonus_decided_at
                   )
              )
           OR (
                SELECT COALESCE(SUM(CASE WHEN l.debit_reason = ANY($1)
                                         THEN ABS(l.amount) ELSE 0 END), 0)
                     > COALESCE(SUM(CASE WHEN l.direction = 'credit'
                                         THEN l.amount ELSE 0 END), 0)
                  FROM reserve_pool_ledger l
                 WHERE l.project_id = p.id
              )
            )
      ORDER BY p.bonus_decided_at NULLS LAST, p.title, p.id`,
    [reasons],
  );

  const ids = new Set<string>();
  const perContract = [];
  for (const p of contracts.rows) {
    const splits = (
      await db.query(
        `SELECT id, recipient_id, pool, amount, payout_status, decided_at
           FROM revenue_splits
          WHERE source_kind = 'bonus_release' AND (source_id = $1 OR contract_id = $1)
          ORDER BY pool, recipient_id, id`,
        [p.id],
      )
    ).rows;
    const ledger = (
      await db.query(
        `SELECT id, amount, direction, debit_reason, recipient_id, created_at
           FROM reserve_pool_ledger WHERE project_id = $1 ORDER BY created_at, id`,
        [p.id],
      )
    ).rows;
    const recovery =
      (
        await db.query(
          `SELECT balance_usd, drawn_usd, status FROM engagement_recovery_pools WHERE project_id = $1`,
          [p.id],
        )
      ).rows[0] ?? null;
    for (const s of splits) ids.add(s.recipient_id);
    for (const l of ledger) if (l.recipient_id) ids.add(l.recipient_id);
    for (const m of p.assigned_member_ids ?? []) if (m) ids.add(m);
    perContract.push({ p, splits, ledger, recovery });
  }

  const names = new Map<string, string>(
    ids.size === 0
      ? []
      : (await db.query(`SELECT id, first_name, last_name FROM users WHERE id = ANY($1)`, [[...ids]])).rows.map(
          (u) => [
            u.id,
            `${u.first_name ?? ""} ${(u.last_name ?? "").slice(0, 1)}${u.last_name ? "." : ""}`.trim() || u.id,
          ],
        ),
  );
  const who = (id: string | null, reason?: string): string => {
    if (id === null) return reason === "recovery_pool" ? "Engagement Recovery Pool" : "no recipient recorded";
    return SENTINELS[id] ?? names.get(id) ?? `${id} (no such user)`;
  };

  const listed: ListedContract[] = perContract.map(({ p, splits, ledger, recovery }) => {
    const decidedAt = iso(p.bonus_decided_at);
    const reconcileSplits: SplitLine[] = splits.map((s) => ({
      id: s.id,
      recipientId: s.recipient_id,
      recipient: who(s.recipient_id),
      pool: s.pool,
      amountCents: cents(s.amount),
      payoutStatus: s.payout_status,
      decidedAt: iso(s.decided_at),
    }));
    const earned = p.bonus_earned_amount === null ? null : cents(p.bonus_earned_amount);
    const splitSum = reconcileSplits.reduce((s, r) => s + r.amountCents, 0);

    // What the reconcile paid is the splits it wrote. With no splits
    // and no earned amount on record there is nothing to read it from.
    let cannotCompute: string | null = null;
    let reconcileNote: string | null = null;
    if (reconcileSplits.length === 0 && earned === null) {
      cannotCompute =
        "no bonus_release revenue splits exist for this contract and no earned amount is recorded on it, so what the settle page paid is not on record.";
    } else if (reconcileSplits.length === 0 && earned !== null && earned > 0) {
      reconcileNote = `The reconcile recorded ${usd(earned)} earned, but no bonus_release revenue splits exist for this contract. executeBonusDecision catches and logs a failed split write rather than throwing, so the record and the splits can disagree.`;
    } else if (earned !== null && Math.abs(splitSum - earned) > 2) {
      reconcileNote = `The splits total ${usd(splitSum)} and the recorded earned amount is ${usd(earned)}. They do not match.`;
    } else if (earned === null) {
      reconcileNote = "No earned amount is recorded on the contract; the splits are shown as written.";
    }

    const debits: DebitLine[] = ledger
      .filter((l) => (reasons as string[]).includes(l.debit_reason))
      .map((l) => {
        const createdAt = iso(l.created_at) as string;
        return {
          id: l.id,
          reason: l.debit_reason as PayoutDebitReason,
          ledgerAmountCents: cents(l.amount),
          recipientId: l.recipient_id,
          recipient: who(l.recipient_id, l.debit_reason),
          createdAt,
          whenAgainstDecision:
            decidedAt === null
              ? "decision time not recorded"
              : createdAt < decidedAt
                ? "before the decision"
                : "after the decision",
        };
      });
    const debitCents = { bonus_release: 0, peer_coverage: 0, recovery_pool: 0 } as Record<PayoutDebitReason, Money>;
    for (const d of debits) debitCents[d.reason] += Math.abs(d.ledgerAmountCents);

    return {
      contractId: p.id,
      title: p.title,
      deletedAt: iso(p.deleted_at),
      members: (p.assigned_member_ids ?? []).filter(Boolean).map((m: string) => who(m)),
      bonusDecision: p.bonus_decision,
      bonusDecidedAt: decidedAt,
      recordedEarnedCents: earned,
      recordedUncommittedCents: p.bonus_uncommitted_amount === null ? null : cents(p.bonus_uncommitted_amount),
      blendStars: p.bonus_blend_half_steps === null ? null : Number(p.bonus_blend_half_steps) / 2,
      reconcileSplits,
      reconcilePaidCents: cannotCompute ? null : splitSum,
      reconcileContributorCents: cannotCompute
        ? null
        : reconcileSplits.filter((s) => s.pool === "contributor").reduce((s, r) => s + r.amountCents, 0),
      cannotCompute,
      reconcileNote,
      recoveryPool: recovery
        ? { balanceCents: cents(recovery.balance_usd), drawnCents: cents(recovery.drawn_usd), status: recovery.status }
        : null,
      debits,
      debitCents,
      debitTotalCents: debits.reduce((s, d) => s + Math.abs(d.ledgerAmountCents), 0),
      reserveBalanceCents: ledger.reduce((s, l) => s + cents(l.amount), 0),
    };
  });

  const computable = listed.filter((c) => c.reconcilePaidCents !== null);
  const sum = (xs: Money[]) => xs.reduce((s, x) => s + x, 0);
  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    checked: { reconciledContracts: checked.reconciled, contractsWithPayoutDebits: checked.with_debits },
    contracts: listed,
    totals: {
      contracts: listed.length,
      reconcilePaidCents: sum(computable.map((c) => c.reconcilePaidCents as Money)),
      reconcileContributorCents: sum(computable.map((c) => c.reconcileContributorCents as Money)),
      reconcileCannotCompute: listed.length - computable.length,
      debitCents: {
        bonus_release: sum(listed.map((c) => c.debitCents.bonus_release)),
        peer_coverage: sum(listed.map((c) => c.debitCents.peer_coverage)),
        recovery_pool: sum(listed.map((c) => c.debitCents.recovery_pool)),
      },
      debitTotalCents: sum(listed.map((c) => c.debitTotalCents)),
    },
  };
}

const REASON_LABEL: Record<PayoutDebitReason, string> = {
  bonus_release: "bonus_release",
  peer_coverage: "peer_coverage",
  recovery_pool: "recovery_pool",
};

export function render(r: Awaited<ReturnType<typeof build>>): string {
  const out: string[] = [];
  out.push(`# Contracts reconciled on the settle page that also have reserve payout debits`);
  out.push("");
  out.push(`Generated ${r.generatedAt}. Read-only: nothing was written.`);
  out.push("");
  out.push(
    "The shape: bonus_decision = 'reconciled' and at least one bonus_release, peer_coverage or recovery_pool entry in reserve_pool_ledger that settlement itself could not have written. Settlement spends the reserve too, so its own entries are not evidence: it names no recipient, writes after it claims the decision, and spends exactly what the reserve holds. A debit that names someone, predates the decision, or takes the reserve past what was ever credited to it is the second payment. This is a list to read. Nothing below has been corrected.",
  );
  out.push("");
  out.push(
    `Checked: ${r.checked.reconciledContracts} contract(s) with bonus_decision = 'reconciled', ${r.checked.contractsWithPayoutDebits} contract(s) with any of those debits.`,
  );
  out.push("");
  out.push(`## Listed (${r.contracts.length})`);
  out.push("");
  if (r.contracts.length === 0) out.push("None. No contract has both.\n");

  for (const c of r.contracts) {
    out.push(`### ${c.title}`);
    out.push("");
    out.push(`- Contract: \`${c.contractId}\`${c.deletedAt ? ` (in the trash bin since ${c.deletedAt})` : ""}`);
    out.push(`- Assigned: ${c.members.length ? c.members.join(", ") : "nobody assigned"}`);
    out.push(`- Decision: ${c.bonusDecision}, decided ${c.bonusDecidedAt ?? "at a time not recorded"}`);
    out.push(
      `- Reconcile record: earned ${usd(c.recordedEarnedCents)}, uncommitted ${usd(c.recordedUncommittedCents)}, blend ${c.blendStars === null ? "no signal" : `${c.blendStars.toFixed(2)} stars`}`,
    );
    out.push("");
    out.push("Settle page reconcile, bonus_release revenue splits:");
    out.push("");
    out.push("| Recipient | Pool | Amount | Payout status | Decided |");
    out.push("|---|---|---|---|---|");
    for (const s of c.reconcileSplits) {
      out.push(`| ${s.recipient} | ${s.pool} | ${usd(s.amountCents)} | ${s.payoutStatus} | ${s.decidedAt ?? "not recorded"} |`);
    }
    if (c.reconcileSplits.length === 0) out.push("| no bonus_release split | | | | |");
    out.push("");
    if (c.cannotCompute) {
      out.push(`**Cannot compute yet:** ${c.cannotCompute}`);
    } else {
      out.push(
        `Splits total ${usd(c.reconcilePaidCents)}, of which ${usd(c.reconcileContributorCents)} to the contributor pool.`,
      );
    }
    if (c.reconcileNote) out.push(`Note: ${c.reconcileNote}`);
    out.push(
      `Recovery pool: ${c.recoveryPool ? `balance ${usd(c.recoveryPool.balanceCents)}, drawn ${usd(c.recoveryPool.drawnCents)}, ${c.recoveryPool.status}` : "none on record"}. The reconcile's uncommitted figure and any recovery_pool routing below both credit this one balance.`,
    );
    out.push("");
    out.push("Reserve debits:");
    out.push("");
    out.push("| Reason | Ledger amount | Recipient | Created | Against the decision |");
    out.push("|---|---|---|---|---|");
    for (const d of c.debits) {
      out.push(
        `| ${REASON_LABEL[d.reason]} | ${usd(d.ledgerAmountCents)} | ${d.recipient} | ${d.createdAt} | ${d.whenAgainstDecision} |`,
      );
    }
    out.push("");
    out.push(
      `Out of the reserve: bonus_release ${usd(c.debitCents.bonus_release)}, peer_coverage ${usd(c.debitCents.peer_coverage)}, recovery_pool ${usd(c.debitCents.recovery_pool)}, together ${usd(c.debitTotalCents)}. Reserve balance now ${usd(c.reserveBalanceCents)}.`,
    );
    out.push("");
  }

  out.push(`## Totals across the ${r.totals.contracts} listed`);
  out.push("");
  out.push(
    `- Settle page reconcile, bonus_release splits: ${usd(r.totals.reconcilePaidCents)}, of which ${usd(r.totals.reconcileContributorCents)} to the contributor pool${r.totals.reconcileCannotCompute ? `. Leaves out ${r.totals.reconcileCannotCompute} contract(s) marked Cannot compute yet` : ""}`,
  );
  out.push(
    `- Reserve debits: bonus_release ${usd(r.totals.debitCents.bonus_release)}, peer_coverage ${usd(r.totals.debitCents.peer_coverage)}, recovery_pool ${usd(r.totals.debitCents.recovery_pool)}, together ${usd(r.totals.debitTotalCents)}`,
  );
  out.push("");
  out.push(
    "$BUILD vouchers minted by the reconcile are not shown: their columns match the ones contract settlement mints. Contracts with any other bonus_decision are not listed.",
  );
  out.push("");
  return out.join("\n") + "\n";
}

// Run as a script; imported by the integration test.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
