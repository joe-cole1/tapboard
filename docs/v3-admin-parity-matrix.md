# Tapboard v3.0.0 Admin parity matrix

Baseline is `main` at the `v1.2.0` tag (`5b948664addede90fa5f1cd1567e24b844ae1562`, SQLite schema 8). This inventory includes the merged Activities and BJCP workflows. Each row is pending until its owning PR links working UI and API coverage or records an owner-approved drop. There were no approved drops at this baseline. PRs 4.3 to 4.7 record theirs.

Routes below use literal prefixes and colon-prefixed parameters. A list of suffixes in braces enumerates routes under the preceding prefix. Authentication, session recovery, workspace switching, redirects and common form errors also depend on PRs 2 and 3. Cover these in the owning section's E2E flow against both Live and Simulation when the operation is available in both.

## PR 2 · Public and guest pages

- The Preact login serves `GET /admin/login` and retains the existing PIN POST, throttling, safe return path and session cookies. Browser coverage includes keypad, keyboard, settings return and CSP.
- Guest `GET /t/:number` redirects to Story or the dashboard. PR 3 adds the signed-in Tap and Keg tag shell and keeps the linked Eta settings, scale, tasting, and swap pages in service.
- Public Story carries a numeric like count. The existing Admin Tap History and Keg Room fill pages retain authorized pour history and household-local dates.
- Casual and BJCP guest tabs, submissions, fragment recovery and participant switches run through the public client. Host moderation, publication, and print continue using their existing handlers. The public shell privacy tests verify guest projections with and without an Admin session.

## PR 3 · Admin foundation

- `/admin` opens the Preact console. The seven rail sections and Sandbox support browser history and keyboard focus. Each section links to its current Eta pages. PR 4.1 makes the console Home the default login return.
- Signed-in `/t/:number` and `/k/:number` open the Preact tag views. Existing guest redirects, action priorities, localized measurements, notices, legacy form routes and detail links carry forward. Line and keg cleaning use idempotent JSON actions.
- The JSON session endpoint, request client and one Admin SSE store cover PIN re-entry, CSRF refresh and workspace changes. A locked tab removes Admin data before rendering the PIN curtain. Sandbox can switch between Live and Simulation. The current Simulator continues to own sample sensors, pours and reset.
- Migration 10 stores completed action replies for ten minutes in the active workspace. It covers existing JSON create and kick actions and the tag cleaning actions. The owning PR 4 sections adopt the same mechanism when they move their remaining Eta actions to JSON.
- Coverage lives in `test/admin-foundation.test.ts`, `test/live-post-commit.test.ts` and `test/e2e/admin-foundation.spec.ts`. The existing public shell, tag and Simulation suites cover the transitions between the two frontends.

## Route and action inventory

### PR 4.1 · Home and shared navigation

- Implemented Home at `GET /admin`, the default after sign-in, with `GET /admin/overview` serving the same page for bookmarks. Safe return paths retain existing query parameters. The rail, session and PIN recovery, signed-in tag routes and Live and Simulation switch use the Foundation.
- `GET /api/admin/overview` projects the Tap list, inventory and connection counts, and linked Tap and Equipment attention rows. Home shows empty and unreported states, healthy operation, warnings, old readings and degraded connectivity. Links go to the current Tap, Equipment, Keg Room and filtered Connections pages. Home refreshes on relevant Admin SSE invalidations, with the existing heartbeat covering changes that have no targeted event.
- The authenticated Admin shell renders missing-page and missing-record 404s and safe page errors with a retry or Home link. API errors use the common error contract. Remaining Eta forms continue to own field errors, stale edits, inline save retries and CSRF feedback until their sections migrate.
- Coverage lives in [Home HTTP tests](../test/admin-home.test.ts), [Admin health parity tests](../test/admin-consistency-web.test.ts), [Home Playwright coverage](../test/e2e/admin-home.spec.ts), and the existing Foundation, Equipment and public connectivity suites. The existing Simulation seed supplies a stale Tap and separate inventory for Home coverage.

### PR 4.2 · Taps, Scale Check and current Insights links

- The Preact Taps list and Add Tap preserve the existing URLs, number order, search, state filters and paging. Tap Detail preserves its Public card, Identity, Sensors, Maintenance and History tabs, including cursor links and Home drill-downs. The Public card tab uses the shared TapCard and the guest-safe Mystery projection.
- Signed-in Tap tag actions lead into the migrated Swap and Scale Check pages. Swap keeps the current keg and the ordered On Deck and Available choices, accepts the `next` bookmark and records a completed action for safe retry. Tap forms keep the existing server validation, maintenance history, authority and detector settings, and retirement and deletion blockers.
- Scale Check retains the step URLs and query parameters. It offers assigned weight sources, opens `/api/admin/scales/events` only on steps with a live readout, and closes it on exit. The server rejects stale or missing readings and captured weights from a changed check. Leaving the page preserves the pause so the Tap tag and Home can link back to the check. Finishing resumes the level from the next steady reading.
- The existing guest tag redirects, public JSON and SSE privacy rules, and the Eta pages for later migrations carry forward. Existing Tap, health and telemetry API routes remain compatible.
- The JSON pages replace `taps.eta`, `tap-detail.eta`, `tap-scale.eta`, `tap-swap.eta` and `tap-new.eta`, which are deleted.
- PR 4.3 restored the 8-second Undo after an autosave and errors beside each field, with the other [roadmap follow-ups](v3-preact-roadmap.md#pr-42-review-follow-ups).
- Coverage lives in [Tap HTTP tests](../test/admin-taps.test.ts), [scale HTTP tests](../test/scales-web.test.ts), [Live and Simulation browser coverage](../test/e2e/admin-taps.spec.ts) and [Tap Detail browser coverage](../test/e2e/tap-detail-regroup.spec.ts). The existing Simulation quiet Tap supplies the stale-reading and interrupted-check fixture. [Tap form](../test/e2e/admin-tap-forms.spec.ts) and [Tap page](../test/e2e/admin-tap-pages.spec.ts) browser coverage check concurrent edits, locks, reloads, wording and headings. The server tests for Taps read the JSON views.

### PR 4.3 · Beverages, Keg Room and Kegs

- **Implemented.** Every page, address, query parameter and bookmark in the lists below is served by the Preact console. The JSON views and actions sit beside the existing `/api/admin/*` routes, which stay compatible. Most form posts of older pages still work, and a refused one leads to the new page with the reason in its address. The [others](#qc-old-pages-and-accepted-differences) need a reload first.
- Beverages and Keg Room are separate sections. Physical Kegs belong to Equipment, inside Hardware & Settings, and keep their `/admin/keg-room/kegs` addresses. Keg Room holds Filled Kegs and History.
- Every form checks the revision of the record it shows, and every save moves it. This is new for a Beverage's tasting style, recipe import, unlink and deletion, a Filled Keg's Featured and Mystery, and a Keg's number, size, status and empty weight. Create, kick, On Deck moves, stage changes, maintenance and Scale Check steps take an `Idempotency-Key`.
- Weighing listens to `/api/admin/scales/events` only while a scale is being read. It says so when it loses the scale, opens the stream again, and offers no weight meanwhile.
- Owner-approved drops:
  - Dragging a row to reorder On Deck. **Move up** and **Move down** remain.
  - The new pages without JavaScript, as ADR-0009 decides.
  - What was typed in a refused form post of an older page. The new forms keep it.
  - The Save button on forms that save themselves. It appears after a failed save, for a conflict and for text restored after a lock.
- Coverage lives in [Beverage](../test/e2e/admin-beverage-pages.spec.ts) and [Beverage form](../test/e2e/admin-beverage-forms.spec.ts), [recipe import](../test/e2e/recipe-import.spec.ts), [tasting](../test/e2e/tastings.spec.ts), [Keg Room](../test/e2e/admin-keg-room.spec.ts) and [Keg and weighing](../test/e2e/admin-kegs.spec.ts) browser tests, with [weighing and phone tags in Simulation](../test/e2e/kegs-and-tags.spec.ts) and the [shared forms](../test/e2e/admin-shared-forms.spec.ts). The server tests read the JSON views through the fixtures in `test/fixtures/`.

- `GET /admin/beverages`, `/calibration`, `/new`, `/from-file` under that prefix. `GET /admin/beverages/:id` with `presentation`, `usage`, `recipe`, `flavor`, `delete` tabs. `POST /admin/beverages/{create,from-file,from-file/add,brewfather/link}` and `POST /admin/beverages/:id/{presentation,create-fill,update,delete,recipe,recipe-import,unlink,brewing}`. Preserve custom and Brewfather ownership, list/search/filter/paging, candidate matching, recipe file preview and batch selections, normalized snapshots, presentation overrides, usage and fill creation, recipe inputs, flavor guidance and calibration. Cover empty lists, missing snapshots, duplicate/unsupported/invalid recipe files, no candidates or empty keg, sync errors, revision conflicts and delete blockers.
- `GET /admin/beverages/:id/{sensory,taste,tastings/:tastingId}`. `POST /admin/beverages/:id/{tasting-style,tastings,tastings/:tastingId,tastings/:tastingId/delete}`. Preserve sensory alias, guided/blind opening, rating bars and words, notes, source selection and prefill, visibility and review/edit/delete. Cover unsupported style guidance, empty tasting/profile, stale or changed prefill, concurrent save, validation and “saved” return flow. Activities links into these forms also carry forward in PR 4.4.
- `GET /admin/keg-room`, `/admin/keg-room/{kegs,kegs/new,kegs/:id,fills/new,fills/:id}` and legacy `/admin/keg-room/{fill,fill/:id}`, `/admin/{kegs,kegs/:id,fills,fills/:id}`. `POST /admin/kegs/{create,:id/update,:id/maintenance,:id/delete}`, `POST /admin/fills/{create,reorder-on-deck}` and `POST /admin/fills/:id/{on-deck,remove-on-deck,move,kick,featured,mystery,ratings/clear,delete}`. Preserve inventory and stages, on-deck order, fill/tap movement, closed-fill history, kick, recipe completion, Mystery/featured/ratings controls, and deletion impact. Cover no kegs or fills in each state, no active/empty keg or destination, already-filled keg, failed/stale changes and blocked deletion.
- `GET /admin/keg-room/kegs/:id/weigh` and `GET /k/:number`. `POST /admin/kegs/:id/{weigh/read,weigh,cleaned}`. Preserve authenticated keg tag, eligible stable live/manual weights, confirmation and history, keg cleaning and return links. Cover unknown tag, unavailable or stale reading, wrong unit, movement, out-of-range weight and conflict. PR 3 owns the tag authentication redirect.
- Preserve applicable existing `/api/admin/beverages/*`, `/api/admin/kegs/*`, `/api/admin/fills/*`, `/api/admin/forecast/settings` and fill forecast/pour route contracts. This includes deletion impact, fill/Brewfather completion, on-deck ordering, forecast availability/anomaly reasons and per-beverage serving sizes. The roadmap schedules later Insights features.

### PR 4.4 · Events

- **Implemented.** Every page, address, query parameter and bookmark in the lists below is served by the Preact console. `GET /admin/judging`, `/admin/judging/history` and `/admin/mystery-taps` are new. Most form posts of older pages still work, and a refused one leads to the new page with the reason in its address. The [others](#qc-old-pages-and-accepted-differences) need a reload first.
- Casual tastings and BJCP judging are separate pages, and a new party is one or the other. A party that already holds both sections keeps both and appears in both lists.
- A scoresheet checks its `submissionId` and revision, and a party or session checks its version. A stale one gets `409` with what the form already shows. Creating, closing, approving, rejecting, publishing and every Tap War action take an `Idempotency-Key`, so a retry after a timeout never publishes twice.
- While the host score guard is on, the session's JSON holds no score, name or count that the page may not show. A blind entry keeps its number until every section stops accepting submissions.
- Party status is asked for only while a party page is on screen, and never extends the session. A refresh never changes an open scoresheet, a review with scoresheets or a Story preview.
- Owner-approved drops:
  - Admin's live discussion controls, their `POST .../judging/consent` and `GET /api/admin/tasting-parties/:partyId/discussion` routes. They were disabled, and live discussion returns in `v3.1.0`.
  - The buttons **Update preview**, **Refresh count** and **Refresh presentation**, which served pages without JavaScript.
  - What was typed in a refused form post of an older page. The new forms keep it.
  - The list of beverages at `/admin/tasting-parties` without a beverage. It leads to Tastings.
  - Presentation no longer extends the host's session. It shows the PIN pad when the session ends.
- Corrected here: Tap Wars never had active or history filters, so none were moved. History dates now use the household's time zone, and a solo scoresheet records its keg, tap and age at its first save.
- Coverage lives in [Events](../test/e2e/admin-events.spec.ts), [tasting party](../test/e2e/admin-parties.spec.ts), [judging session](../test/e2e/admin-judging.spec.ts), [guest judging](../test/e2e/judging.spec.ts) and [Tap Wars and Mystery](../test/e2e/tap-wars-mystery.spec.ts) browser tests, with [Events](../test/admin-events-web.test.ts) and [judging session](../test/admin-judging-web.test.ts) server tests.

- `GET /admin/tastings`, `/admin/tastings/{solo,history,solo/start,solo/:id,solo/:id/print}`. `POST /admin/tastings/solo/{start/sheet,:id}`. Preserve activity start, beverage/keg/evaluation/date/status filters, active/completed lists, host sample, solo style/edition/entry setup, scoring and print. Cover no beverages, no active or decided parties/evaluations, invalid style or sheet, draft/stale revision, and safe return links.
- `GET /admin/tasting-parties`, `/admin/tasting-parties/:partyId` and its `presentation` and `judging` children. `POST /admin/tasting-parties`, `POST /admin/tasting-parties/:partyId/{end,approved,rejected}`, `GET /api/admin/tasting-parties/:partyId/status`. Preserve casual creation, participant links, invite and recovery, entry selection and blind numbering, word/bar comparison, reminders of outstanding responses, independent close/approve/reject, preview and presentation. Cover filtering empties, no eligible entry, zero/few responses, duplicate or stale changes, hidden details, closed/error states and unpublished data.
- `GET /admin/tasting-parties/:partyId/judging/{exclude/:evaluation,restore/:evaluation,sheet/:evaluation,print}`. `POST /admin/tasting-parties/:partyId/judging/{score,control}`. Preserve host score, stage/un-stage sheets, close, versioned atomic publish/reject, reopen, pre-publication one-tap restore and post-publication exclusion/restore preview, independent Story publish/unpublish and print privacy. Cover zero sheets, limited personal-only results, threshold for group aggregates/Story, late approvals, stale moderation preview, inactive/invalid entries, Mystery and pre-reveal guards. Live discussion follows the deferred release.
- `GET /admin/tap-wars` and `GET /api/admin/tap-wars`. `POST /admin/tap-wars/{start,:id/resume,:id/stop,:id/mystery,:id/dismiss}`. Preserve candidate taps, live rankings/votes, Mystery and manual controls. Cover no eligible pair, no active/history results, invalid dates or participants, already active/conflicting state and dismissal.
- Guest printing at `GET /party/:code/print` and the host's two print pages belong to PR 4.7.

### PR 4.5 · Display Studio

**Implemented.** `/admin/display`, `/admin/display/shared` and `/admin/display/this-display` keep their addresses, sections and links, and read JSON views under `/api/admin/display/*`. The look, the Tap cards and the bottom line save themselves, each with its own revision. A save of Units on System makes an open Default theme form stale, and the other way round. The old form addresses still answer pages from before the update.

- New: the preview is the guest dashboard at phone, tablet or TV size, on Default theme and This display, and **Tap order** (schema 11) moves the Taps on it.
- Owner-approved changes:
  - The console uses Admin's own palette and font again. Since PR 3 it had followed the public theme.
  - The menu opens `/admin/display`. `/admin/sections/display` leads there.
  - The heading **Display** is now **Display Studio**.
  - This display no longer recolors the Admin page. Its preview shows the choice instead.
  - The preview takes the place of the one sample Tap card, which it still shows when no Tap is on display.
- Owner-approved drops:
  - These pages without JavaScript, and the Save buttons that served them.
  - What was typed in a refused form post of an older page. The new forms keep it.
- Corrected here: a browser that refuses storage said that a choice was "applied for this visit", but it changed only the Admin page. It now says that the display still uses the default theme.
- `POST /admin/system/units` stays with System (PR 4.6). Its save is registered in `src/features/web/admin/display.ts`.
- Coverage lives in [Display Studio](../test/e2e/admin-display.spec.ts) and [live saves](../test/e2e/live-save-settings.spec.ts) browser tests, with [Tap order](../test/tap-display-order.test.ts), [live saves](../test/admin-live-save-settings-web.test.ts) and [System](../test/system-web.test.ts) server tests.

### PR 4.6 · Hardware & Settings and Sandbox

**Implemented.** Every page, address, query parameter, bookmark and `/admin/integrations` redirect in the lists below is served by the Preact console. It reads JSON views and saves through JSON actions beside them. Most form posts of older pages still work, and a refused one leads to the new page with the reason in its address. The [others](#qc-old-pages-and-accepted-differences) need a reload first.

- Hardware & Settings opens into Connections, Equipment, System and Activity log. Sandbox opens the simulator. The pages are named **System**, **Activity log** and **Simulation**.
- New in Connections: the **Live Payload Inspector** (the last message's fields with type, number and time, a click to map one, and the outbound preview), one **Test connection** button, and **Taps that use it**, where the device that decides the level, the temperature and the pours of each Tap is chosen with the Tap page's own save.
- A new key is shown once and is in no stored reply, address, log or Activity entry. After a lost reply a retry makes no second key and says to replace the first. Create, rotate, remove, retry and Test act once after a timeout.
- Secrets and PINs are never returned, and never kept as drafts across a lock. Another scheme, host or port discards the stored ones and asks again.
- New: default values, tasting defaults, guest access, retention, a destination's settings and Brewfather's account answer `409` when they changed meanwhile. Wrong current PINs count toward the sign-in limit.
- Owner-approved drops:
  - These pages without JavaScript, and the Save buttons that served them.
  - The **Preview** buttons of Mapping and Message format. The preview follows what is typed.
  - The Sandbox page of links. It is the simulator now.
  - What was typed in a refused form post of an older page. The new forms keep it, except secrets and PINs.
- Corrected here: Equipment never had filters, and the Activity log never had a time range. It has a category filter and paging, which were moved. A last message was never shown raw: text values are not kept. The menu no longer collapses on a wide screen, which it did only on the Eta pages.
- Coverage lives in [Connections](../test/e2e/admin-connections.spec.ts), [its pages](../test/e2e/connections.spec.ts), [outputs](../test/e2e/connection-outputs.spec.ts), [JSON webhooks](../test/e2e/json-webhook.spec.ts), [JSON addresses](../test/e2e/json-polling.spec.ts), [Home Assistant](../test/e2e/home-assistant-sensors.spec.ts), [MQTT](../test/e2e/mqtt.spec.ts), [Equipment](../test/e2e/equipment.spec.ts), [live saves](../test/e2e/live-save-settings.spec.ts), [Simulation](../test/e2e/simulation.spec.ts) and [Hardware & Settings](../test/e2e/admin-hardware.spec.ts) browser tests, with the server tests that read the JSON views.

- `GET /admin/connections`, `/new`, `/new/:kind`, `/:id` under that prefix. `POST /admin/connections/new/{home-assistant,mqtt,webhook,discord,json-polling,scale,json-webhook,read-key,maintenance-key}`. Preserve saved connector filters and kind chooser, inbound/outbound direction and setup, disabled/required states, credential create handoff and unavailable connector kinds. Cover no connections/no filter matches, missing connector, duplicate/invalid configuration, and degraded security.
- `POST /admin/connections/:id/{test,polling,scope,settings,endpoint,headers,enabled,required,token,token/remove,header-secret,header-secret/remove,remove,rotate}`, `POST /admin/connections/:id/deliveries/:deliveryId/{retry,dismiss}`. Preserve Test output, intervals, selected events/taps, endpoints and origin-scoped secrets, static and secret headers, rotation/revocation, retry/dismiss, status and history. Cover never tried, disabled, not connected, blocked/pending/failed/delivered, redaction, invalid header, no history, unavailable or changed endpoint and removal blockers.
- `GET /admin/connections/:id/{mapping,mapping.json,filter,format,live-state}`. `POST /admin/connections/:id/{mapping,mapping/preview,mapping/find,mapping/load,filter,format,format/preview,live-state}`. Preserve the last message's fields, bounded discovery/listen, JSON/HA/MQTT channel bindings, per-field scale/offset/units, tap/equipment targets, portable mapping JSON, filters/templates, live-state cadence and target selection. Cover empty payload/mapping/preview, field not found, unsupported mapping, invalid filter/template, conflicts and SSRF/credential feedback.
- `POST /admin/connections/brewfather/{account,discovery-statuses,sync,remove-key}`. Preserve key setup/removal, account and discovery defaults, candidate sync/health/empty/no key, failed sync and degraded credentials. Link to Beverages for import (PR 4.3).
- Preserve redirects for `GET /admin/integrations`, its `telemetry`, `outbound`, `brewfather`, `telemetry/new`, `outbound/new`, `telemetry-sources/:id`, `outbound/:id` suffixes. Map legacy deep links to their unified connector or equivalent creation page.
- `GET /admin/equipment`, `/admin/equipment/{new,:id}`, `POST /admin/equipment/{create,:id/update,:id/limits/:metric,:id/warnings/:incidentId/acknowledge,:id/remove}`. Preserve the list, type/name, readings and input mapping, thresholds and incident handoff, acknowledgements and removal. Cover no equipment/readings, stale/missing targets, unavailable diagnostics and blocked removal.
- `GET /admin/system`, `POST /admin/system/{calculation,tasting,guest-retention,units,session-policy,pin}`. Preserve default final gravity/serving size, recipe/style guidance, guest retention, shared units/temperature/time zone, session TTL, PIN change/session invalidation and platform/degraded status. Cover invalid settings, a wrong current PIN, incompatible timeouts, changed records and unavailable storage/configuration.
- `GET /admin/logs`, `/admin/logs/{sessions,retention}`, `POST /admin/logs/{sessions/:id/revoke,retention}`. Preserve the category filter, pagination, redaction, active/current session markers and revoke, activity/raw/receipt/reconnect/hourly/daily/outbox retention. Cover no activity or matching results, no remote sessions, expired session, invalid or incompatible settings and storage unavailable.
- `GET /admin/simulator`, `GET /api/admin/simulation`, `POST /admin/simulation/{enable,disable,reset,pour,sensor,load,noise}`. Preserve entry/exit and workspace banner, reset confirmation, sample pours, sensor load/noise/status, live and named output previews, disabled Simulation and no live sample, reset error. A Sandbox action never affects Live data or sends real deliveries.
- Existing Admin JSON for connection-capable telemetry sources, global telemetry settings/arbitration/retention, signal mappings, equipment-facing health and maintenance settings feeds these views and remains a migration dependency. PR 1 defines the additive integration changes.

### PR 4.7 · Guest forms, print and the not-found page

**Implemented.** Guests' tasting and judging pages, the three print addresses and the not-found page no longer use Eta or an old script. Their addresses, print options, cookies and limits stay. The form posts of guest pages from before the update still work until PR 5.

- Casual answers, scoresheets, **Switch participant**, recovery links and recovery take JSON at the same addresses and answer with the next page. A refusal names the field and leaves the guest's text in place.
- Drafts and the judge profile keep their keys and shapes under `tapboard-judging:` on the device, so a draft from before the update is still there. `client/shared/drafts.ts` holds the one copy of that code for guests and hosts.
- `GET /party/:code/print`, `GET /admin/tastings/solo/:id/print` and `GET /admin/tasting-parties/:partyId/judging/print` draw one Preact print sheet. Email and BJCP ID are sent only when the address asks for them.
- Owner-approved changes:
  - **Insights** and `/admin/sections/insights` are hidden until `v3.4.0`.
  - A print address that the guest can't open shows a page with status 404 instead of raw JSON.
  - The not-found page has no script.
- Owner-approved drop: the guests' live discussion script, which no page had used since PR 2. Live discussion returns in `v3.1.0`.
- Corrected here: a recovery link's secret leaves the address before any other code runs. "Unanswered" no longer breaks inside the word on a phone. A Retention value out of range is shown beside its field again. An unexpected error in Admin names its entry in the log again. The message after a Tap Wars vote fades again.
- Coverage lives in [guest judging](../test/e2e/guest-judging.spec.ts), [guest tasting](../test/e2e/guest-tasting.spec.ts) and [public shell](../test/e2e/public-shell.spec.ts) browser tests, with [guest forms](../test/guest-forms.test.ts) and [print](../test/judging-print.test.ts) server tests.

### QC: old pages and accepted differences

An Admin page from `v1.2.0` that is still open after the update can't send these forms. Nothing is half-saved, and a reload fixes it. PR 5 deletes the other form posts too.

- 18 addresses are gone:
  - `POST /admin/tastings/solo/start/sheet` and `POST /admin/system/pin`
  - `POST /admin/connections/new/{scale,json-webhook,read-key,maintenance-key}`
  - `POST /admin/connections/:id/{rotate,mapping/find,mapping/load}`
  - `POST /admin/simulation/{enable,disable,reset,pour,sensor,load,noise}`
  - `POST /admin/connections/:id/{mapping/preview,format/preview}`, whose buttons were dropped in PR 4.6
- 9 addresses refuse the old page, because they ask for the record's revision in `updatedAt`:
  - `POST /admin/connections/:id/{filter,format,live-state,mapping,polling,scope}`
  - `POST /admin/beverages/:id/{tasting-style,delete,unlink}`

New with the QC: a changed Brewfather account, removing its key, and importing a recipe file answer `409` when the record changed meanwhile. So does a Tap's form after its keg was swapped, moved, taken off or kicked, its level was reset, or its display settings were reset.

Owner-approved differences:

- The switches on a Tap's **Public card** have no Undo. The same switch, or **Reset**, takes a change back.
- A dashboard that rotates its pages has **Previous** and **Next**.
- Three texts for guests are new: **Refresh this page**, **Return to your evaluation** and **Return to my evaluation**.
- The sign-in page has no "Admin" line above its title.

## Template inventory

All files below are, or were until their PR deleted them, under `views/admin/` with the `.eta` suffix. Grouped routes retain the controls and state branches of every listed template, including shared partials invoked by that template. The source inventories below help reviewers find the underlying field validation and state logic.

| PR        | Template                        | Controls and states to carry over                                                                  |
| --------- | ------------------------------- | -------------------------------------------------------------------------------------------------- |
| 4.1       | `overview`                      | Counts, attention links and filters, empty tap list, no warning or health data                     |
| 4.1       | `login`                         | PIN, return path, invalid, locked and expired flows via PR 2 and PR 3                              |
| 4.1       | `error`                         | Safe error details, actionable back/refresh path and diagnostic reference                          |
| 4.1       | `not-found`                     | Auth-aware 404 and recovery navigation                                                             |
| 4.2       | `taps`                          | Active/retired and unassigned filters, order, previews and no results                              |
| 4.2       | `tap-new`                       | Number, identity, initial defaults and invalid/duplicate fields                                    |
| 4.2       | `tap-detail`                    | Card, identity, inventory, authority, tuning, warnings, history, maintenance and deletion branches |
| 4.2       | `tap-scale`                     | Scale selection, live usability, check steps, correction and finish                                |
| 4.2       | `tap-swap`                      | Fill choice, placement and active fill movement or no eligible keg                                 |
| 4.2 / 4.3 | `tag`                           | Tap/keg action lists, unassigned/missing tag, line and keg cleaned, login/guest redirects          |
| 4.3       | `beverages`                     | Search, source, style/sort, Brewfather candidates and zero matches                                 |
| 4.3       | `beverage-new`                  | Custom facts and optional recipe data with validation                                              |
| 4.3       | `beverage-from-file`            | Upload, recipe metadata/selection, duplicate or bad format                                         |
| 4.3       | `beverage-detail`               | Facts, usage and empty kegs, presentation, recipe/flavor, tasting history and deletion impact      |
| 4.3       | `calibration`                   | Matched and unmatched examples, no eligible observations                                           |
| 4.3       | `keg-room`                      | Filled-keg stages, filters, list order and empty stages                                            |
| 4.3       | `keg-room-fill`                 | Create/edit assignment, stage, Mystery, featured, history and kick/drop blockers                   |
| 4.3       | `keg-room-kegs`                 | Keg search and filters, availability and empty inventory                                           |
| 4.3       | `keg-room-keg-new`              | Identity, usable capacity and empty weight with validation                                         |
| 4.3       | `keg-room-keg-detail`           | Keg facts, NFC, history, status, maintenance, weight and delete blockers                           |
| 4.3       | `keg-weigh`                     | Live/manual weight input, freshness and confirmation, invalid reading                              |
| 4.3       | `taste`                         | Guided or blind entry, scales, style, words, notes, visibility and prefill                         |
| 4.3       | `tasting-conflict`              | Changed base revision and safe retry/reopen                                                        |
| 4.3       | `tasting-saved`                 | Saved/removed acknowledgement and return                                                           |
| 4.4       | `activities`                    | Start single/group evaluation, active/solo/history filters and empties                             |
| 4.4       | `judging-setup`                 | Edition, style, entry metadata, required declarations and invalid choices                          |
| 4.4       | `judging-sheet`                 | Judge profile, rubric, per-section fields and scores, total, conflict and print                    |
| 4.4       | `judging-presentation`          | Published and personal-only results, filtered score visibility and print                           |
| 4.4       | `judging-exclusion`             | Moderation preview, exclusion/restore impact, version and revised Story state                      |
| 4.4       | `party-judge-sheet`             | Selected approved/staged/excluded sheet and safe printing                                          |
| 4.4       | `party-judging`                 | Host sheet, close/override, review, staging, reopen, moderation, publish/reject and versioning     |
| 4.4       | `tasting-parties`               | Create/filter, beverage/entry/session type and zero matches                                        |
| 4.4       | `tasting-party`                 | Codes and links, guest progress, casual comparison, moderation and publication                     |
| 4.4       | `tasting-party-presentation`    | Presentation, aggregate visibility, result/no-result branches                                      |
| 4.4       | `tap-wars`                      | Start/resume/end/dismiss, standings, history and Mystery                                           |
| 4.5       | `display`                       | Shared/local entry points and preview guidance                                                     |
| 4.5       | `display-shared`                | Shared appearance, layout, tap metrics and bottom line, revision/inline errors                     |
| 4.5       | `display-this-display`          | Local overrides and defaults, reset and unavailable browser preferences                            |
| 4.6       | `connections`                   | Filters, status, linked targets and no configured/matching connections                             |
| 4.6       | `connections-new`               | Direction/kind picker and available kinds                                                          |
| 4.6       | `connections-new-kind`          | Transport-specific fields, secrets, mapping handoff and create errors                              |
| 4.6       | `connection`                    | Settings, usage/authority, toggles, Test, removal, unavailable state                               |
| 4.6       | `connection-brewfather`         | Brewfather sync status and candidate handoff                                                       |
| 4.6       | `connection-brewfather-account` | Account/key, discoveries, sync, missing/degraded credential                                        |
| 4.6       | `connection-destination`        | Output endpoint, scope, headers, token/secret operations and delivery settings                     |
| 4.6       | `connection-filter`             | Event rules, matching values, templates and invalid fields                                         |
| 4.6       | `connection-format`             | Custom JSON and starting templates, preview output and validation                                  |
| 4.6       | `connection-history`            | Tests, sends, retries, dismissal, no history and status reasons                                    |
| 4.6       | `connection-latest`             | Latest received fields/readings, no reading, error and discovery links                             |
| 4.6       | `connection-live-state`         | Enablement, scope, timing and redacted state, validation                                           |
| 4.6       | `connection-maintenance-key`    | Scope, rotation, key state and account boundaries                                                  |
| 4.6       | `connection-mapping`            | Preview/find/import, mapping rows, units, bindings, empty data and field errors                    |
| 4.6       | `connection-polling`            | Poll target, headers, interval and failed/disabled polling                                         |
| 4.6       | `connection-read-key`           | Read scopes, allowed targets, Mystery access and key rotation                                      |
| 4.6       | `connection-scale`              | Scale/source settings, live status, key/usage and no input                                         |
| 4.6       | `connection-webhook`            | Source address, key lifecycle, last input, mappings and absent input                               |
| 4.6       | `machine-key`                   | Reveal-once create/rotate handoff and return                                                       |
| 4.6       | `equipment`                     | Status, current readings and empty inventory                                                       |
| 4.6       | `equipment-new`                 | Identity/type and validation                                                                       |
| 4.6       | `equipment-detail`              | Input bindings, reading freshness, thresholds, incidents, ack and delete                           |
| 4.6       | `system`                        | Operational status, measurement, tasting, security and session settings                            |
| 4.6       | `logs`                          | Audit filtering, paging, unavailable and empty results                                             |
| 4.6       | `logs-sessions`                 | Session list, current markers, revoke, expired and empty sessions                                  |
| 4.6       | `logs-retention`                | All retention controls, field errors and dependency limits                                         |
| 4.6       | `simulator`                     | Isolation, workspace transitions, sample sensors/pours/noise, stale and empty previews             |

## Admin handler inventory

All names below are under `src/features/web/admin/` with the `.ts` extension. Shared helpers are listed with their primary owner. Their HTTP, privacy and presentation behavior follows the calling section as it migrates.

| PR  | Handlers and helpers                                                                                                                                                                                                                |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 4.1 | `overview`, `context`, `forms`, `http`, `layout`, `list-query`, `not-found`, `presentation`                                                                                                                                         |
| 4.2 | `taps`, `tap-detail`, `tap-presentation`, `tap-sensors`, `scales`, `detector-presentation`, `health-presentation`, `tags`, `tag-address`                                                                                            |
| 4.3 | `beverages`, `beverage-detail`, `beverage-presentation`, `keg-room`, `tastings`, `flavor-notes`, `flavor-reasons`, `presentation-overrides`, `kegs`, `views`                                                                        |
| 4.4 | `activities`, `judging`, `mystery-taps`, `party-judging`, `party-lists`, `tasting-parties`, `tap-wars`                                                                                                                              |
| 4.5 | `display`, `display-options`                                                                                                                                                                                                        |
| 4.6 | `activity-sentences`, `blockers`, `connection-mapping`, `connection-outputs`, `connection-presentation`, `connection-read-key`, `connection-sentences`, `connection-targets`, `connections`, `equipment`, `logs`, `system`, `units` |

Adjacent entry points are `src/features/web/authentication-routes.ts`, `src/features/web/routes.ts`, `src/features/web/judging-party-routes.ts`, `src/features/simulation/routes.ts` and the feature JSON route modules listed above.
