# Handoff: the settlement money PR

Four decisions, answered. Read
`docs/decisions-money-and-reviews.md` alongside this — it has the
context these answers come from.

Three of the four are bugs with one correct answer. One is a sequencing
call. There is also a fifth thing nobody asked about that changes the
answer to the first, and it is the reason this doc exists rather than a
one-line reply.

---

## 1. What counts as collected revenue

**Decided: client-facing invoices only. Keep summing fully-received
ones for now. Do not switch to partial payments in this PR.**

### Today

`src/app/(app)/admin/contracts/[id]/ledger/page.tsx`, in the
`status === "received"` branch:

```ts
const totalReceived = contractInvoices
  .filter((i) => i.status === "received")
  .reduce((acc, i) => acc + Number(i.subtotal), 0);
```

No filter on `direction`. The `invoices` table carries four:
`talent_to_coop`, `coop_to_client`, `marketplace_receipt`,
`retroactive_receipt`. A Builder invoicing the cooperative lands in
`collectedRevenue` exactly like a client payment, and because the
client invoice cannot be generated until those Builder invoices are
approved, it happens on every contract. The $8,500 / $10,000 /
$18,500 example is right.

### The change

Filter to `coop_to_client` and `retroactive_receipt`. That is the whole
fix for this decision and for decision 2.

### Why not partial payments yet

`src/app/(app)/admin/contracts/[id]/settle/page.tsx`, line 117:

```ts
const existingSplitCheck = await db
  .select({ id: revenueSplits.id })
  .from(revenueSplits)
  .where(eq(revenueSplits.contractId, contractId))
  .limit(1);
if (existingSplitCheck.length > 0) {
  throw new Error("Contract already settled.");
}
```

**Settlement runs once per contract.** Remittances are statements
issued downstream of a split, not a second incremental path.

So if `collectedRevenue` starts moving with each partial payment, the
first payment can be settled at 85% of a fraction and the contract
locks. Everything collected afterwards never settles. Today's number is
wrong but inflated; that version is wrong and strands money that is
owed to people.

Counting partials is right in principle — we are paid when talent is
paid, and settlement is meant to happen throughout an engagement rather
than only at the end. It needs settlement to split the delta instead of
the total, and that is a different change. **Both halves or neither.**

Its own PR, after this one.

---

## 2. Retroactive receipts

**Decided: they count, with no special case.**

Once decision 1 filters by direction, a retroactive receipt is simply
another client-facing payment and the double-count disappears on its
own. No "only when there is no paid client invoice" rule to write or
maintain.

Option (b), never counting them, would break a path that is load
bearing. `hasValidPayoutDocument` accepts a retroactive receipt as one
of the two documents that authorize settlement at all:

> "Settlement refused: no received external invoice or retroactive
> receipt on this contract."

Removing it from revenue while it still authorizes payout gives you a
contract that is allowed to settle and has nothing to settle.

---

## 3. Hour counts on hourly work

**Decided: hours originate in the timesheet and reach reconciliation
through the invoice generated from it. Reconcile on billed-and-paid
hours.**

> "The hour count is contingent on the time sheet that we put for them
> to log with, which is specific to hourly engagements."
>
> "timesheets are used for invoice generation"

So this is one number, not two. The timesheet is where hours are
logged and the invoice is generated from it, which means Billy's
option (a) and the timesheet answer are the same hours seen at
different points. Reconciling on paid invoice hours is correct and
carries a filter that matters: margin is earned on hours the client
actually paid for, not on hours merely logged.

Where this bites is drift. If an invoice line can be hand-edited after
generation, the invoice stops matching the sheet it came from and the
two numbers diverge silently. Generation should carry
`builderUserId`, `units` and `unitLabel` through from the sheet, and
an edited line should be visible as edited.

### Today

`src/lib/engagement-actions.ts` writes the split at composition:

```ts
const builderPayout =
  basis === "hourly" ? Math.round(clientRate * 0.85) : ...
```

On hourly that is **per hour**, and `talentBaseAmount` and
`talentBonusAmount` derive from it. `src/lib/bonus-release-actions.ts`
reads both as whole-contract figures and never multiplies by hours. A
40-hour engagement with a $10/hr margin reconciles $10.

### The change

Multiply by approved timesheet hours for that Builder on that
engagement. Refuse rather than reconcile when hours cannot be
established — a refusal is a row an admin can see and fix, a zero is a
Builder quietly paid nothing.

### How the money actually flows on hourly

> "Builders will bill and receive the low end of their ask, not the top
> of it, until the end of the project."
>
> "instead of making $150/hr up front you would be making $75/hr up
> front until the job is done and you receive the rest at the end as a
> lump sum based on feedback."

So on hourly: the base is billed and paid as work clears, per invoice.
The margin accrues per hour and is paid once, at the end, sized by the
blend. The bonus decision can run before the project ends; the payment
does not.

The Builder's own invoice is an input to the cooperative invoice that
goes to the client, not a revenue document in its own right. That is
the same fact decision 1 is about, from the other side.

### Old contracts credited at one hour

**Decided: correct them.** Each affected contract should show the
held-back amount matching all hours billed, not one hour.

Post the list first. Correcting entries against live money gets looked
at before it happens, not after, and each correction carries its own
audit entry rather than being swept in a batch.

## 4. The bonus paid twice

**Decided: your own PR, straight after this one. Option (a).**

### Today

`settle/page.tsx` splits the full collected amount:

```ts
const contributorPool = collected * CONTRIBUTOR_POOL_PCT;
await writeStandardSettlementSplits({ gross: collected, ... });
```

`collected` is the whole client payment, base and margin together. Then
`bonus-release-actions.ts` line 290 calls `writeStandardSettlementSplits`
a second time over the earned margin. Two splits, one pot.

The bonus code already states the intended behaviour — base flows as
work clears, only the margin waits for ratings — so settlement paying
the margin up front contradicts the design it sits next to.

### Why not in this PR

This PR already changes what revenue means and how hourly amounts are
read. Adding the settlement/release boundary on top makes it hard to
review and hard to back out if the first live contract behaves oddly.
Ship these three, confirm against Advanced Welding, then fix the
double-pay.

### What the fix is, when you get to it

Settlement pays base only. The margin stays unpaid until
`executeBonusDecision` reconciles it. Nothing else about the split
changes, and FM's 15% is taken once, at settlement, on the full amount.
Commission is not affected by a bad outcome.

---

## Where withheld margin goes, since it came up

Not three new destinations. Two mechanisms, one of which is fed by the
recovery pool.

**Peer coverage** pays whoever actually carried the work — the
composite >= 4.5 cascade in `src/lib/reserve-actions.ts`. Already
built, no change.

**General recovery** is the pool balance, with exactly two outlets:
funding a replacement contractor, or a refund sized to performance
across **all** reviews at the standard 0.4 / 0.4 / 0.2 blend. Not
client-only — a client angling for a discount is one of three voices,
which is why the blend exists.

`creditRecoveryPool` is correct and stays. The money is held, not
spent and not returned, until a disposition acts on it. FM never keeps
it.

The arithmetic that turns a blend into a refund amount is genuinely
undecided and is not part of this PR.

---

## Order of work

1. Direction filter on `collectedRevenue` (decisions 1 and 2)
2. Hour counts from approved timesheets, with the refusal guard
   (decision 3)
3. Ship, confirm against Advanced Welding
4. Settlement holds the margin back (decision 4), its own PR
5. Partial payments plus incremental settlement, its own PR, both
   halves together
6. Backfill the one-hour contracts

## What would make me stop

Anything that reduces FM's 15%, or that moves money out of the recovery
pool without a recorded disposition. Both are decisions, not
refactors.
