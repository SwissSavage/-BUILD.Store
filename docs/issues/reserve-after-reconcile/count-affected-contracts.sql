BEGIN TRANSACTION READ ONLY;

-- Contracts the settle page has reconciled whose reserve still holds
-- money, and what has been rebated to the client out of that reserve.
SELECT p.id,
       p.title,
       p.bonus_decision,
       p.bonus_decided_at,
       p.bonus_earned_amount,
       p.bonus_uncommitted_amount,
       COALESCE(r.balance, 0)              AS reserve_balance,
       COALESCE(r.rebated, 0)              AS client_rebated,
       COALESCE(r.rebated_after, 0)        AS client_rebated_after_decision,
       COALESCE(s.bonus_split_gross, 0)    AS bonus_release_splits,
       e.balance_usd                       AS recovery_pool_balance
  FROM projects p
  LEFT JOIN LATERAL (
         SELECT SUM(l.amount) AS balance,
                SUM(-l.amount) FILTER (WHERE l.debit_reason = 'client_rebate') AS rebated,
                SUM(-l.amount) FILTER (WHERE l.debit_reason = 'client_rebate'
                                         AND l.created_at >= p.bonus_decided_at::timestamptz) AS rebated_after
           FROM reserve_pool_ledger l
          WHERE l.project_id = p.id) r ON true
  LEFT JOIN LATERAL (
         SELECT SUM(x.amount) AS bonus_split_gross
           FROM revenue_splits x
          WHERE x.contract_id = p.id AND x.source_kind = 'bonus_release') s ON true
  LEFT JOIN engagement_recovery_pools e ON e.project_id = p.id
 WHERE p.bonus_decision = 'reconciled'
   AND (COALESCE(r.balance, 0) > 0 OR COALESCE(r.rebated, 0) > 0)
 ORDER BY client_rebated DESC, reserve_balance DESC;

-- The two counts on their own.
SELECT COUNT(*) FILTER (WHERE bal > 0)    AS reconciled_still_holding_reserve,
       COUNT(*) FILTER (WHERE rebated > 0) AS reconciled_with_client_rebate
  FROM (
    SELECT p.id,
           COALESCE((SELECT SUM(l.amount) FROM reserve_pool_ledger l WHERE l.project_id = p.id), 0) AS bal,
           COALESCE((SELECT SUM(-l.amount) FROM reserve_pool_ledger l
                      WHERE l.project_id = p.id AND l.debit_reason = 'client_rebate'), 0) AS rebated
      FROM projects p
     WHERE p.bonus_decision = 'reconciled'
  ) t;

ROLLBACK;
