# Handoff: engagement figures are visible to the people on the engagement

A decision that reverses a documented invariant, and the small set of
changes that follow from it. Scoped to fold into PR #365, which already
touches the files involved.

---

## The decision

**Everyone on an engagement sees the whole engagement.** The client
rate, the contract value, and what each person earns.

> "We don't care if they see what other people are earning. It's been a
> known on shared contracts the whole time and we regularly make that
> information available. We see no value in hiding it now. The price a
> person puts up is a factor in why they got the deal. If they start
> playing with their margins then they risk future deals, but that's
> their decision to make."

The reasoning is that pricing is a signal people should be able to act
on, and that bearing the consequence of your own number is the
incentive. The 85/15 is in the signed agreement, so the split was never
actually private.

This replaces the rule recorded nine times across the codebase as
"Never shown to the Builder."

### What this does not change

**Reviews stay depersonalized.** Scores reach the person rated; who
gave them does not. That was decided separately and for a different
reason: a reviewer who can be identified writes something polite and
the instrument stops measuring anything.

**The client tracker is still the client's view.** `clientInvoicesFor`
excludes `talent_to_coop` in the query. Transparency among the people
doing the work is not the same as showing a client what their Builders
are paid.

**A Builder still cannot set their own rate.** `timesheet.ts` guards
against a Builder entering it; the rate comes off the engagement, never
off the form. That guard was never about secrecy and it stays.

**Visibility is scoped to the engagement.** Someone not on the job sees
nothing.

---

## Rates are fixed once signed

> "Builders can't change their own rate after the deal closes, that is
> an account owner decision. Once it's signed that rate is fixed unless
> the scope changes. In which case we are essentially adding a new
> service anyway, though it would be packaged under the client account."

**This is already enforced for accepted terms.** A change to terms in
force routes through `propose()`: a new version, the prior one marked
`superseded`, status `pending`, and the Builder has to accept it. The
decision path only acts on `pending` rows and rejects a stale version
number.

The versioning handles the terms side of a scope change. Whether a
scope change also becomes its own billable line under that client is a
business-process question and is not part of this work.

---

## What changes in the code

### 1. `clientRate` joins the terms snapshot

`src/lib/engagement-terms.ts` lists what counts as a term on the
grounds that "only what the Builder is shown counts." The client rate
was excluded because it was not shown. It is now, so it belongs in the
snapshot.

This matters beyond bookkeeping. The branch already decides whether to
write a new version by asking whether anything shown to the Builder
changed:

```ts
const writesVersion = accepted
  ? vsInForce.length > 0 && vsShown.length > 0
  : vsShown.length > 0;
```

Adding `clientRate` to the shown set makes a rate change route to
`propose()` on its own. The mechanism is right; it only has the wrong
idea about what is visible.

### 2. `repriceWaiting()` comes out

`src/lib/engagement-actions.ts`:

```ts
// The Builder never sees the client rate, so a rate-only change to
// terms already waiting on them updates that row rather than asking
// them again. The audit log keeps the before and after.
const repriceWaiting = async () => { ... }
```

It rewrites `clientRate` in place on a pending row. The whole
justification is the sentence being overturned, and with the rate
visible it would change a number between the Builder reading an offer
and accepting it.

Delete it. With `clientRate` in the shown set, a rate change on a
pending row supersedes that row and proposes a new version, which is
the correct behaviour under the rule above.

### 3. The "never shown" comments get reversed

Nine places say the Builder never sees the client rate. Left as they
are, the next person reads a comment that contradicts the code.

| File | What it says |
| --- | --- |
| `src/db/schema.ts` (x2) | On `engagementRate` and `engagementTerms.clientRate` |
| `src/lib/types.ts` | On the project type's rate field |
| `src/lib/engagement-terms.ts` | The snapshot's exclusion rationale |
| `src/lib/timesheet.ts` | Keep the guard, drop the secrecy reasoning |
| `src/lib/timesheet-actions.ts` | Same |
| `src/components/LogTimeForm.tsx` | Same |
| `src/components/ProjectTimeSection.tsx` | Same |
| `src/components/EditEngagementForm.tsx` | "Never shown to the Builder" under the rate field |

The last one is user-facing copy, not a comment. It currently tells an
admin the figure is private.

### 4. The figures surface

`EngagementTermsPanel` and `/projects/[id]/review` show the client rate
alongside the base and the earnable margin.

The refusal path added in #365 stays as it is. A Builder who is not the
addressee still cannot decide on another Builder's terms. That is about
who may accept, not about who may see.

### 5. What the client sees does not change

The client's tracker (`/contracts/[id]/tracker`) gets its invoices from
one reader, `clientInvoicesFor` in `src/lib/readers/client-timeline.ts`,
which restricts the direction to `coop_to_client` and
`retroactive_receipt` in its WHERE. What the Builder bills the
cooperative (`talent_to_coop`), and so what FM keeps over it, never
reaches the client. `tests/integration/client-tracker-invoices.test.ts`
proves it against a real database (added in the review of PR 370).

### 6. A rate increase waits on the Builder too

Raising the client rate only helps the margin, and it is still an
amendment the Builder accepts before it takes effect. That is the rule
read honestly, not a bug. The comment on `builderTermChanges` says so,
and the integration test "changing only the client rate on running
terms, even raising it, is an amendment the Builder accepts" uses an
increase on purpose.

---

## Untested

**Fixed-price engagements on the panel and the review screen.** They go
through the same code as hourly with the `/hr` suffix dropped, and are
covered by typecheck only. No screenshot and no test renders a
fixed-price engagement to a Builder or a teammate. (Moved here from the
PR 370 description, at the reviewer's request, so it is not lost.)

---

## Open, and not blocking

Whether a Builder's view of a multi-contributor engagement lists each
contributor's amounts, or only the totals plus their own line. The
decision above says the information is not withheld; it does not say
every surface has to render it. Worth deciding when there is a
multi-contributor engagement to look at.
