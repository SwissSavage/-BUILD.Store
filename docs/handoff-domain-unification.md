# Handoff: unifying the presence before launch

For Bayu. Follows his *Pre-launch development handoff audit* of 2026-12-07
(written against `1c4fd60`). This one is written against `8467255` and says
what the shape is, what has closed since, and what is still open.

## The decision, so the audit reads correctly

The SEO gaps in the 2026-12-07 audit are real, but most of them are
downstream of one thing: Future Modern's presence was never unified,
and that was on purpose. Nothing was going to be fixed by tuning
metadata while the properties were still separate.

The shape, settled:

- **`afuturemodern.com` is Future Modern.** The parent company. It keeps
  the apex and it is the front door.
- **`build.afuturemodern.com` stays exactly where it is.** $BUILD.Store is
  one product. It is not Future Modern, so it does not get the home page.
- **The home page routes out to the products,** $BUILD.Store among them,
  alongside the rest of FM's IP. Traffic flows apex to product, never the
  other way.

So this is not a migration. Nothing moves hosts, no URLs change, there is
no redirect map and no cutover window. What is missing is the routing
between the two, and the discipline that stops the product from competing
with the parent for Future Modern's own name.

## What that means in practice

**1. The apex needs to route to the app, and the app needs to route back.**

This is the single largest open item and it is the one Bayu already named
("Review links between the two sites"). It has not moved.

As of `8467255` there is **no link from the app to `afuturemodern.com`
anywhere**. `src/components/Footer.tsx` links to GitHub, Facebook and
LinkedIn. It does not link to the parent. `Nav.tsx` has no outbound link
either. A visitor who lands on a job page or a public profile has no path
back to Future Modern, and a crawler has no signal that the two are one
organization.

Needed:

- A persistent link to `afuturemodern.com` in the app's public nav and
  footer, worded as the parent and not as a sibling site.
- On the apex, an entry for $BUILD.Store that points at
  `build.afuturemodern.com`, with the other IP given the same treatment so
  the home page reads as a company with products rather than a product
  with a landing page.

  **Frame it as a season.** $BUILD.Store is what Future Modern is
  releasing first, not the only thing Future Modern is. One product on a
  company home page reads as thin; "Season 1: $BUILD.Store" reads as
  sequencing. It gives the rest of the IP somewhere to sit without
  pretending any of it has shipped, and it makes the apex worth
  revisiting, which is the thing a static company page never is.

  **A season is a release arc, not a calendar.** No fixed cadence, and
  nothing on the page implying one. A season runs as long as it takes to
  ship the thing that defines it, which is the only honest version when
  the work is real: the games this borrows from do not run four a year
  either, and the reason the format carries weight is that each one is
  infrequent and substantial. Putting FM's on a clock would invert that
  into a deadline for something that should close when a product is done.

  Do not bind it to canonization. Canonization is the annual standing
  mint and it keeps its own cycle. Seasons are the company's release arc
  and keep theirs. They are different measures and will not line up,
  which is fine as long as nobody implies they do.

  **What fills a season is what the cooperative shipped in it.** Season 1
  is $BUILD.Store because that is the thing being released. Subsequent
  seasons are hallmarked by what comes out of $BUILD.Store, The VEIL and
  what follows it, so the home page becomes a record of work delivered
  rather than a roadmap of intentions.

  Three constraints, all of them rules FM already holds itself to:

  - A season names a commitment. Do not open one without intending to
    close it, and put no dates on what is not built.
  - Nothing unreleased gets listed in a way that reads as available.
    Named and coming is honest. Named and ambiguous is sales theater,
    which is on the Refusals list.
  - **The VEIL is a joint venture, not solely FM's.** Hallmarking a
    season with it is a co-marketing decision that involves TGS Tech, so
    it needs their agreement before it appears on the apex, not after.

  Seasons are the company's release arc. The monthly rail is a separate
  thing on a separate axis. See item 5.
- `sameAs` and `parentOrganization` in the Organization JSON-LD on both
  sides, so the relationship is machine-readable and not only visual.

**2. The split: the app keeps the product, the apex takes the company.**

Two things are true and they have been getting confused with each other.

**The app's home page is not going anywhere.** It is the Season 1 home
page, the destination the apex routes into. Nothing about $BUILD.Store as
a working product moves or comes down.

**But a lot of what is on the app is Future Modern's, not the product's,**
and some of it is said twice across the two sites. That is the redundancy,
and it is also why the app currently competes with the parent for Future
Modern's own name. The track record in particular belongs on the company
site: what we have already done is the parent's credential, not a feature
of the product people are signing into.

The test, applied page by page and section by section: **is this about
$BUILD.Store as a thing people use now, or about Future Modern as a
company and what it has already delivered?** Present-tense product stays.
Company identity and past work go to the apex.

Starting read, for Bayu to check rather than take as final. The home page
renders Hero, Process, Pillars, the builder rail, Partners and the FAQ:

- **Stays.** Hero, Process, the builder rail. All present-tense product.
- **Moves or thins.** Partners and the FAQ are company-level. Pillars is
  the parent's framing of what Future Modern does, not what the app does.
- **Moves.** The track record pages: `/case-studies`, `/portfolio`,
  `/articles`, `/team`. These are what we have done, and they are the
  apex's job. `/articles` is the easy one, it already points its canonical
  at Paragraph rather than competing.
- **Company identity.** `/about`, `/partners`, `/governance`. These
  describe Future Modern. They belong on the company site, with the app
  linking out rather than restating.
- **Stays.** `/glossary`, `/community`, `/jobs`, `/contracts`, `/u`,
  `/store`. Product surfaces, present tense.

Where a page genuinely serves both, the app keeps a short version that
links to the full one on the apex. Linking out is the default, restating
is the exception, and nothing is said in full in two places.

**3. The `/about` membership card goes to a sign-in form, and should not
exist at all.**

Found while writing this. `/about` ends with a card reading "Explore
membership / Learn about the different membership tiers" and a button to
`/membership` (`src/app/(public)/about/page.tsx:1015`).

`/membership` is in the `(public)` route group but line 67 is
`if (!user) redirect("/signin")`. So a signed-out visitor, which is every
visitor that marketing page is written for, clicks "See membership tiers"
and lands on a sign-in form.

The obvious fix is the wrong one. Building a public tiers page would read
as a price sheet whatever the copy says: tiers presented side by side is
the visual grammar of something you buy. That contradicts the Refusals on
the same page, four hundred lines up: "No pay for access. Membership is
earned by contribution, not cash" and "No paid tiers. Every member owns
their own rate" (`about/page.tsx:461`). As presented today the card already
undercuts them.

So:

- **Remove the card from `/about`.** The page already explains the path in
  prose at line 152: contribution first, membership later, show up on a
  project, ship, get peer-reviewed, get invited, all of it through the
  whitelist. That is the honest version and it is already written. The
  card adds nothing except the implication that there is a menu.
- **Leave `/membership` as it is.** It is the signed-in tier-application
  surface and it works correctly for the people it is for. Nothing about
  it needs to change except that nothing public should point at it.
- **Add `/membership` to the `robots.ts` disallow list.** It is not in
  `sitemap.ts` and not in the block list today, so a crawler that finds it
  gets redirected to `/signin`, which reads as a soft 404 on a page we are
  advertising. Once the card is gone the advertising stops, but the page
  should be explicitly out of the index either way, like the rest of the
  auth-gated tree.

If a public answer is wanted later, the shape is a paragraph on how people
join, not a grid of tiers.

One smaller thing in that file: its docstring says "four tiers" and
`TIER_ORDER` lists three (`viewer`, `partner`, `member`, matching
`TIER_LABELS` in `src/lib/types.ts`).

**4. The public `/whitelist` page comes down. The whitelist itself stays.**

Two different things share the name, and only one is going.

`/admin/whitelist` is the access mechanism: the queue where invitations are
decided one at a time. That stays, and `/about`'s line that "all of it runs
through the whitelist" stays true.

`src/app/(public)/whitelist/` is the funnel, and it is built for volume:
637 lines carrying a donation intake, a pre-launch list, and a
consultation booking, plus `confirm/` and `thanks/` steps. That is the
route we are not taking, so the page goes.

Most of the copy is already on `/about` in another form. Migrate what says
something new, cut what repeats, and where both pages say the same thing,
keep whichever says it better. The comparison, done:

**Migrate to `/about`. Nothing there says this.**

- *Why the rule exists, not just that it does.* "We get asked, often, if
  there's a way to write a check and jump the line. There isn't. The
  exclusivity is part of the value. For builders and for the clients who
  hire them." `/about` asserts "No pay for access" as a Refusal and never
  defends it. This is the defence, and it is the client-facing half of the
  argument. It belongs next to the Refusals.
- *What an application is actually judged on.* "Show us what you've
  actually built or shipped. We don't care about the platform on it. We
  care about the work, the discipline, and the clients we'd be putting you
  in front of." `/about` says what the process is not, an
  "application-form gauntlet," and never says what it weighs. This is the
  only place in the app that answers it.
- *The platform exit, "we left those for a reason."* The one line of
  positioning against the volume marketplaces. Worth keeping on its own,
  and it is the seed of the comparison pages still open from the
  2026-12-07 audit.

**Cut. Already said on `/about`, usually better.**

- "Not for sale. Access is earned, never bought" and "there is no tier you
  can pay to skip into" are the Refusals "No pay for access" and "No paid
  tiers" (`about/page.tsx:461`).
- "Contributors ship the work. Clients pay for it. The value circles back
  to the people who created it" is the thesis of the whole page.
- "85% of revenue going to the people doing the work" appears on `/about`
  three times already (lines 307, 394, 474).
- Path 1 (invitation) and Path 3 (contribution) are the "How does someone
  become a Member?" answer at line 152, which covers contribution first,
  peer review, invitation and the whitelist in one paragraph.
- The links out to `/governance` and `/policies/covenant` are both in the
  "Where can I read more?" answer.

**Judgement calls, flagged rather than decided.**

- "If you're wondering whether you got invited, you didn't." Sharper than
  anything `/about` says about invitation, and it draws the line without
  sounding defensive. Worth restating even though the surrounding Path 1
  copy is redundant.
- "Raya for the work, or Reddit without the algorithm-bait." Reads as
  trying hard, and it measures FM against two consumer apps on a page
  meant to establish it on its own terms. Recommend dropping.
- The donation fine print, "a donation does not grant access, perks,
  standing, governance, or any future preferential treatment," is the
  honest version and should travel with the donation feature if it ever
  returns, not onto `/about`, where it would describe something that no
  longer exists.

Three things to decide before anybody deletes a file, because each one
disappears with the page rather than because somebody chose it:

- **The donation intake.** `/whitelist` is the only public path that writes
  `whitelist_purchases` and routes 50/50 to Treasury and Liquidity Pool
  through `previewDonationSplit()`. It never got real Stripe, so nothing is
  live, but removing the page removes the only public way to give FM money
  outside a contract. Fine if that is intended. It should be intended.
- **The consultation request.** The "custom build consultation" writes
  `consultation_requests` and creates a HubSpot lead. That is real intake,
  not volume, and it is the one part of the page doing work we want. It
  needs a home before the page goes, most likely `/contact`, which is
  currently a stub pointing at the booking link.
- **Nine references.** `Nav.tsx`, `PublicNav.tsx`, `MobileMenu.tsx`,
  `account-menu-links.ts`, `sitemap.ts`, plus in-app CTAs on `/projects`,
  `/projects/[id]`, the contribute thanks page, the spotlight period page and
  `/community`. All of them need unwiring, and the sitemap entry at
  `sitemap.ts:87` has to go or the file advertises a 404.

The tables and `whitelist-splits.ts` can stay where they are. Dropping
columns is a separate decision and nothing is forcing it now.

**5. "Cohort" is not our word, and it is still in the public nav.**

The rename was started and never finished, so the app says both.
`Footer.tsx:22` already has `{ href: "/cohort", label: "Spotlights" }`.
`PublicNav.tsx:54` and `MobileMenu.tsx:26` still render "Cohort", and the
route is `/cohort`, which puts the word in the URL, the sitemap and every
link anyone shares.

**Builder replaces cohort, one for one.** A substitution, not a phrase to
repeat. The public label is Spotlights, which is what the Footer already
says.

Take it out everywhere, all 159 references across 43 files, not just the
ones a visitor reads. A word left in the schema and the component names
comes back, because the next person to touch the file copies what is
there. That is how it reached the nav twice after the Footer was fixed.

- **Public.** `PublicNav.tsx:54` and `MobileMenu.tsx:26` match the
  Footer's "Spotlights". Page copy on the index and period pages follows.
  The route becomes `/spotlights`, with a 301 off `/cohort`: those pages
  are built to rank for a builder's name and discipline and some are
  likely indexed already. Both `sitemap.ts` entries move with it.
- **Code.** `CohortDeck.tsx` to `BuilderDeck.tsx`, `cohort-actions.ts` to
  `builder-actions.ts`, `mock-data/cohort-spotlights.ts` to
  `builder-spotlights.ts`, the `CohortSpotlight` type to
  `BuilderSpotlight`, and the comment blocks in `types.ts` that still
  describe the `/cohort` routes.
- **Data.** `cohort_spotlights` becomes `builder_spotlights`. The
  `cohort.spotlight_created` and `cohort.spotlight_removed` audit actions
  become `builder.spotlight_created` and `builder.spotlight_removed`, and
  they carry the word in their labels on the audit log where admins read
  it. The table rename needs a migration and the audit actions need
  existing rows mapped, so this is a PR of its own rather than a find and
  replace.

Do it with the open item to cut "cooperative" from app and marketing
copy. Same sweep, same nav components, and the same reason: a word we do
not use should not be in the product.

## Closing out the 2026-12-07 audit

**Already fixed, no action needed:**

- *The jobs crawling conflict.* `src/app/robots.ts` no longer disallows
  `/jobs`. The block list is the auth-gated group, the tokenized surfaces
  and `/api/`. Public jobs, contracts, profiles and case studies are all
  crawlable.
- *Sitemap on live data.* Confirmed in `src/app/sitemap.ts`, which reads
  jobs, projects, users and spotlights from the database and filters
  profiles through `profileShouldIndex`, the same matrix the profile page
  uses for its own `robots` directive.

**Still open, and now sharper:**

- *Cross-links.* See item 1 above. Nothing has landed.
- *Public-page search settings.* The real work here is the company-versus-
  product split in item 2, not a metadata sweep.
- *Search Console.* Still not submitted as far as anyone here knows. Both
  properties need verifying and both sitemaps submitting. Worth doing
  **after** the cross-links land, so the first crawl sees the relationship.
- *Sandbox draft labels.* Still live on `/policies`, `/policies/privacy`
  and `/policies/covenant`. These are deliberate until counsel reviews
  them, so they are a legal question before they are an SEO one. They
  should not be removed to make a page look finished.
- *Comparison and landing pages.* Unchanged. Blocked on audience and claims
  approval, not on engineering.

## What Bayu owns

Everything above the app boundary:

- The apex routing to $BUILD.Store and the rest of the IP.
- DNS and TLS for anything new. Nothing existing needs touching.
- Search Console properties for both hosts, sitemap submission, and
  watching coverage after the links land.
- The design pass that is already open with him: contrast, magenta on grey
  readability, colour relevance.

On the app side: the footer and nav link out, the JSON-LD relationship, the
`/about` card removal with `/membership` blocked in robots, and the
company-versus-product decision on the overlapping public pages. Those are
PRs in this repo.

## Sequence

1. Settle the split in item 2: what is product and stays, what is company
   or track record and moves to the apex. Bayu's page-by-page comparison
   is the right way to do it. Everything downstream assumes the answer.
2. Apex routes to the products, with Season 1 pointing at the app's home
   page. App links back. JSON-LD on both sides. The app's home page
   itself stays put.
3. Drop the membership card from `/about` and block `/membership` in
   `robots.ts`. Decide where the consultation intake lands, then take
   `/whitelist` down and unwire its nine references and the sitemap entry.
   Sweep "cohort" and "cooperative" out of the product in the same pass,
   public strings and the route first, the table and audit actions in
   their own PR.
4. Then Search Console and sitemap submission, so the first real crawl sees
   a unified presence rather than two competing ones.

## One caution

Submitting to Search Console before the cross-links exist means the first
indexed picture of Future Modern is the one we are trying to replace, and
it will take a recrawl cycle to undo. The order above is deliberate.
