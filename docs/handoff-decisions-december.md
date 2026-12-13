# Handoff: decisions from the contract flow review

Everything Jamar settled in the December review thread, in one place, so
it stops being asked again. Where an answer was ambiguous or still needs
checking, this says so rather than guessing.

Pairs with `docs/decisions-money-and-reviews.md` (the standing record)
and `docs/handoff-settlement-money.md` (PR #364).

---

## Money and settlement

**Collected revenue is client-facing invoices only.** Builder invoices
to the cooperative are an input to the client invoice, not revenue.
Filter `direction` to `coop_to_client` and `retroactive_receipt`.

**The card processing fee counts as revenue.** The client pays it and it
appears on their invoice when they choose card. Count `paidAmount` as
received, fee included. Stripe keeps the fee; that is a cost, not a
deduction from what was collected.

**Hourly hours originate in the timesheet** and reach settlement
through the invoice generated from it. One number, two views. Reconcile
on hours billed and paid, since margin is earned on hours the client
paid for.

**On hourly, the Builder bills and receives the low end of their ask
until the project ends.** The margin accrues per hour and pays once, at
the end, sized by the blend.

> "instead of making $150/hr up front you would be making $75/hr up
> front until the job is done and you receive the rest at the end as a
> lump sum based on feedback."

**The bonus is part of the contract's settlement,** not a separate
source. Today the order is wrong: if the bonus decision runs first,
settlement refuses with "already settled". That ordering is the subject
of its own PR.

**Fixed-rate engagements pay the project rate.** The hourly base/margin
split does not apply — there is no ask to lift from.

**Money stays as `numeric(12,2)`.** Do the arithmetic in cents in code.
No 58-column migration. Round to the nearest whole cent.

**Approving a Builder's invoice gets its own status.** It should not
reuse `received`, which means money arrived.

**Old contracts credited at one hour get corrected,** with the list
produced first and an audit entry per correction.

### Where held-back money goes

Three outcomes, not five. The two mechanism names in the code are how
two of them are implemented, not extra destinations.

> "I wasn't adding additional ways the money goes. Peer coverage is
> 'whoever did the actual work.' General recovery is either funding
> towards a replacement contractor, or a refund commensurate with the
> level of performance based on all reviews."

| Outcome | Mechanism |
| --- | --- |
| To whoever did the work | Peer coverage, the composite >= 4.5 cascade |
| To fund a replacement | General recovery pool |
| Back to the client | General recovery pool |

A refund is sized on **all** reviews at the standard 0.4 / 0.4 / 0.2
blend, not client-only.

---

## Agreements and signing

**A Builder's joining agreement must be signed before they can be
awarded work,** not merely before they are paid.

> "They have to sign that before they can do anything with us. Going
> forward we won't be fielding offers for anyone whose paperwork isn't
> up to date."

**Everyone on an engagement gets the SOW.** Full, not an excerpt.

> "everyone gets the SOW, it's transparent, we're not signing for people
> without their approval on the terms"

**Signature columns become provider-neutral now,** while the tables are
young. This is an interoperating adapter, not a change of signing
provider: FM stays on Documenso. A shared fingerprint of the agreed
terms lets two systems confirm the same agreement independently, so an
altered copy shows up on both sides. Nobody signs twice.

**A Builder working through their own company uses the business name on
documents.** The partnership agreement has them signing as steward of
the LLC. FM's app does not model this today — invoices, payout methods
and remittances all name the individual. Not being built now; the
business name goes on the paperwork.

**Crews that win RFP work log their time in FM.**

**A Builder's own system may receive their own terms, paperwork status
and payments,** automatically. Never any client identity — the
no-circumvention rule stands. Builders already interface with clients
directly; those are FM's clients.

---

## Still open

**Documenso prefilled read-only fields.** Whether self-hosted Documenso
can hold a read-only text field carrying a terms fingerprint inside the
signed PDF. Answer was "don't know". Someone needs to test it against
the instance before the fingerprint design depends on it.

**NCNDA delivery.** Jamar's account: the other party is selected in the
app when sending, and the app sends them the signing link the same way
it sends a sign-in link. Billy cannot find code that emails the signing
link after countersignature. These may both be true if the link goes out
by a path Billy has not traced. **Unresolved, pending Jamar checking the
last NCNDA sent.**

**Agreements are not showing "On file" in the admin section** — only
internal agreements appear. Jamar flagged this and said he would
validate.

**HubSpot should record agreement activity.** When paperwork is sent, it
should log an activity on the customer or prospect and attach the signed
copy to their profile. Not built.

---

## The webhook secret, which is not resolved

`DOCUMENSO_WEBHOOK_SECRET` is logged on every rejected request as its
first four characters plus its length. Both are in the production deploy
logs now.

Jamar's position: the fix should obfuscate the whole value rather than
the team rotating secrets repeatedly, and he believes this was caught
and rotated once already.

Billy's point is correct and separate: four characters plus a known
length materially reduces the search space, and a secret sitting in logs
is exposed to harvest-now-decrypt-later regardless of how it got there.

**These are not in conflict.** The code fix stops future leakage. It
does not un-leak what is already written. One rotation is still needed
after the fix ships, and it is one rotation, not a cycle.

**Action: confirm whether the earlier rotation actually happened, and
rotate once after PR #365 deploys.** If the earlier rotation is only
remembered and not verifiable, treat it as not done.

---

## Open PRs at handoff

| PR | What |
| --- | --- |
| #362 | Review fixes the #360 merge missed. Part of PR 5. |
| #363 | Unified agreements UX in the account menu. Unrelated to the plan. |
| #364 | Settlement money path: client payments only, hourly margin times hours |
| #365 | Convergence fixes: webhook secret logging, multi-party agreements, terms addressed to one Builder |

Later, not in this work: a single deal owner per contract.
