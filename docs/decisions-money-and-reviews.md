# Decisions: money, reviews and disposition

What has been settled on the settlement, bonus and review path, what is
deliberately open, and what is simply not built yet.

This exists because the answers were only ever written in file headers.
That is a good place for whoever opens the file and a useless place for
everyone else, so the same questions kept arriving as though nothing had
been decided. If you are about to change anything below, read the header
on the file named beside it first.

**A header quoting Jamar is a decision, not a note.** Changing behaviour
it describes is a decision to reverse, and it gets raised before it
gets shipped.

---

## Settled

### The split

| Pool | Share | Constant |
| --- | --- | --- |
| Contributors | 85% | `CONTRIBUTOR_PCT` |
| Admin | 12% | `ADMIN_PCT` |
| Treasury | 1.5% | `TREASURY_PCT` |
| Liquidity pool | 1.5% | `LP_PCT` |

`src/lib/settlement-splits.ts`. The agreement says 85/15; the 15 is the
12 plus the two 1.5s.

> "Our commission is never up for debate. It's never given back to
> clients."

FM's 15% is not reduced by a bad outcome, a rebate, or a replacement. A
concession to a client comes out of the withheld margin, never out of
commission.

### Base versus margin

A Builder's rate splits in two at composition, hourly only:

- **Base** — the floor of what they asked for. Guaranteed on acceptable
  delivery.
- **Margin** — the lift FM negotiated above their ask. Earned on the
  work.

`src/lib/engagement-actions.ts`, `src/lib/quote-pricing.ts`.

> "their floor is still what we pay them, we're just not outright giving
> the margin, because we are often able to negotiate 2x-3x asking"

Neither number is new money and neither is a cut. A fixed-price
engagement is quoted against a scope, so there is no ask to lift from
and no derived margin.

### How the margin is earned

`src/lib/bonus-reconciliation.ts`.

| Rule | Value |
| --- | --- |
| Blend weights | client 0.4, peer 0.4, PM 0.2 |
| Margin fully earned at | 4.0 stars |
| Margin fully unearned at | 2.0 stars |
| Between those | linear |
| No signal at all | pays the full margin |

Ratings are stored as integer half-steps 2..10, so 4.5 stars is 9.

> "we want full ramp at 4"
>
> "we sholdn't be paying a bonus for a 2 star rating. We really
> shouldn't pay one at 3, but in the clients mind they're getting a
> rebate."

A 4 is not a penalty. It is simply not the maximum.

The invariant: `paid + commission + uncommitted === contractValue`.
Anything that breaks it is a bug.

### Where unearned margin goes

It is credited to the recovery pool by `creditRecoveryPool`
(`src/lib/writers/reserve-pool.ts`), called from
`executeBonusDecision`.

> "The uncommitted balance is held, not rebated. A cash concession to
> the client is the last option and needs a separate signed action."

Held, not spent and not returned. The pool is a holding place that a
disposition can later act on, not a reserve FM keeps.

**The pool is not a third destination.** There are two mechanisms and
the recovery pool feeds one of them.

> "I wasn't adding additional ways the money goes. Peer coverage is
> 'whoever did the actual work.' General recovery is either funding
> towards a replacement contractor, or a refund commensurate with the
> level of performance based on all reviews."

- **Peer coverage** pays the people who actually carried the work. That
  is the composite >= 4.5 cascade in `src/lib/reserve-actions.ts`, and
  it already exists.
- **General recovery** is the pool balance, and it has exactly two
  outlets: funding a replacement, or a refund sized to performance.

A refund is sized on **all** reviews, at the same 0.4 / 0.4 / 0.2
blend the margin uses. Not client-only. A client who wants a discount
is one of three voices, which is the whole reason the blend exists.

### Disposition is a direction, not an action

`src/lib/disposition-actions.ts`. Nothing in that file moves money.

> "Disposition is a direction, not an action. The payouts should stop
> where they landed if the project is over."

Three directions, mutually exclusive:

- **stop** — the shortfall is absorbed, nothing further happens
- **rebate** — a concession is logged
- **replace** — talent is swapped and the outgoing person is benched

> "if there's a rebate that gets logged nothing else is distributed."

Choosing rebate is choosing not to replace. The record says so rather
than leaving both open.

### A replacement's terms are open on purpose

> "The rate for the replacement is TBD and in essence treated like a new
> contract."
>
> "we might be paying the replacement wholly, or partially from the
> remaining pool, we're not going to go in assuming anything."

The incoming person's rate is not derived from the outgoing person's,
and whether the withheld balance funds them is decided when their terms
are composed with a real number in front of somebody. An earlier version
assumed a replacement was funded entirely outside the pool; that
assumption was wrong and was removed.

**This is not an open question awaiting an answer. It is a decision that
it stays per-contract.**

### Who is asked what

`src/lib/engagement-roles.ts`, `src/lib/review-slots.ts`,
`src/lib/admin-review-score.ts`.

> "Reviews must reflect roles so people are not evaluated on things they
> did not do."
>
> "No admin subratings, the original scores cover all of this, we can
> use examples in the questions."
>
> "you keep framing the question like people will be questioned about
> their own roles. That is never the case."

Roles decide which axes a reviewer is asked about someone else. Nobody is
asked about their own role. Admin roles and contributor roles are
separate sets: the six management roles describe running an engagement,
and offering them for a designer misattributes the work.

Slot assignment is available only when fewer than four parties are on an
engagement, or when nobody is clearly a peer.

### Review rounds reach everyone at once

`src/lib/review-round-actions.ts`.

> "If I'm not configuring a review to reach the customer and related
> parties there shouldn't be any reviewing happening at all" ... "until
> everyone has the review link/page"

Reviewing stays shut until every recipient is recorded as delivered or
manually marked reached. Dispatch is automatic on opening the round, not
a per-person decision, so that whether a client was asked is never held
by the person the answer reflects on.

Scores are visible to the person rated. Who gave them is not.

> "scores are dynamic and depersonalized. Who's to say if a negative
> review is coming from clients or peers?"

Roles stay editable after a round opens.

### Required written reason

Any rating below the maximum requires writing what would have been
better.

> "For any section a person isn't receive a maximum rating, an
> explanation on what could have been done better. improved should be
> required. If that can't be articulated then the rating needs to be
> higher."

---

## Deliberately open

These are not gaps. They are decisions that something stays
case-by-case.

| Question | Why it stays open |
| --- | --- |
| A replacement's rate | Treated as a new contract |
| Whether withheld margin funds a replacement | Decided with the real number in front of someone |
| Whether a given shortfall is stop, rebate or replace | An admin records it per engagement |

---

## Not decided yet

Genuinely unanswered. Anyone is free to propose, nobody should assume.

1. **The arithmetic that turns a blend into a refund amount.** The
   inputs are settled: all reviews, at the standard blend, against the
   pool balance. The curve is not. Whether it mirrors the margin ramp
   (nothing at 4.0, all of it at 2.0) or uses its own bands is open.
2. **Whether reviews from people who left an engagement count** toward
   the blend.
3. **How long a disposition can stay pending**, and what happens at the
   deadline.
4. **What happens to recovery-pool balances** already sitting against
   closed contracts.
5. **An appeal path.** Section 6b of the agreement requires one and
   there is none.

---

## Known bugs on this path

Found December 2026, not yet fixed. Listed here so they are not
rediscovered as design questions.

| Bug | Where |
| --- | --- |
| `collectedRevenue` sums every received invoice with no `direction` filter, so Builder invoices to FM count as client revenue | `src/app/(app)/admin/contracts/[id]/ledger/page.tsx` |
| On hourly, `talentBaseAmount` and `talentBonusAmount` are per hour but read as whole-contract figures | `src/lib/engagement-actions.ts` writes, `src/lib/bonus-release-actions.ts` reads |
| Settlement splits the full collected amount including the margin, then bonus release splits the earned margin again | `settle/page.tsx` and `bonus-release-actions.ts` |
| Settlement refuses to run twice per contract, so it cannot settle progressively as payments arrive | `settle/page.tsx`, the `existingSplitCheck` guard |

The last one matters for anything that makes `collectedRevenue` a moving
number. Counting partial payments without making settlement incremental
lets a contract settle on a fraction and lock out the rest.

---

## Rounding

`$0.03` of residue can sit uncommitted at full earn. Known, harmless,
unfixed.
