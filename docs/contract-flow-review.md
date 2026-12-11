# Contract flow review

Branch `feat/finish-contract-flow`, reviewed against `main` at `1c4fd60` on 2026-12-09.

"Contract flow" here means everything from a client approving a Cooperative Quote, or an admin composing a direct engagement, through signed paperwork to the start of delivery. RFP posting and bidding were read only where they feed the quote.

## How this was checked

Six readers each mapped one slice of the flow and reported 203 findings (30 blocker, 98 major, 75 minor), with heavy overlap between slices: the worst problems were found independently by three to five readers. A second pass to refute each finding was stopped before it finished, to save usage. Instead, the items under **Confirmed** were checked by hand against the code, with the lines that prove them. Items under **Reported** come from the readers and have not been re-checked. Nothing here was checked against production env vars or live rows, which this checkout cannot see.

## Where each stage stands

| # | Stage | State | What is wrong or missing |
|---|---|---|---|
| 1 | Admin compiles and sends the quote | Partial | Sending dispatches nothing (the link is copied by hand), the client token is guessable, views are never recorded, nothing is versioned |
| 2 | Client reviews, picks a lead, types a signature | Working, unguarded | Approve, decline and undo read then write, with no status guard and no transaction |
| 3 | Client draws a signature in Documenso | Broken | The document id is overwritten seconds later and the webhook never routes its completion |
| 4 | Client SOW | Missing | The only path is a Documenso template that receives no engagement data; `sows` and `sow_versions` have no reader or writer |
| 5 | Builder engagement confirmation | Missing | Same template path, lead Builder only |
| 6 | Webhook state machine | Broken | One signer's signature counts as full execution, nothing guards against redelivery, rejections are dropped |
| 7 | Award hand-off (crew, rate, board) | Missing | The lead is not put on the crew, no rate is set, the RFP stays on the public board taking bids, no Builder is told |
| 8 | Direct engagement paperwork | Missing | Builder acceptance sets `in_progress` and HubSpot `closed_won` with no client document at all |
| 9 | Delivery gate | Missing | Timesheets, milestones, invoices and settlement never check paperwork |
| 10 | Filing executed documents | Missing | Nothing is filed in `agreements`, no signed PDF is fetched or stored, completion notices link to `/agreements`, which does not exist |

## Confirmed

### Blockers

1. **The client's drawn quote signature is lost.** `approveCooperativeQuote` stores the Documenso id of the signing document in `client_sow_documenso_id` (`src/lib/quote-actions.ts:773-776`). `dispatchSowDualEnvelope` then writes that column again from a local that starts as `null` (`quote-actions.ts:909`, `:967-975`). Where the SOW template fails, the id is erased on every approval; where it succeeds, it is replaced by an unrelated SOW id.
2. **The webhook ignores that document.** The quote branch accepts only the `client_sow` and `talent_engagement` sides, and only on completion (`src/app/api/hooks/documenso/route.ts:505-510`). A `quote:<id>:signature` completion, rejection or cancellation is acknowledged and dropped.
3. **One signer's signature is recorded as full execution, and again on every redelivery.** `ENVELOPE_SIGNED`, `DOCUMENT_SIGNED` and `RECIPIENT_COMPLETED` all map to `completed` (`route.ts:184-189`). The SOW stamp is an unconditional `set({ [stampField]: now })` keyed on the quote id alone (`route.ts:517-522`). With an FM countersigner on the document, the first signature closes it, and a redelivered event re-stamps the time and fires HubSpot and the notifications again.
4. **No SOW can be produced.** The only path posts a template id with a title, external id, recipients and meta (`src/lib/documenso.ts:328-332`), so no scope, price or rate reaches the document. Neither `DOCUMENSO_TEMPLATE_CLIENT_SOW` nor `DOCUMENSO_TEMPLATE_TALENT_ENGAGEMENT_CONFIRMATION` is in `.env.example`. `sows`, `sow_versions` and `cooperative_quote_versions` are written nowhere; the seed purge is their only reference.
5. **The signed quote never marks the pick.** The PDF total sums every proposed Builder (`quote-actions.ts:706-713`, `src/lib/quote-pricing.ts:226-236`). This review first called that a bug; it is correct, because the client accepts the whole crew (decision 9). The `(lead)` marker compares the public name such as `Jane D.` (`quote-actions.ts:635`) with the full name (`quote-actions.ts:639-641`), so it never renders (`src/lib/quote-signed-pdf.ts:170`).
6. **A direct engagement goes live with no client paperwork.** Builder acceptance sets `status: "in_progress"` and `hubspotStage: "closed_won"` in one update (`src/lib/engagement-actions.ts:626-636`). Nothing generates or sends a client agreement.
7. **Editing a direct engagement silently rewrites the Builder's pay.** `updateEngagement` recomputes `builderPayout = Math.round(clientRate * 0.85)` on every save (`engagement-actions.ts:981`), discarding a payout set at compose. `termsChanged` ignores payout (`:1016-1021`), so the Builder is not asked to re-accept.
8. **Approved and signed quotes can be hard-deleted.** `removeCooperativeQuote` checks only `requireAdmin` before `db.delete` (`quote-actions.ts:480-492`). The delete cascades to the version table, whose migration says versions are never deleted.

### Major

- The client token is six `Math.random` base-36 characters after the project id (`src/lib/rfp-bid-compile-actions.ts:59-62`), although `secureToken` already exists (`src/lib/secure-token.ts:46`).

### Next to this flow: settlement money path (separate PR)

- **Collected revenue counts every received invoice on the contract.** The ledger sums `status === "received"` with no `direction` filter (`src/app/(app)/admin/contracts/[id]/ledger/page.tsx:214-219`), although `invoices.direction` exists (`src/db/schema.ts:1207`). A reader traced internal invoices reaching `received`, which would inflate the settlement base. Only the missing filter was confirmed here.
- **Hourly engagements store base and bonus per hour, and bonus release reads them as totals** (`engagement-actions.ts:372-376`, `src/lib/bonus-release-actions.ts:198-200`). The per-hour storage is visible; the downstream arithmetic was not traced.

## Reported, not re-checked

**Quote compile and client view**

- The client's browser receives every proposed Builder's last name, handle, full pitch, an admin-added flag and the 85/15 split in the page props (`src/app/(public)/quotes/[token]/page.tsx:147`).
- A Builder's pitch or an admin's internal note can reach the client through the relevance fallback, and no quote field is PII-scrubbed (`src/lib/rfp-bid-compile-actions.ts:196`).
- The signed-copy email and approval notices use the lead's full legal name (`src/lib/quote-actions.ts:639`).
- "Open to negotiation" bids reach the client and can be signed with no price, and an admin's typed price is dropped (`src/components/BidOnContractForm.tsx:147`).
- Pulling a sent quote back to draft makes the client's link a 404, while comments and the admin tooltip say it keeps working (`src/app/(public)/quotes/[token]/page.tsx:110`).
- Anyone holding the link can reopen a signed decision; comments describe a verification gate that no longer exists (`src/lib/quote-actions.ts:1134`).
- Status never moves to `viewed` and `viewedAt` is never written (`src/lib/rfp-bid-compile-actions.ts:404`).
- Sending emails nobody (`src/lib/rfp-bid-compile-actions.ts:9`), and the client's "talk first" option is a placeholder mailto (`src/components/QuoteInteractiveSurface.tsx:502`).
- Replace Builder edits a draft in a way the next compile discards, gives the newcomer someone else's price and notifies the wrong person (`src/lib/quote-replace-builder-actions.ts:180`).
- Links never expire and can be revoked only by deleting the quote (`src/db/schema.ts:674`). Bid locks set on send are never released when a quote returns to draft (`src/lib/rfp-bid-compile-actions.ts:458`).
- A second quote pipeline (member quote sheets, `/admin/quotes`, `/proposals/[token]`) dead-ends while telling members their quote was sent (`src/app/(app)/contracts/[id]/quote/page.tsx:53`).
- Compiling rewrites the deal's admin-pool owners with no audit (`src/lib/rfp-bid-compile-actions.ts:427`), and the audit trail cannot reconstruct what was sent (`:466`).
- Reopening a draft turns every stored client price into an "admin-set" override that stops tracking the bid (`src/app/(app)/admin/rfps/[id]/bids/page.tsx:342`). The admin price breakdown and the server disagree on overrides and the floor (`src/components/BuilderPriceBreakdown.tsx:80`).

**Approval and signature**

- Approve, decline and undo read then write with no status guard or transaction (`src/lib/quote-actions.ts:622`), so concurrent approvals each create a signing document.
- Undo resets three columns, stays available after signing, leaves live Documenso documents and old stamps in place, and lets a re-approval overwrite the signature (`src/lib/quote-actions.ts:1156`).
- The signing statement misdescribes the figures and leaves out the acceptance terms in `docs/cooperative-quote-acceptance.md`, including confidentiality and non-solicitation (`src/lib/quote-signature.ts:27`).
- One character outside WinAnsi (an accent, emoji or smart quote) makes pdf-lib throw, which silently drops the PDF, the signing document and both emails (`src/lib/quote-signed-pdf.ts:77`).
- The drawn-signature field sits at a fixed spot on page 1, not in the signature block (`src/lib/documenso.ts:798`).
- Signer identity is self-asserted, and the live signing link goes to whatever address was typed (`src/lib/quote-actions.ts:578`).
- The client gets no signature status and no way back to sign, and failures are silent (`src/components/QuoteInteractiveSurface.tsx:176`).
- Admins cannot see the signature on the quote list, and the audit trail misnames the actor (`src/lib/quote-actions.ts:803`).
- HubSpot moves to `contractsent` before anything is sent, then drifts from the quote's state (`src/lib/crm-stub.ts:389`).

**Documenso and the webhook**

- Signatures on stale envelopes (after an undo, a retry or a re-approval) are stamped onto the quote's current state, because routing uses the external id alone (`src/app/api/hooks/documenso/route.ts:506`).
- `createDocumentFromPdf` and `inviteRecipientToTemplate` can put only one signer on a document, so an FM countersigner is impossible today (`src/lib/documenso.ts:716`).
- Agreement updates touch only the first row for an envelope and never set `signed_at`, so a multi-party NCNDA stays unsigned for all but one party (`route.ts:640`).
- The three LOI send paths fill the same template's slots in contradictory orders (`src/lib/invite-actions.ts:165`).
- Late or out-of-order events overwrite a finished status (`route.ts:591`). Rejections and cancellations of contract documents are dropped, and there is no helper to void an envelope (`route.ts:505`).
- Many unmatched events return 200 and vanish, while some permanent failures return 500 on every retry (`route.ts:428`).
- Webhook auth is a static shared secret, and fragments of it are logged (`src/lib/documenso.ts:544`).
- The NCNDA completion fallback files the agreement against `recipients[0]`, which the sender makes FM (`route.ts:772`). FM never releases NCNDA counterparties after it countersigns (`src/lib/agreement-actions.ts:579`).
- The invite ceremony files the LOI as completed without checking Documenso (`src/lib/writers/agreements.ts:89`).
- Completion notifications link to `/agreements`, which does not exist, and misstate what happened (`route.ts:120`).
- Nothing tests the webhook state machine.

**SOW and Builder confirmation**

- Most of the nine SOW sections have no prefill source, and several contract inputs exist nowhere: client legal name and address, signer title, deliverable dates, the FM countersigner (`src/db/schema.ts:639`).
- `sow_versions` holds one signature state and one `signed_at`, which cannot represent a client signature followed by an FM countersignature.
- Confirmations go to the lead only, and there is nowhere to record one for anyone else on the crew (`src/lib/quote-actions.ts:953`).
- The Talent Partner Agreement section 6b guaranteed and earnable split is never stated to a Builder on the quote path (`docs/loi-talent-partner-v2.md:166`).
- A SOW that never went out is visible only on the quote-list strip and in the audit log (`src/lib/quote-actions.ts:981`). Retry re-sends both documents and wipes good ids (`:1246`).
- The selected lead is never told they were picked, and the other Builders are never told either (`src/lib/quote-actions.ts:823`).
- `docs/client-sow-template.md` discloses the 85/15 split to the client (line 50) and names "Future Modern LLC" where every other document says "Future Modern Builderberg LLC" (line 25).

**Direct engagements**

- Acceptance is not tied to the terms the Builder saw, and the decision is a read followed by an unguarded write (`src/components/EngagementReviewCard.tsx:80`).
- Amendments overwrite the accepted terms in place and reset a running engagement to `open`; a declined amendment cancels the whole engagement (`src/lib/engagement-actions.ts:1027`).
- The hours ceiling is displayed but never enforced (`src/components/EngagementTermsPanel.tsx:114`).
- The client-rate override can pay the Builder below the $50 floor and below their own ask (`src/lib/engagement-actions.ts:275`), and `updateEngagement` applies no rate rules (`:981`).
- Saving the edit form deletes every reference link (`src/components/EditEngagementForm.tsx:204`).
- Any assigned member can accept, not only the Builder the terms were offered to (`src/lib/engagement-actions.ts:519`), and nothing checks for a signed Talent Partner Agreement (`:240`).
- The offer email quotes base plus bonus as the Builder's pay, while the review card splits it (`src/lib/engagement-actions.ts:185`).
- Any signed-in member can see a direct engagement's client name, scope and document links (`src/app/(app)/projects/[id]/page.tsx:132`).
- Trashed engagements can still be accepted and edited (`src/lib/engagement-actions.ts:512`), and offers cannot be withdrawn (`:413`).
- The generic listing editor changes an engagement's Brief and status outside the engagement flow (`src/app/(app)/projects/[id]/page.tsx:194`).

**After signature**

- No writer of `projects.status` reads approval, signatures or agreements (`src/lib/engagement-actions.ts:631`). Timesheets, milestones, invoices and settlement never check paperwork (`src/lib/timesheet-actions.ts:150`).
- An RFP-won contract never becomes an engagement: the client's chosen lead is not added to the crew and no rate is set (`src/lib/quote-actions.ts:612`). Awarded RFPs stay on the public board and keep taking proposals (`src/app/(public)/contracts/page.tsx:56`).
- The `agreements` table has no project column and no SOW or engagement-confirmation type, so executed paperwork cannot be filed against a contract even by hand (`route.ts:505`).
- `/admin/contracts` and `/admin/contracts/[id]` show no paperwork state (`src/app/(app)/admin/contracts/[id]/page.tsx:252`), and `/admin/agreements` keeps completed envelopes in the outstanding list (`src/app/(app)/admin/agreements/page.tsx:147`).
- Nobody is told a signature is outstanding (`src/app/(app)/dashboard/page.tsx:180`).
- The HubSpot stage webhook writes to a fixture, so stage chips never move (`src/app/api/hooks/hubspot/stage/route.ts:124`).
- Marking the client invoice paid on `/admin/invoices` never records collected revenue (`src/lib/invoice-actions.ts:436`).

The 75 minor findings (em-dashes in outbound copy, dead code, stale comments, small inconsistencies) are not listed.

## Decisions (answered 2026-12-11)

1. **FM countersigner:** the account owner, which for now means the FM countersigner address (`FM_COUNTERSIGNER_EMAIL`). Later, full members will sign off on deals they manage. Several admins on a contract does not mean several owners, so a single deal owner is a separate concept from `projects.adminUserIds`.
2. **Builders sign nothing new.** They are already under the Talent Partner Agreement, and their application (the bid, or the accepted terms on a direct engagement) is their record of confirmation. The account owner signs the deal and the SOW for FM.
3. **Two client signatures stay.** The quote signature is the selection, and it gives the client time to think. The SOW follows after the client meets the Builder they picked to settle the finer details. Going straight from selection to SOW can be revisited later.
4. **No work before the paperwork is executed,** except for returning customers.
5. and 6. **Every SOW is custom per project and is not automated.** No SOW template or generator gets built. The quotes are already in place.
7. **The SOW is sent from Documenso, not from the app.** It is uploaded to Documenso for signature, then attached to the contract in the app. Assigning signed paperwork that arrives from Documenso to a contract works too.
8. **Returning customers: both.** The app suggests the exception when the client has a completed engagement on record, and an admin can grant it manually, because there is not yet enough history in the system to rely on the data alone.
9. **The quote total is the whole crew.** The client's signature accepts the price, timeline and work of every Builder on the quote, not only the lead's. One signature on the quote is a complete acceptance; the SOW that follows clarifies timelines and what happens in circumstances the quote did not settle.

## Completion plan (revised for the decisions)

Dropped: the Builder engagement confirmation, the in-app SOW editor and generator, both Documenso SOW templates, and sending the SOW from the app.

**1. Stop the signature record from breaking.** More important now that the quote signature is one of the two client signatures.
- Give the quote's drawn signature its own column (or its version row) instead of `client_sow_documenso_id`, and route `quote:<id>:signature` in the webhook for completed, rejected and cancelled.
- Webhook: only document-level completion counts as execution; per-recipient events record progress. Every stamp becomes a guarded update (`WHERE ... IS NULL` with `.returning()`), the envelope id must match the stored id, and rejected and cancelled are recorded. Test it by transpiling the real route module, per CLAUDE.md.
- Signed quote PDF: the lead is marked by user id and the statement is printed in the document. The total stays the whole crew (decision 9), and a test now holds it there. Done in PR 1.
- Status-guard approve, decline and undo; refuse undo once the quote is signed; refuse Remove on approved quotes.
- Mint client tokens with `secureToken`.

**2. Award hand-off, and stop dispatching at approval.**
- Remove `dispatchSowDualEnvelope`, `retrySowDispatch` and the two template env vars. Approval no longer sends any SOW or confirmation. Done in PR 2.
- Write a `cooperative_quote_versions` row on send and attach the signature to it on approval. Done in PR 2.
- On approval: put every Builder on the quote on the crew, not only the lead (decision 9: the signature accepts the whole crew's proposal). Close the RFP to new bids, select the crew's bids, mark every other open bid "Not this round", and notify both groups. The project moves to a new status, `awarded` ("Awarded, awaiting SOW"), not `in_progress`. Done in PR 2.
- No single rate is written to the project. `projects.engagement_rate` is one rate for a direct engagement; a crew has one per Builder, and `invoice-contract-rates.ts` already reads those from the quote. Writing the lead's rate there would put a wrong number where direct engagements read. Done in PR 2.
- The bid is the Builder's record of confirmation, so freeze it: each Builder's terms are kept on the quote version as sent, and a bid that has gone to the client can no longer be edited, now guarded in the write as well as checked before it. Done in PR 2.
- Reopening an unsigned approval reverses exactly what the award recorded on the version, and nothing it did not do (a Builder already on the project stays; a bid an admin had already turned down stays turned down). Done in PR 2.

**3. Attach the Documenso SOW to the contract.** The app never builds or sends the SOW; it learns about it and holds the record.
- **Unassigned paperwork inbox.** Today the webhook acknowledges and drops any document it cannot match. Instead, record it (Documenso id, title, recipients, status, timestamps) in an inbox on `/admin/agreements`.
- **Attach.** On `/admin/contracts/[id]`, an admin attaches a SOW either by picking it from the inbox or by pasting its Documenso link or id. The app reads the document with `getDocument` to confirm it exists and to take its title, recipients and status. It is stored as a `sow_versions` row with `origin = 'imported'` and that `documenso_id`, which the table already supports. Attaching a newer SOW supersedes the previous one; the old row is kept.
- **Track.** Webhook events for an attached document update its row. Executed means Documenso reports the whole document completed, not one recipient. The account owner's countersignature is checked by seeing the FM countersigner among the completed recipients.
- **Keep the signed copy.** On completion, fetch the signed PDF from Documenso and store it on the row (`pdf_base64` already exists), so the record survives if Documenso changes.

**4. Direct engagements use the same SOW step.**
- Builder acceptance moves the engagement to "awaiting SOW", not `in_progress` and `closed_won`. Done in PR 4: it moves to `awarded`, the same "Awarded, awaiting SOW" an RFP reaches, and the HubSpot deal opens at `contractsent`.
- Acceptance is the Builder's record, so tie it to the exact terms shown (a terms version posted with the decision) and make it a guarded update. Done in PR 4: every set of terms is a row in `engagement_terms`, and the decision lands on the version the Builder read or is refused.
- `updateEngagement`: keep the agreed payout, apply the rate rules, include payout in `termsChanged`, store amendments as new terms rather than overwrites, and do not cancel a running engagement when an amendment is declined. Done in PR 4. Only what the Builder is shown counts as a term (pay, basis, hours cap, scope); a client-rate-only change applies directly under the rate rules and asks them nothing.
- Found while doing this: nothing moved a deal to `closedwon` once the dual-envelope path was removed in PR 2, for RFPs or direct engagements. Done in PR 4: the deal closes when the contract's SOW is executed (completed and countersigned), once.

**5. Gate and file.**
- `in_progress`, timesheets, milestones and invoices are refused until an attached SOW is executed.
- Returning-customer exception: an audited override on the contract with a required reason. The contract page suggests it when the client has a completed engagement on record, and an admin can grant it either way.
- File the executed SOW into `agreements` (add `project_id` and a SOW type), show the paperwork state on `/admin/contracts/[id]` and `/admin/contracts`, prompt on the dashboard when a contract is waiting on its SOW, and fix the `/agreements` links.
- Done in PR 5. One test for "executed" (`src/lib/sow-gate.ts`), used by every writer and every page that explains a refusal:
  - Gated writers: both admin status controls (moving to `in_progress`), logging time, issuing a timesheet, creating or seeding milestones, starting or finishing one, clearing a blocker, a Builder's invoice, the generated client invoice, and the ledger's draft and issue. Internal projects are never gated.
  - The exception lives on the contract (`sow_waived_at`, by, reason), written once. Migration 0065 gave one to every contract already `in_progress` or `completed` without an executed SOW, naming itself as the reason, so running work was not stopped.
  - Executed SOWs are filed into `agreements` against the client's signer as a counterparty, one row per version, from every path that can execute one. Filed SOWs cannot be removed.
  - The `/admin/projects` status picker now follows the same rules as the edit form, so it no longer reopens awarded contracts (#345 through the other door).

**Separate PR: settlement money path.** Filter `collectedRevenue` by direction, settle per-hour against total units for hourly engagements, and record collected revenue when the client invoice is marked paid on `/admin/invoices`.

### Settlement decisions (Jamar, 2026-12-11)

1. **Builder invoices in revenue and retroactive receipts are one bug.** Revenue counts `coop_to_client` and `retroactive_receipt` only. A retroactive receipt is just another client payment and keeps counting; `hasValidPayoutDocument` accepts one as the document that authorizes settlement.
2. **Partials do not count yet.** Settlement is one-shot per contract (settle refuses once any `revenue_splits` row exists), so counting a partial would settle a fraction and lock the contract. Keep summing fully received client invoices. Counting partials and settling the delta instead of the total ship together as one later PR; either half alone is worse than neither.
3. **Hourly margin is per hour.** `talentBaseAmount` and `talentBonusAmount` are per hour on hourly engagements. Totals use the hours on paid client invoice lines (`units`, `unitLabel`, `builderUserId`), and a line that cannot say whose hours it bills or how many refuses rather than reconciling a zero.
4. **The bonus double payment (settlement and release overlapping) is its own PR.**
5. **Revenue is `paidAmount` with no voids.** `clientInvoicesFor` shares only the direction filter; it keeps voids for display and ignores amounts.

Shipped in the settlement money path PR. Open for Jamar:

- The `/admin/invoices` generator and the Builder invoice form write free-text lines, so an hourly contract billed through them refuses bonus release until those writers carry hours.
- On a card-paid invoice `paidAmount` includes the Stripe processing fee, which the old ledger sum (`subtotal`) left out.

**Later, not in this work:** a single deal owner per contract, so full members can sign off on deals they manage.

## Not checked

- Production env: whether any Documenso template ids are set in Dokploy.
- Live data: how many approved quotes have a null `client_sow_documenso_id` or stale signature stamps.
- RFP posting, bidding and the invite LOI flow, beyond where they touch this flow.
