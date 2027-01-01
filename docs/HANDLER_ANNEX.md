# Handler annex

Standing rules and reference blocks moved out of `CLAUDE.md` on 2026-09-06 so the handler stays
under the 20-kilobyte cap `X:\verify.py` enforces (a handler is delivered whole into every
session under its project). Everything here binds exactly as if it were still written in the
handler; the handler keeps a one-line pointer where each block stood. Move a block back only
by moving it, never by copying it, so one owner holds each fact.

## Files at a glance (moved from CLAUDE.md, 2026-09-06)

| Path | Purpose |
|---|---|
| `index.html` | The site itself. Single self-contained file. Lists projects with descriptions. |
| `404.html` | Fallback for unknown paths. |
| `CNAME` | Holds `yesandeverything.com`. The live domain is held in the repository's Pages settings, and a workflow deploy ignores this file. It must still match, because `scripts/push-to-github.ps1` and the deploy workflow compare it and stop on a mismatch. |
| `robots.txt` | Allows crawlers on root, disallows `/dashboard/data/`, `/dashboard-api/`, `/*/api/` (the shared state a Worker serves behind a page, kept off limits without naming the page), `/status/data/`, `/docs/`, `/_skill-review/`. **It does not block a page that carries noindex** (2026-12-23): a crawler that obeys a block never reads the mark, and a line here publishes the address it names. The noindex tag keeps `/dashboard/`, `/status/`, `/work/`, `/sitemap/` and the family pages out of results; a noindex header does it for the two gated documents. The `/*/api/` line covers the answers of the family-votes Worker, with their own noindex header as the second guard. Never add either family path here. `scripts/robots.selftest.mjs` holds all of this. **Two of the noindex pages are deliberately linked from the homepage** (`/status/` plus `/dashboard/`, in the work section as well as the closing paragraph), which is not a contradiction to be fixed: the stance is humans welcome, search engines no. None of it was ever access control. For `/dashboard/` the client-side password gate protects the rendered page at `dashboard/index.html`, but not the JSON it reads: `dashboard/data/*.json` are plain files in the Pages-served tree, so every one of them answers 200 to a direct unauthenticated fetch regardless of whether the gate was ever passed (confirmed live 2026-08-28). The gate is a UX speed bump on the page, not access control on the data. A 2026-07-28 review read the pair, linked yet kept out of search, as a defect, so it is written down here rather than re-found. |
| `dashboard-api/` | Small Cloudflare Worker (`worker.js` + `wrangler.toml`, git-tracked, landed 2026-06-24) backing the usage dashboard. One of the four Workers in an otherwise static repo; deployed separately by wrangler, not by GitHub Pages. **Exposure:** on the private list in `scripts/stage-site.mjs`, so the site has not served it since 2026-10-23, but the GitHub repository is public and the source is readable there. `wrangler.toml` should hold no secrets (those live in the Cloudflare dashboard). `/version` reports the source hash its `deploy.ps1` stamps in; that script then reads the live site back, and `scripts/check-dashboard-live.ps1` fails while the live Worker is behind the source or a feed does not answer 304 to its own entity tag. |
| `.nojekyll` | Real 0-byte file at the repo root, left from the branch-deploy builder, where it told Pages to skip Jekyll. The Actions artifact never runs Jekyll, so it does nothing now and sits on the private list. |
| `workers/gated-docs/` | The server-side gate for the two private design documents, at `/hordes/` and `/brackish-rising/`. Cloudflare Worker on path routes, deployed by wrangler rather than by Pages. **This replaced two static pages here that carried the whole document as base64 with the access phrase in cleartext** (2026-08-25). Those withheld nothing: the payload decoded without the phrase, and this repository is public. The documents now live in the `GATED_DOCS` key-value namespace, written by each project's `publish-gdd.ps1`, and are read only after a signed session cookie validates. Access phrases are Worker secrets, listed in `X:\.secrets\YesAndEverything\gated-docs-access.txt`. The Worker source is safe to be public: it holds no phrase and no payload. Its `deploy.ps1` (2026-12-20) runs the attempt counter's self-test and the gate's own (`src/worker.selftest.mjs`), deploys, then runs `verify.ps1` against the live site and `verify-login.ps1` where the phrases file exists. A plain http address answers a read with a redirect to https and refuses a post, so no phrase sent in the clear is compared. No allow rule covers that script, so Kane runs it. The daily `scripts/check-dashboard-live.ps1` runs `verify.ps1` too (2026-12-23) and fails when it fails or is missing. That proves the gate's behaviour, not that the live Worker matches the source. Each run spends one wrong password per document, against an allowance of eight in fifteen minutes. |
| `workers/coiled-guardian/` | Shipped 2026-08-27. The server-side gate for a private page set at `/coiledguardian`. Same shape as `workers/gated-docs/`, with one difference: that Worker serves one document per prefix, this one serves many pages under a single prefix, so the page is resolved from the rest of the path *after* the session cookie validates rather than before it, so an unknown page under a valid session 404s instead of hinting that something is there. Page bodies live in the same `GATED_DOCS` key-value namespace under `cg:`-prefixed keys (so the two gates never collide), written by the owning project's own publish step. **The page bodies are not in this repository and must not come back to it**, the same standing rule as the two design documents. The Worker source is safe to be public: it holds no phrase and no page. A session ends with the invitation behind it: deleting `SHARE` signs out every link reader, a name taken out of `REVIEWERS` signs out that reader, and rotating `SESSION_SECRET` ends the author's own sessions. It treats a plain http address the way `workers/gated-docs/` does. What the pages are, where they are written and why they are private is that project's business and is recorded there, not here (compliance-data-steward-03, 2026-09-23). |
| `workers/family-votes/` | The family vote from the Thanksgiving 2026 page, which came down on 2026-12-16 while its routes stay until the Worker half of its retirement below: a thumbs up or down per listing, one record per device id, kept in a SQLite-backed Durable Object (`VoteBox`). Route `/thanksgiving-2026/api/*`; one secret, `BEER_ADMIN_HASH`, for the beer board below. Abuse bounds: 200-voter cap and 12 new device ids per address per hour (per-address counter in the same Durable Object, keyed on the connecting address, answers 429 with `Retry-After`). Every per-address count in this Worker takes a longer address (IPv6) by the block its connection owns, not one at a time (`callerOf`). `/thanksgiving-2026/api/version` reports the build, a hash of `src/worker.js` and `wrangler.jsonc` that `deploy.ps1` passes as `BUILD_HASH`. Since 2026-11-03 it also keeps the house plan's shared state in a third Durable Object, `PlanState`, on the route `/house-plan/api/*`: per job card, a Needed or Wanted switch and a Done box, each change logged with the name typed and the time. Since 2026-11-24 it also keeps the Golden's Guzzlers beer board in a fourth Durable Object, `BeerBoard`, on the route `/goldens-guzzlers/api/*`: one record holding every pour, each change sent with its own id so a resend applies once, a cleared board and every removed pour archived in its storage, 1200 changes per address per hour and 80 pours at most; one address may add 60 stash entries and 60 new stars and pull 40 pours in a day (a pull with the admin's key is not counted), and in all 200 stash entries, 200 new stars and 60 pours, counted for 200 days under a digest of the address, and each list holds 400 beers, poured stash entries not counted; `?board=test` reads and writes a second board under the same rules. Since the evening of 2026-11-24 the board is a yearly record: each year's night is its own `board:<year>` record kept for good, `meta` holds the current year and every year, `marks` holds the bring-back list and `stash` the beers collected for future nights. The `newyear` change opens the next year's board and nothing from the page can reach a past year (a change stamped with an earlier year answers 409); `?view=library` returns every year with both lists, and `wipe` empties the test board only. Anyone may wipe it, so the wrong password counts, the per-address counts, each address's shares of the day and its totals, the day's label reads and the day's copies all outlast a wipe. Since 2026-11-26 every open phone holds a live connection on `/goldens-guzzlers/api/live` and hears each change as it lands; each change is written to a journal (`log:` records, the sender's picked name included, readable by the admin only, fifty lines at a time, with `?view=journal&before=<number>` for the ones before that line; the newest 20,000 always stay, and a line under thirty days old stays up to 200,000), and five minutes after a change a full copy of every year and both lists goes to the `VOTES` key-value store, one current and one per day (`?view=backups` shows the dates and the journal count). Each board makes at most 400 key-value writes a day, two for a copy and one for a photo, because the free plan stops at 1,000 for the whole account; past that the scheduled copy waits for the next day, and so does a photo's spare copy. A spare copy that was not written is noted as `owed:<pour>`, and a later scheduled copy writes it, ten at a time. A copy on demand (`snapshot`) needs the admin's key and always goes out. The Durable Object's own storage keeps thirty days of point-in-time recovery besides. Deleting a pour or a stash entry, clearing the board, banning a beer and starting a new year need the admin's key, and a delete also needs the word DELETE. A banned beer sits in `marks.banned`, and `stash-add` and `bringback` refuse it (an edit without the admin's key copies a ban to the corrected name, marked `copied`, a copied ban moves on with the next edit, and an edit back restores one only while a revealed pour is still that beer), matched on the beer's name when either brewery is blank; the key comes from signing in with the admin password, whose salted hash is the `BEER_ADMIN_HASH` secret, set by `workers/family-votes/set-admin-password.ps1`. Eight wrong passwords in fifteen minutes pause sign-in for the address that sent them, and forty from everyone together pause it for the whole board. Since the afternoon of 2026-11-26 a vote or a guess sent under a picked name must be that person's own, and a photo of the can goes up as the image itself on `?photo=<pour>` (400 kilobytes at most, 60 an hour per address): it is stored as `photo:<pour>` in the board's storage, copied to the key-value store from the live board only, deleted when its pour is put back (from the board's storage at once, from the key-value store by the next scheduled copy, and a pour cannot take an id that still holds a photo), and served back with a year-long cache, since its address carries the time it was taken. It is served only while some year's board holds its pour, so a deleted pour's photo stays in storage for recovery and answers 404. The admin's key also lets the scorekeeper's tablet enter anyone's vote or guess, and the journal marks those `keeper`. `?read=label` hands a photo to the label reader, the vision model `@cf/meta/llama-4-scout-17b-16e-instruct` on the `AI` binding, which answers with what the label prints and, apart from it, what it recognizes of the beer; each read keeps the snap for a day at `?snap=<id>`, thirty at most, so a picture search can fetch it; reads are capped at 60 an hour and 80 a day per address and 120 a day per board, both days starting over at midnight universal time, inside Cloudflare's free daily allowance. Since 22:02 on 2026-11-26 the admin can call a night final (`final`, on or off): a final board refuses pours, votes, guesses, reveals, the puller, deletes and clearing, takes a fix only under the admin's key, still takes the surprise pick, and writes the key-value backup at once; `newyear` refuses to start the next year until the current one is final. Ship through `workers/family-votes/deploy.ps1` (self-test, deploy, live check). |
| `projects/here-there-be-hordes/gdd.html` | Dead-weight legacy file from pre-v0.26.18 publish flow. Now a meta-refresh stub that redirects to `/projects/here-be-hordes/design.html` so any old bookmark still lands on the open public summary. It used to point at `/hordes/`, which made it a public link into a path `robots.txt` disallowed at the time. Folder path kept (not renamed) because no live link on the site references it; the redirect just covers external bookmarks. |
| `projects/{apothecary,brackish-rising,budget,cattery,chains,gnosis,here-be-hordes}/` | Per-project Details + Design pages (`index.html` + `design.html` each). The Here Be Hordes and Brackish Rising design pages are open public summaries; the other five carry a client-side gate, which hides nothing in the page source. `projects/budget/` also carries `pre-install`, `privacy`, `security`, and `security-notices` sub-pages, plus a nested `security/pgp-key` page. Every PUBLIC project gets a homepage card (alphabetical by project word) with Details / Design / Launch buttons plus this page pair. Version/milestone values carry `<!--live:...-->` markers stamped by `scripts/update-project-pages.mjs` (run in the Pages deploy workflow), so a project release refreshes the deployed pages via its status JSON push. Agents is deliberately absent from the homepage grid (2026-07-06, still current) but is tracked on the noindex dashboard and status tier (restored 2026-07-08), so don't add an Agents card without Kane's explicit ask. The two private projects (see the private handler list) are never listed. |
| `apothecary/` | Celtic apothecary label designer, a multi-file ES-module app, deployed by mirroring from `X:\YesAndApothecary` via that repo's `scripts/release.ps1` (which calls `scripts/deploy-to-yae.ps1` then commits + pushes this side). Multi-file by design; the "one file per page" convention does not apply to this subdir (it's a project mirror, the one place in this repo where that's expected). Do not edit files in `apothecary/` directly; edit in the source repo and run release. |
| `budget/` | Launcher for the Budget copy running on localhost (noindex); the landing page is `projects/budget/`. Single self-contained file; project mirror. |
| `terms/` | Terms / legal page. Single self-contained file. |
| `dashboard/` | Private portfolio dashboard (noindex). Reads `dashboard/data/usage.json` (tokens, cost), `dashboard/data/health-trend.json` (one row per project per day: review health, open and closed findings, completion, gates, backlog, oldest open finding, audit count, written by `scripts/health-trend.py` in the `sync-dashboard-data` workflow, rolling 90 days), the live worker feeds, every `status/data/<Project>.json`, and `status/data/constellation.json` for the portfolio band. Reworked 2026-08-24, see `X:\PortfolioOps\docs\DASHBOARD-REDESIGN-2026-08-24.md`. |
| `sitemap/` | Private site map page (noindex). |
| `work/` | Redirect to `/dashboard/` (noindex). |
| `house-plan/` | The one house site, unlisted (noindex, and never named in `robots.txt`): the plan, the floors, the basement, the D&D room build, the bin shelves and the closed work, all written by `scripts/build-house-plan.py` from `docs/HOUSE-PLAN-*.md`, every page opening on the same menu. Never edit the pages by hand. The rules are the House plan section below. |
| `goldens-guzzlers/` | Golden's Guzzlers, the family's annual blind beer tasting, unlisted (noindex, and never named in `robots.txt`): six thumbs per pour from Mike, Bill, Brennan, Nick, AJ and Gannan, the reveal of name, brewery, style and who brought it, the standings and the end-of-night awards. One hand-written page. Its board lives in the family-votes Worker's `BeerBoard`, and the page keeps unsent changes on the phone until they land. `?board=test` opens the test board. The mockup it grew from, with its proofs, is `X:\_personal\golden-guzzlers` (2026-11-24). No end date: it is the family's yearly page. The year it shows (2026 first) comes from the board, past nights open read only from the year list, and Start the next year's board in the footer opens the next year with every earlier year kept. The beer log under the awards searches every beer ever poured, marks beers to bring back, and holds the stash that warns when a beer was already poured or already stashed; Download every year saves all results as one spreadsheet file. Since 2026-11-26 it installs as an app (`manifest.json`, the icons drawn from the cap, and `sw.js`, which keeps the page for a weak connection and never touches the board), updates live over the Worker's connection, asks who is holding the phone each time it opens, and saves every change under that name. Deleting is the admin's alone: Nick unlocks it with the admin password from the footer, and every delete asks for DELETE typed. That covers pours, stash entries, clearing the board and starting a new year. Banning is the admin's too (2026-11-26): the Ban switch sits beside Bring it back in the beer log and the standings, a banned beer leaves the bring-back list and shows under a Banned tab, and anyone adding it to the stash gets an alert and no entry. Two removals stay open to everyone on purpose: putting back a pour pulled by mistake before any thumb is in, which loses nothing, and wiping the test board, which never reaches the real one. The awards name the bringer of the top beer (Golden Pick), and the board ranks by points: a thumbs up is 1, sideways half, a thumbs down 0. Three set awards weigh each bringer's average by how many beers they brought, with two average beers of the night mixed into every set: Top Shelf and Bottom Shelf on points a beer, Family Feud on the split, the smaller of up and down per beer. A set is two beers or more, and best and worst wait for two sets. Secret ballots ran for part of the afternoon of 2026-11-26 and were turned off at 17:28 (`SECRET_BALLOTS` on the page, `BEER_SECRET_BALLOTS` in the Worker), so every thumb shows as it lands. `?tv` is the television view, read only and asking no name: the pour in the coozie, the latest reveal with its can, the standings and the main awards, with the screen kept awake. The Recap card button draws the night as one picture to share or save. The reveal form takes a photo of the can, shrunk on the phone to 640 pixels and shown in the standings, the beer log and the television view. Kane passed on a restore for deletes the same day: a delete has no recovery on the page, which suits him, though the board still keeps its archive copies. He runs the night from a tablet: with the admin key the tablet keeps score for the table, entering every row, with buttons sized for fingers and the screen kept awake. Snap the can, in the reveal form and the stash form, opens the camera, and the label reader fills in a blank name, brewery and style for a check before saving. When the label leaves something out, Snap the back reads the other side, a match in the stash or the beer log fills the rest, and the reader's recognition of the can fills what remains as a dashed guess to check. Search by picture hands the snap to Google's picture search by its address on the board, and Search the web looks up whatever is filled in. An open page checks the site every two minutes for a newer `gg-build` stamp in the head and offers to load it, so **bump the `gg-build` meta on every release of the page**; the site's own cache can still hold an old copy for ten minutes after a release, and holds `sw.js` for four hours, so a change to the app shell reaches phones that much later. Since 22:10 on 2026-11-26 the standings show the top ten and the beer log ten until all are asked for; the standings, awards, styles, tasters and beer log each fold to their heading, and a profile's tables open on a tap, all remembered on the phone. The styles section ranks every family of styles, sets the lagers against the rest, lists the families most of the table voted down, and counts who brought what, naming any style repeated in one lineup. Own Worst Critic and Proud Parent, with a table beside them, show how each taster voted on their own beers. Finalize the night, in the footer and under Pull the next beer, locks the night on every phone; Reopen undoes it, and Start the next year's board shows only once the night is final. |
| `DEPLOY.md` | Pointer to the deploy workflow, the release script and the pull helper. |
| `scripts/` | Only what makes a deploy of this site correct. `release.ps1` runs the integrity guards, then commits, pushes, then calls `discord-notify.ps1`, which exits early because this project has no webhook by Kane's ruling of 2026-06-22. `push-to-github.ps1`, `check-status-json.ps1`, `check-page-prose-staleness.mjs`, `check-dashboard-live.ps1`, `write-dashboard-status.ps1`, `rotate-gate-phrase.mjs`, `git-guard.ps1`. `update-project-pages.mjs` stamps live version/milestone data from `status/data/*.json` into the homepage cards plus the project pages (runs in the Pages deploy workflow, locally too). The portfolio telemetry collector and the fleet-administration helpers left on 2026-08-26; see `X:\PortfolioOps\scripts`. `check-secret-exposure.ps1` scans anything another project pushes into this public repo for secret-shaped strings. `sync-claude-desktop-config.mjs` pushes the tracked tool-server list into the live Claude Desktop config. |
| `DISCORD_WEBHOOK_NAMING.md` | Portfolio-standard naming convention for every project's Discord webhooks (display name format `<identifier> <Role> Bot`, keyed off the `project` field in each `status/data/<Project>.json`). The New Project Template references it; every existing project's webhooks must match it. The five-role table in it is naming vocabulary, not a set of webhooks each project owes, and no handler lists a role it has not provisioned (2026-08-26). |
| `docs/` | This annex and the `HOUSE-PLAN-*.md` sources are tracked. THIS project's own audit findings stay local: `CANONICAL_AUDIT-YYYY-MM-DD.md` and `HANDLER_AUDIT-YYYY-MM-DD.md`. Only a name that matches a report pattern in `.gitignore` stays local, so the shape matters: an unscoped push adds any other file here to the public repository. Portfolio-wide reports stopped landing here on 2026-08-26: the CONSTELLATION bar-raise reports, `ROUTINE_HEALTH.md`, the usage audits, the cost audits, `BAR_RAISE_ROADMAP.md`, all moved to `X:\PortfolioOps\docs` with their writers. A cross-project report written here would be a public artifact; a report about this one project belongs to this project. |
| `status/` | Static status dashboard at `yesandeverything.com/status/`. The `PROJECTS` array in `status/index.html`, stamped from `data/projects.json`, drives which cards render; each listed project reads `status/data/<project>.json`. **Since 2026-08-19 every file in `status/data/` is a GENERATED projection**: canonical status data lives in the private `X:\PortfolioOps\status\data`, writers write canonical, then `X:\PortfolioOps\scripts\project-status.py` emits the public copies (never edit them directly; the nightly sweep runs the projector in `--check` mode, which flags direct writes). `constellation.json` is tracked here and deliberately card-less: audits should not flag it as an orphaned data file. `Everything.json` has a card on this page and none on the homepage. Skylight and `backlog-trend.json` have canonical files with no public copy, so they cannot be orphaned here; the projector reports the first as withheld by the privacy rule and the second as a canonical-only ops ledger. The second private project has no canonical status file at all, so there is nothing for the projector to withhold. Do not recreate any of them here. |
| `.work-queue.json` | Lives in `X:\PortfolioOps\queue\` (private ops repo) and never ships from here. There is no queue writer in this repository and none should be added: `X:\PortfolioOps\queue\queue_write.py` is the only writer that takes the shared lock, and an unlocked write to that file has lost updates before (incident queue-concurrency-race-2026-06-14). A forwarding shim was described here until 2026-08-27 and never existed. Cross-project drain queue. Items get added by audits, processed by `work-queue-runner` skill on the `queue-drain-hourly` scheduled task (cut from hourly to every-3-hours 2026-07-30, since the auto-safe pool was usually empty; `loop-tick-hourly`, which it used to interleave with, was retired the same day. Currently disabled in the live scheduled-tasks registry, real judgment-tier drain lives in `backlog-burndown-friday` and the on-demand burndown of decision D66. Verified 2026-08-28: still disabled (last ran 2026-07-31), and re-enabling it would not change anything today, 0 of the pending items in the live queue carry the auto-safe status the drain step requires, so accepting it as inert rather than re-enabling it is the standing call here, not an oversight). |
| `_skill-review/` | Staged personal `.skill` files (installable) plus their review viewer. |
| `invoices/` | Lives in `X:\PortfolioOps\invoices\` and never ships from here. |

## House search, retired

`/house-search/` was the family's house hunt, and its scan ran until the family found a house. It is retired: its page is off
the site, its routine is stopped, and `/house-plan/` is the one house site. `scripts/check-dashboard-live.ps1` checks the
house plan's state route.

One step is still open, on purpose: the `/house-search/api/*` route and the `HouseMarks` Durable Object in
`workers/family-votes` still answer, holding the family's votes on the other houses. Removing them means a Worker deploy with
a deleted-class migration, which wipes those votes for good, so it waits for Nick's word rather than riding along with a page
change. Until then nothing on the site calls the route.

### House plan: the one house site (2026-11-02, rewritten 2026-12-02)

`/house-plan/` is the family's site for the house they own: six pages, each opening on the same menu (`NAV` in
`scripts/build-house-plan.py`), so every page is one tap from any other and nothing needs a typed address (Nick's ask of
2026-12-02, after hunting for the floor plans). The pages and their sources:

- `/house-plan/` from `docs/HOUSE-PLAN-MAIN.md`: only the work still to do, the floor and build plans as a
  gallery at the top, the budget at a glance, the job cards, the known facts, and everything on one list at the bottom.
- `/house-plan/floors/` from `docs/HOUSE-PLAN-FLOORS.md`: the main and upper floors, with the basement drawing below them.
- `/house-plan/basement/` from `docs/HOUSE-PLAN-BASEMENT-LAYOUTS.md`: the layout Nick chose on 2026-12-02, the studio beside
  the office. The second layout (`layout-utility.svg`, still drawn by its script) is off every page.
- `/house-plan/dnd-room/` from `docs/HOUSE-PLAN-DND-ROOM.md`: the first room built, every material with its price and the
  store or sheet it came from, the tools and the build order.
- `/house-plan/bins/` from `docs/HOUSE-PLAN-BIN-SHELVES.md`: Lowe's tote shelf resized for the Sterilite 27-gallon tote.
- `/house-plan/done/` from `docs/HOUSE-PLAN-DONE.md`: the jobs that are finished or closed at the sale, the flooring and paint
  jobs that are paid for and planned outside the plan, and the 38-row closing table of inspection items.

`python scripts/build-house-plan.py` writes all six and `--check` exits 1 when any is stale.
`python scripts/draw-house-floors.py` draws the main and upper floors, `python scripts/draw-basement-layouts.py` the basement,
and `python scripts/draw-house-builds.py` the D&D room plan and the tote shelf. Never edit a page by hand. The build needs the
`markdown` package (`python -m pip install --user markdown`).

The family does every job and hires nothing out (Nick, 2026-12-02), so every job table carries the columns Job, When, Date,
What it takes, Who and Cost, and a priced row whose Who names nobody in the family stops the build. The builder turns each
row into a card: the mark and a short job name, the price, the date, then the detail. Each section closes on its totals,
needed, wanted and the two together. The {{headline}} marker becomes the budget at a glance, and {{summary}} becomes
"Everything on one list" at the bottom. A cost cell must open on that row's total: the first dollar figure counts, a colon or
semicolon starts the detail, and a figure marked a year or if needed is left out of the totals and listed under the list.
The Job cell opens on a mark, **Needed.**, **Wanted.** or **When it fails.**, by Nick's budget rule of 2026-11-02; when-it-fails
rows stay out of every total. A cost row with no mark stops the build, and so does a cell that opens on a price per unit,
and so does a date whose weekday is wrong or whose "Move-in + N days" offset disagrees with the Move-in day row.

The pages call it the new house and never print its street address (bar-raise compliance-data-steward-01, 2026-11-06). The
same rule covers file names, file text, and commit messages here, because the repository is public (2026-12-23). It also
covers any fact that picks the house out of a listing or a county record (2026-12-24): the builder, the plan's name, the
subdivision, the sale history, the price paid, the county's value, and an exact tax bill or square footage. A job that needs
one of those figures gets it rounded, and no second figure stands beside it that lets a reader work the exact one out.
`scripts/house-plan.selftest.mjs` refuses the old headings and phrases. The
site names Nick, never by his gamer tag, because the family reads it. A relative's trade shows only where the plan turns
on it, as AJ's does for the wiring. The site shows only color-coded plans; the builder's drawing stays off at Nick's word of
2026-11-03, and the Inkarnate basement map stays off by his ruling of 2026-11-02. The pages are unlisted (noindex,
and never named in `robots.txt`), linked from nowhere public.

Every job card carries a Done box, and every Needed or Wanted card a switch between the two, by Nick's ask of 2026-11-03.
The state is shared: the `PlanState` Durable Object in `workers/family-votes` keeps it on `/house-plan/api/state`, and the
page redraws every total from it. A Done box can be unticked, and the page's Recent changes list names who ticked or moved
what and when, under the first name kept in local storage as `house-search-name` (the key keeps its old name so nobody is
asked twice). The built page is the plan as written; the shared state only overrides it, keyed by each card's id. Every
job row ends its Job cell on `{#short-name}`, the card's pinned id, so renaming a job keeps its saved state. The build stops
on a row with no pin, a pin used twice, or one past 80 characters, the Worker's limit. A new row takes a new pin; never
change or reuse one the family has used. One address may add 60 new jobs to the store in a day (`PLAN_NEW_JOBS`; the page
holds 43) and 120 in all (`PLAN_NEW_JOBS_ALL`, counted for 200 days, past the plan's end, under a digest of the address), so
one address cannot fill its 300 places. One connection can hold several addresses, so a job the store does not hold is
also looked for on the served `/house-plan/` page, and one the page does not show is refused. The page can be ten minutes
old in the site's cache, so the first tap on a brand new row may be refused for that long. When the page cannot be read, the
two counts are all that holds, and the Worker's log says so. Each job's record also keeps that job's newest tick and its
newest move between Needed and Wanted, and a read sends those with the newest 60 rows of the log, so later changes to that
job or to any other cannot push them out of Recent changes. A tap from a clock that runs ahead is stamped with the Worker's own time.
The plan as it stood before each day's first change, every job and the whole log, goes to the `VOTES` key-value store as
`house-plan:day:<date>` (universal time), so a plan somebody wrecks can be put back by hand from that day's copy. `PlanState` goes at the plan's retirement below.

A plan left open offers its newer version (2026-12-24). The builder writes a hash of the main page into its `house-plan-build`
tag, taken before the tag goes in, so a rebuild with nothing changed gives the same page. A plan coming back into sight reads its
own address and compares. The site's cache can answer ten minutes old, so the button in the menu shows only when a second
read, more than ten minutes after the first, still differs. The page never reloads by itself.

Who sees the names (decided 2026-12-10, closing the open half of bar-raise security-01): the state route sends first names only to a reader whose own name is already in the change log. The page sends the name it keeps in local storage in the `x-viewer-name` header, URI-encoded. A reader with no name, or a name nobody has changed anything under, gets the jobs and an unnamed log, and the page shows Someone for each change. Dropping the names outright was turned down: the family asked to see who moved what. Keeping them for every reader was turned down too, since this repository is public and names the route, and the plan runs to 2027-06-02, well past the Thanksgiving date. The gate does not stop anyone who guesses a family first name, or who makes a change to put their own name in the log; a change shows in Recent changes, so the family sees it. The retired `/house-search/api/marks` route takes the same rule: an unnamed reader gets the one-line marks and an unnamed log, with no per-person votes, since those are keyed by name. Nothing stored was changed or deleted.

### Retirement: house plan, due 2027-06-02 (2026-11-06)

The plan's last dated job is the lounge and hall, Move-in + 105 to 135 days, which ends Monday 2027-05-03 on the planned
move-in of Saturday 2026-12-19. Thirty days after that, on 2027-06-02:

- remove `house-plan` from the allowlist in `scripts/stage-site.mjs`;
- wipe the `PlanState` storage in `workers/family-votes`, which holds every job's Done and Needed or Wanted state with the
  first names and times in the Recent changes list;
- delete every `house-plan:` key from the `VOTES` key-value store, since those daily copies hold the same names;
- delete `house-plan/`, the six `docs/HOUSE-PLAN-*.md` sources, `scripts/build-house-plan.py`,
  `scripts/draw-house-floors.py`, `scripts/draw-basement-layouts.py` and `scripts/draw-house-builds.py`, or move the page
  set and its sources to a private repository and serve it from there.

The Thanksgiving page goes on 2026-12-15. The `family-votes` Worker does not come down with the plan: Golden's Guzzlers,
a yearly page with no end date, keeps its board there, so on the plan's date only the `/house-plan/api/*` route and the
`PlanState` storage go, and the Worker stays. If the plan's last date moves, this date moves with it, to thirty days after
the new last date.

### Retirement: Thanksgiving 2026 page, due 2026-12-15 (2026-10-29)

The stay runs 22 to 29 November 2026. On 2026-12-15: remove `thanksgiving-2026` from the
allowlist in `scripts/stage-site.mjs`, delete the `thanksgiving-2026/` page, wipe the `VoteBox`
storage in `workers/family-votes` (votes and device ids), and keep the Worker for the house
marks, the house plan and the Golden's Guzzlers board. The removal happens on that date; this entry is the instruction. The
Worker stays after the house search ends, since the house plan's state lives in it.

**Page half, done 2026-12-16.** The `thanksgiving-2026/` folder is deleted, it is off the public list in
`scripts/stage-site.mjs`, and the page updater's self-test no longer names it. `stage-site.mjs` now keeps a `RETIRED`
table of folders and their dates. From the date, a folder still listed or still tracked fails the release (step 2.6) and
the Pages deploy. The vote and version routes keep answering without the page, because the Worker's path route sits in
front of the Pages origin. The retired house search shows the same on 2026-12-16: its page answers 404 and
`/house-search/api/marks` answers 200. Nothing under `workers/family-votes` changed, so the daily check still finds the
live build matching the source.

**Worker half, still to do.** It needs a production deploy, and Kane's yes before the votes go, since the wipe cannot
be undone and the same Worker holds the beer board and the house plan. Two traps decide the order.

1. Move the version route first. `VERSION_ROUTE` in `workers/family-votes/src/worker.js` is
   `/thanksgiving-2026/api/version`. `workers/family-votes/deploy.ps1` reads it and `/thanksgiving-2026/api/votes` after
   every deploy (under its `live check` heading), and `scripts/check-dashboard-live.ps1` reads it every day (under its
   `family-votes Worker build stamp` heading). Dropping the
   Thanksgiving route before those move fails every later family-votes deploy and the daily live check. Give the version
   a path under a route that stays, such as `/goldens-guzzlers/api/version`, change `worker.js`, both scripts and
   `worker.selftest.mjs` (the version request that passes `BUILD_HASH`) in one commit, deploy, and see the new address answer.
2. Drop the votes route: `ROUTE` and its handler in `worker.js`, the `/thanksgiving-2026/api/*` pattern in
   `wrangler.jsonc`, the votes read in `deploy.ps1`, and the self-test's vote block, which builds its keys on
   `KV_PREFIX`, its requests on `ROUTE` through `const base`, and imports `VoteBox`.
3. Wipe the votes in both stores, key-value first. `VoteBox.mergeFromKv()` copies every `tg26:d:` key from the `VOTES`
   key-value store into the Durable Object whenever its `migratedAt` record is missing, and clearing the object's storage
   clears `migratedAt` with it. A wipe of `VoteBox` alone brings every old vote back on the next request. Delete the
   `tg26:d:` keys by that prefix only: the same namespace holds the beer board's backups and photos under
   `goldens-guzzlers:`. Then retire the class: remove `VoteBox` and `box()` from `worker.js`, drop the `BOX` binding,
   and add a migration `{ "tag": "v5", "deleted_classes": ["VoteBox"] }`, which deletes every object of the class with its
   storage. The per-address counter and the device ids live in the same storage and go with it.
4. Check after the deploy: `/thanksgiving-2026/api/votes` answers 404, the house plan state, house search marks and beer
   board routes answer 200, and the version answers at its new address.

## Stalled cards and their Launch links (decided 2026-12-10)

The 2026-12-10 hub review found the Budget and Chains cards reading Stalled with live Launch
links. Chains keeps its link: yesandchains.com is a live paid service, and
Stalled describes the development pace, not the service. Budget loses its link and takes the
same disabled Launch the Here Be Hordes card carries. The `/budget/` page is only a launcher
for a copy running on localhost, behind a soft passphrase, and the repository behind it is
private, so no visitor can reach a working app through it. The page itself stays where it is
for the one machine that runs Budget. Both `/budget/` and `/terms/` left `sitemap.xml` on the
same day, because each page carries noindex and a sitemap should list only what a search
engine is asked to index.

## The prose-staleness guard (moved from CLAUDE.md, 2026-12-27)

Step 3 of `release.ps1` runs `check-page-prose-staleness.mjs`. It exists because the Scheduler page
sat at a v0.7.1 story under a v0.7.3 pill. Only pages that organise a section by release are in
scope, so a page describing the product without naming a version is not dragged in. A historical
mention like "the connector added in v0.13.0" is not treated as a claim to be current.

## Hard-won hazards (moved from CLAUDE.md, 2026-11-06)

These are bug patterns that have eaten 5+ patch cycles each on Nick's projects. Apply preemptively.

#### Two-failed-fix rule

After two failed fix attempts on the same symptom, stop shipping fixes. Add instrumentation. Trace code paths. Speculation past attempt two costs more than diagnosis would. That IS the full rule.

#### Parallel implementations

YaE has at least three fork points for the same content. The hand-authored landing pages in `index.html` + per-project sub-pages. The `workers/gated-docs/` Worker that serves the two design documents from the `GATED_DOCS` key-value namespace after a signed session cookie validates. The `apothecary/` mirror copied from `X:\YesAndApothecary` via that repo's `scripts/release.ps1`. A "page content is wrong" bug could be in any of three places. Identify which generator owns the page before editing the HTML directly.

#### FUSE Edit-tool truncation

The Edit tool truncates files mid-write on this mount with non-trivial frequency. v0.74.30 GDD shipped without `</html>`. For `index.html` and `apothecary/*`, prefer Python atomic-write-with-readback (canonical implementation: `X:\YesAndChains\tools\safe_write.py`). Tail-check every touched file before declaring done.

#### Check the product, never the producer

The build dashboard froze on the previous day's payload for most of 2026-08-24 and every existing check stayed green. The collector routine ran on time, `dashboard/data/usage.json` was fresh to the minute, and the routine watchdog passed its artifact-freshness sweep. The publish to Cloudflare key-value storage had been failing since 02:19 with `2>&1 | Out-Null` eating wrangler's error text, and the script exited 0 anyway, so three ticks in a row reported success while nothing reached the page.

Two rules came out of it, and they generalize past this repo:

- **A publish that fails is a failure.** Never let a publish, deploy or upload step print a warning and exit 0. `X:\PortfolioOps\scripts\collect-usage.ps1` now retries the key-value put three times, then reads back the live endpoint and confirms it is serving the stamp just written, and exits non-zero if it is not, including under `-NoPush` (which is how the every-4-hours routine calls it).
- **Freshness is measured at the endpoint a visitor reads.** `scripts/check-dashboard-live.ps1` hits `usage.yesandeverything.com` and fails when the payload is older than 5.5 hours, when its newest day is older than yesterday, or when the statuses bundle thins out. The daily `routine-health-watch` runs it. An mtime check on the local file is not a substitute: that file being fresh is exactly the condition that hid this outage.

The related history: the collector did not run at all from 2026-08-05 to 2026-08-12, and by the time it resumed on 08-13 the local session transcripts for 08-05 and 08-06 had passed their roughly eight-day retention window and been deleted, so those two days of token history are gone permanently. Local transcripts are the only source, retention is short, and a collector outage longer than a week is unrecoverable data loss rather than a delay.

#### Weekly dashboard page audit and the stale-feed queue row (2026-11-19)

Two checks sit behind `scripts/check-dashboard-live.ps1` now. When the usage feed or the weekly rollup is past its age limit, the script files one priority-1 row, finding `dashboard-stale-01`, through `scripts/file-dashboard-stale.py`, which writes with `X:\PortfolioOps\queue\queue_write.py` and does nothing while a row with that finding has any status but `completed` or `dropped`. The script also fails when the newest `docs/DASHBOARD_AUDIT-*.md` is missing, is older than seven days, lists a failing row, or has no readable count of failing rows.

The report comes from a pair that runs once a week, on Sunday, as a step of the nightly sweep routine (`C:\Users\Kane\.claude\scheduled-tasks\nightly-sweep\SKILL.md`), from `X:\YesAndEverything`: `node scripts/audit-dashboard-page.mjs`, then `python scripts/audit-dashboard-page.py`. The first reads the live pages past the gate with headless Chrome, the second compares them with the feeds and the canonical status files and writes the dated report (local only, gitignored). Disagreements are findings to read, not noise to filter: the run exits 1 when any row fails.

#### Cross-project consistency

Cross-project rules live in `X:\ARCHITECTURE.md`, `X:\HAZARDS.md` and `X:\DECISIONS.md` (the two old governance docs retired to `X:\_archive-2026-08-17\` on 2026-08-17 and no longer sit at this root). Per-project CLAUDE.md files inherit from that root layer and add project-local hazards. When updating a cross-project rule, update the root layer first, then propagate to the per-project handlers.
