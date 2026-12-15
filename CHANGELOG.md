# Changelog

## 0.8.0

- **Breaking**: Remove all third-party integration, ad identifier, ad consent / IAB TCF, general attribution, Play Install Referrer, and provider push-forwarding guidance from the iOS, Android, Flutter, React Native, paywall, remote config, and workspace skills, and remove retired integration fields from subscriber read tools.
- Preserve Apple Ads / Apple Search Ads tools and guidance, core payment/entitlement/catalog/experiment workflows, custom attributes, and refund consent.

## 0.7.0

- **Apple Ads campaign and ad group deletes need `workspace:delete`, a preview
  and a typed-back name.** Two new tools, `delete_apple_ads_campaign` and
  `delete_apple_ads_adgroup`, work like `delete_project`: `preview` reads the
  target with GETs only and returns its name, status, impact and a five-minute
  `previewToken`; `apply`, in a later turn, takes that token, an
  `idempotencyKey`, `confirmName` and the preview's `connectionName`, but no
  entity id: the token names the target. A successful apply returns the
  deleted object's before-state under `previous`. The `delete` action is gone from
  `manage_apple_ads_campaigns` and `manage_apple_ads_adgroups`. Before this, a
  connection holding `workspace:write` could delete a live campaign tree in one
  call, and Apple restores none of it.
- **An ad group-level negative keyword is sent with `adGroupId` alone.**
  Apple's NegativeKeywordCreate does not allow `campaignId` on it, and the tool
  used to tell the model to send both. `manage_apple_ads_negative_keywords`
  `create` now takes exactly one of `campaignId` or `adGroupId` and refuses
  both or neither before the API.
- **No currency input on Apple Ads writes.** The API sends every amount in the
  ad account's own currency (read from Apple). The `currency` fields and their
  `USD` defaults are removed from campaign, ad group and keyword creates and
  from `update_bid`; a campaign read no longer invents `USD` either.
- **Campaign `update` carries `startTime` and `endTime`** instead of having no
  way to move them. Neither accepts `null` any more: Apple documents an absent
  `endTime` as "no end date" and documents no null.
- Ad group `create` `endTime` no longer accepts `null` either (Apple: leave it
  out to inherit the campaign's end date), and `cpaGoal` is described as an
  amount in the account's currency like the other money fields.
- **Campaign `create` takes `supplyPlacement`** (one App Store placement,
  default Search results) in place of `supplySources`, which the API never
  passed on: every campaign landed on Search results whatever was sent.
- **Ad group `update` carries `startTime` and `endTime`.**
- **`get_apple_ads_negative_keywords` takes `level`.** With `campaignId` alone
  the API now lists the campaign-level negatives; `level: "adgroup"` lists
  every ad group-level negative in that campaign.
- **Ad group `create` no longer requires `defaultBid`.** With manual bidding it
  is still needed; in an automated-bidding (`MAX_CONVERSIONS`) campaign it is
  left out, where Apple refuses a bid of its own — before, MCP could not create
  an ad group there at all.
- **`manage_apple_ads_keywords` no longer advertises a 50-keyword batch.** The
  tool takes one keyword per `create`, and now says so.
- `manage_apple_ads_adgroups` now says that `pause` and `resume` change only the
  status, and when `defaultBid` is sent or left out (manual versus
  `MAX_CONVERSIONS` bidding). `appactor:asa` and `appactor:workspace` describe the new
  delete flow, single-id negatives, the account currency, and the member-level
  "all projects" requirement for Apple Ads.
- Requires the `appactor-final-api` Apple Ads round of 27 November 2026
  (`fix/asa-yazma`). **Deploy the API first:** an older API has no
  `/apple-ads/campaigns/delete` or `/apple-ads/adgroups/delete` route, refuses
  an ad group negative without `campaignId`, drops campaign update dates, and
  requires `defaultBid` on every ad group create.

## 0.6.2

- **Apple Ads writes are backed by the API idempotency ledger.** The four
  `manage_apple_ads_*` tools now record writes in `mcp_write_operations` (and
  appear in `get_audit_log`), replay succeeded keys without calling Apple again,
  and never blindly re-POST creates on 5xx/network errors — any second `POST`
  only happens after searching Apple Ads for recently created matching objects.
  Partial targeting-keyword batch failures (max 50/call) remain `uncertain` with
  already-created IDs recorded in error details and `get_audit_log`.
- **Shared `IdempotencyKey` schema across all write tools.** All 17 Apple Ads
  write actions now validate `idempotencyKey` with the same `IdempotencyKey`
  contract (`min(8).max(255).regex(/^[A-Za-z0-9._:-]+$/)`) used by every other
  MCP write tool and `appactor-api`.
- **In-flight `409 Conflict` retry guidance and Platform API accuracy.** Tool
  descriptions, `appactor:asa`, and `appactor:workspace` now remove the outdated
  "keeps no ledger / creates two" and v5 name-uniqueness claims, document that
  an immediate retry after MCP's 35s timeout may return `409 Conflict` while the
  first API call is still in flight (wait briefly and retry with the same
  `idempotencyKey`; retrying after 5 minutes of inactivity transitions an
  interrupted `pending` record to `uncertain` and reclaims it — never generate a
  new key), and align campaign-level negative keyword descriptions with the
  API's `campaignId` + `adGroupId IS_NULL` lookup.
- Requires `appactor-final-api` PR `#833` (`feat/faz9-9-06-asa-fixes`).
  **Deploy the API first:** an older API does not back Apple Ads writes with the
  `mcp_write_operations` ledger.

## 0.6.1

- Experiment tools and the experiment skill now explain which users count
  toward a verdict. Trial-start goals count users who started a trial.
  Other primary goals count paying users.

## 0.6.0

- **`manage_experiments` rolls a variant out to everyone.** Two new actions
  mirror the API's "roll out winner". `rollout_variant { experimentId,
  variantId, expectedUpdatedAt? }` ends the experiment and serves that variant
  to its whole audience: everyone matching its targeting plus every user it
  already assigned, whatever the traffic allocation or `newUsersOnly`.
  `clear_rollout { experimentId, expectedUpdatedAt? }` stops serving it; the
  experiment stays stopped and its results stay frozen. Rolling out another run
  of the same key replaces that run's rollout, and the summary names it from
  `supersededExperimentId`, which a text-only client would otherwise never see.
- **`create` and `update` take `whaleCapCents` and `newUsersOnly`.** The API
  already accepted `newUsersOnly`, but the strict schema here refused it;
  `whaleCapCents` is new on both sides. `whaleCapCents` (1–1,000,000,000;
  `null` is the default, $500) is editable only before the first assignment.
  `create` defaults `newUsersOnly` to `false` as the API does; `update` sends
  neither unless given, and an explicit `null` cap reaches the API as `null`
  (reset to the default).
- **The descriptions state the analysis-plan lock and how to read a result.**
  Once users are assigned, variants, weights, goals and the whale cap are
  locked (409 `EXPERIMENT_ANALYSIS_PLAN_LOCKED`); a winner ships with
  `rollout_variant`, never new weights; starting, pausing, resuming,
  stopping, rolling out and clearing a rollout need the user's confirmation;
  and a rollout is never cleared just to try `to_draft`, which still needs an
  experiment that never assigned anyone. `get_config` and `manage_experiments`
  share one rule for results: one verdict per experiment (`results.decision`,
  the same in every resultMode), the earliest verdict roughly day 14 for a
  trial-start primary goal and day 37 for any other (`earliestVerdictAt`), and
  an SRM mismatch means the results cannot be trusted.
- **`appactor:remote-config-and-experiments` follows the new model.** The
  Lifecycle section no longer says to avoid changing weights mid-flight or to
  make the winner the default by hand: winners ship with `rollout_variant`. New
  sections cover what locks at the first assignment and how to read a verdict,
  listing every decision status and reason (`rolled_out_before_result`,
  `finalized_before_result`, `guardrailStatus` `not_applicable`). "Result
  modes" no longer claims a variant can win under one mode and lose under
  another — the verdict is the same in all three. `to_draft` is described as
  it works: paused or stopped experiments that never assigned anyone.
- No response schema changes: `get_config`, `query_analytics` and every write
  result carry `data` / `result` as an open record, so the reworked experiment
  objects (lifecycle, rollout, the decision and SRM summary) pass through as
  the API sends them.
- Requires `appactor-final-api` branch `feat/faz7a-7-05-06-13` (Stage 2A
  experiments with roll out winner). **Deploy the API first:** an older API
  refuses `rollout_variant`, `clear_rollout` and `whaleCapCents` with a
  validation error.

## 0.5.5

- **`manage_packages` `update` takes `applyTokenAmountToSharedPackages`.** The
  API keeps one token amount per store product per project (plan 2-42) and
  refuses a conflicting `tokenAmount` with 409 `TOKEN_AMOUNT_CONFLICT`; its
  opt-in to write the amount to every package selling the product was refused
  here by the strict schema, so MCP could only fail. The field now passes
  through, and `appactor:paywalls-and-offerings` says when to use it.
  Requires `appactor-final-api` #754.
- **A refused write carries the API's `details`.** Tool errors dropped them, so
  a `TOKEN_AMOUNT_CONFLICT` showed one package and "N more" instead of the list
  the user has to approve.

## 0.5.4

- **A Google one-time product is imported with its type.** `discover` reports
  one as `productType: "inapp"`, since Play does not say whether the app
  consumes it. The API now refuses `inapp` on every catalog write, so the old
  "import, then classify" flow fails for these SKUs. `appactor:paywalls-and-offerings`
  and the `manage_products` description now say to set `consumable` or
  `non_consumable` on each one before `import`. They also say that its purchases
  are answered retryable (`PRODUCT_NOT_CONFIGURED`) until then. Requires
  `appactor-final-api` #672.

## 0.5.3

- **`appactor:react-native` keeps the purchase-intent listener for the app's
  lifetime.** The Events section told agents to remove every subscription on
  unmount, `onPurchaseIntent` included, so a promoted in-app purchase or a
  win-back offer tapped in the App Store could reach an app with no listener
  and never be bought. The skill now says to register that one listener once,
  at module scope in the entry file, and to call `purchaseFromIntent` from it;
  other listeners still come off on unmount. It also notes what
  `appactor-react-native` 0.2.1 holds: intents that arrive with no listener,
  for five minutes, dropped by `reset()`.

## 0.5.2

- **No bid or budget ceiling.** The API no longer refuses bids above 10 or
  daily budgets above 500; `appactor:asa` drops the paragraph that told the
  agent to stop at the guard. Requires `appactor-final-api` #574.

## 0.5.1

- **The Apple Ads tools work without a connection id.** Every `*_apple_ads_*`
  tool now takes `organizationId` (required) and an
  optional `connectionName` — the name `get_app_setup` lists under
  `connections.asa.available`, the same handle `update_app` takes. With one
  connection in the organization nothing needs naming; with several the API
  answers 400 and lists them. `connectionId` and `profile` are gone from the
  contracts: no read ever returned an id, and the profile only ever selected a
  developer's local file. Requires the API change that resolves the
  organization on these routes (`appactor-final-api`, MCP Apple Ads org
  resolution); against an older API every call still fails as 0.5.0 described.
- **`appactor:asa` says which connection answers** in a three-row table instead
  of telling the agent to ask the user for an id it could not have, and names
  the `asa.manage` account permission the API now checks on all eleven tools.

## 0.5.0

- **Skills drop the `appactor-` prefix.** Claude Code and Codex both surface a
  plugin's skills as `<plugin>:<skill>`, so `appactor-ios` loaded as
  `appactor:appactor-ios`. The nine skills are now `workspace`,
  `paywalls-and-offerings`, `remote-config-and-experiments`, `refund-saver`,
  `troubleshooting`, `ios`, `android`, `flutter` and `react-native`, and
  cross-references inside them use the namespaced form the Skill tool takes
  (`appactor:troubleshooting`). **Anything that referenced a skill by its old
  name — a project `CLAUDE.md`, a saved prompt — needs the new one**; the
  package names (`appactor-react-native`, `com.appactor:appactor-android`) are
  unchanged.
- **`asa`: a skill for the Apple Search Ads tools.** 0.4.0 shipped eleven
  `*_apple_ads_*` tools with nine lines inside `workspace`, whose description
  never mentions Apple Ads — so nothing loaded when someone asked to pause a
  campaign or read keyword spend. `appactor:asa` explains the tools as they are
  today, including two things the API does not do yet: without a
  `connectionId` every Apple Ads call fails in production (the MCP route never
  resolves the organization's connection, and no read returns an id — a
  `connectionName` selector is the intended fix), and Apple Ads writes are not
  run through the idempotency ledger.
- **The Apple Ads write tools stop promising a ledger the API does not keep.**
  `idempotencyKey` is still required, and still sent, so the ledger can be added
  on the API side without a contract change here — but the descriptions, the
  server instructions, the `idempotentHint` annotation (now `false` for the
  four `manage_apple_ads_*` tools, so a host does not auto-retry them) and the
  retry advice on an uncertain outcome now all say the same thing, from one
  constant: a re-sent `create` creates the object twice, so read the list
  before re-sending; the state-setting actions are safe to repeat. The report
  contract also says what the API does with `adGroupId` (search-term reports
  only) and `summary` (a page total).

## 0.4.0

- **Apple Ads Management and Reporting Suite.** Added 11 new MCP tools for managing Apple Search Ads directly from AI coding assistants:
  - `get_apple_ads_accounts`: List authorized Apple Ads ad accounts.
  - `get_apple_ads_apps`: List owned apps on Apple Ads with Adam IDs.
  - `get_apple_ads_reports`: Granular performance reporting (impressions, taps, spend, installs, CPT, CPA) for campaigns, ad groups, keywords, and search terms.
  - `get_apple_ads_campaigns` & `manage_apple_ads_campaigns`: Full campaign lifecycle (list, detail, create, update, pause, resume, delete) with daily budget safety guardrails.
  - `get_apple_ads_adgroups` & `manage_apple_ads_adgroups`: Full ad group lifecycle (list, detail, create, update bids, pause, resume, delete).
  - `get_apple_ads_keywords` & `manage_apple_ads_keywords`: Targeting keywords lifecycle (list, add, update bid, pause, resume, delete).
  - `get_apple_ads_negative_keywords` & `manage_apple_ads_negative_keywords`: Campaign and ad group negative keywords lifecycle.
  - All write mutations require `workspace:write` and enforce idempotency keys; read operations are strictly scoped under `workspace:read` and `analytics:read`.

## 0.3.4

- **A package can be named, and the agent can name it.** `manage_packages`
  accepts `lookupKey` on `create` and `update` (send `null` to clear it), and
  every package response carries it. The name is unique inside its offering, so
  it is how a client picks one specific package — `packageType` cannot do that
  job, since one offering can hold six `custom` token packs that all report the
  same type. The paywalls-and-offerings skill explains when to read the key and
  when to fall back to type, and that the key never sets the type: `$rc_annual`
  is just a name here, and no prefix is reserved.
- **The response schema no longer fails closed on it.** `PackageSchema` is
  `.strict()`, so the moment the API started returning `lookup_key` every
  `manage_packages` create and update would have come back as a 502
  `UPSTREAM_CONTRACT_INVALID` — telling the caller a write failed that the API
  had already committed, with a retry on the same idempotency key failing
  identically. The field is optional, so this server accepts an API deployed
  before or after the matching change (`appactor-api` #527).

## 0.3.3

- **A product's store state now reaches the agent.** `manage_products` responses
  carry `storeState` (what App Store Connect or Google Play says, in the store's
  own words) and `storeStateSyncedAt`, alongside the same fields `get_catalog`
  already returned for `view: "products"`. Importing a product into AppActor
  does not make the store sell it — Apple still has to approve it — and until
  now an agent had no way to tell an `APPROVED` product from a
  `WAITING_FOR_REVIEW` one and would report a paywall as ready. The
  paywalls-and-offerings skill explains the two fields and what the states mean.
  Both are optional in the schema, so the server accepts an API deployed before
  or after this change.

## 0.3.2

- **SDK skills teach the new offerings and experiments API.** The iOS, Android,
  Flutter, and React Native skills — and the remote-config-and-experiments
  skill — now show `offeringKey`, `getOffering(offeringKey)` / `offering(_:)`,
  `offerings["key"]`, `allOfferings`, the one-call SDK-level `getOffering`, and
  `getExperiment(key)` / `experiment(_:)`, which never returns null and carries
  typed getters with defaults. `offeringByLookupKey` / `offering(lookupKey:)`
  no longer exist in the SDKs (iOS 0.1.13, Android 2.3.15, Flutter 0.0.24,
  React Native 0.1.4), so an agent following the old skills would have written
  code that does not compile.

## 0.3.1

- **The Apple webhook no longer needs a person.** AppActor now writes the App
  Store Server Notifications URL into App Store Connect itself, for both
  Production and Sandbox, using the credential the app is already bound with — so
  an iOS app created with `create_app` arrives with the URL set. The
  `appactor-refund-saver` skill said this "cannot be done from here"; it now says
  what actually happens, including the two cases that still need a person: an app
  AppActor did not create, and an App Store Connect key whose role is Developer,
  which Apple refuses the write from.
- **`get_refund_saver` is no longer annotated read-only.** Reading it advances
  the webhook verification the answer is about — it asks Apple whether the test
  notification arrived and starts a new one if the last attempt settled without
  an answer. That writes verification state and can make Apple deliver a
  notification, so `readOnlyHint` and `idempotentHint` are now false and
  `openWorldHint` true, matching every other tool here whose path reaches a
  store. Hosts use `readOnlyHint` to skip a confirmation prompt; it has to mean
  what it says.
- **The skill now says to wait about a minute between reads.** Each read past the
  last attempt asks Apple for another test notification, and Apple takes minutes
  to start honouring a URL it was just given, so a tight polling loop spends the
  customer's rate limit and changes nothing.

## 0.3.0

- **`create_app` now requires a store credential on both platforms.** It used to
  create an iOS app unbound and warn about it; that produced apps whose product
  sync, restore history and subscription reconciliation were silently off. You
  can now name the credential (`credentialName`), so refusing costs one field
  instead of a trip to the dashboard.
- **Credentials are chosen by name.** Credential ids are redacted out of every
  MCP read, so "more than one credential exists" used to be a dead end. Names are
  unique per organization, so `credentialName: "AnimalSound ASC"` picks one
  exactly. A refusal carries the names that would have worked — except when the
  organization has none, where there is nothing to list and only a person can
  fix it.
- **New `update_app`.** Changes an app's name, bundle ID or package name, bound
  store credential, and Apple Ads connection. It is a partial update: a field you
  omit is never written. Changing the credential or bundle ID re-verifies the
  Apple connection and reports whether it actually works — adding a credential in
  AppActor only checks that the `.p8` parses, it never contacts Apple, so this is
  the first time anyone asks Apple about that specific bundle ID.
- **Apple Ads (ASA) connections can be bound from MCP.** Also by name, also on
  `update_app`, and `null` unbinds. Unlike credentials, Apple Ads names are not
  unique — if two match, the tool refuses and prints the Apple org ids rather
  than binding an app's attribution to the wrong account. `get_app_setup` now
  lists the available connections under `connections.asa`.
- **New Refund Saver tools**, `get_refund_saver` and `manage_refund_saver`, for
  what AppActor answers when Apple asks whether to refund an iOS purchase. One
  `mode` instead of the stored `enabled` + `mode` pair: with the toggle on and
  the mode left at `do_not_handle`, the settings row reads as configured and
  answers Apple nothing. iOS only.
- **New `refunds:read` and `refunds:write` scopes.** **Existing connections have
  to be approved again** before they can use the Refund Saver tools.
  `prefer_grant_full` hands customer money back and a granted refund cannot be
  reversed, so it does not arrive as a silent upgrade to `workspace:write` — and
  it additionally requires the app's name typed back.
- New `appactor-refund-saver` skill, and `appactor-workspace` rewritten around
  the credential and Apple Ads flows.

**Deploy the API first.** Both halves of this release cross the two repos, and
the constraints run in opposite directions: the new scopes have to be registered
with the authorization server before this server advertises them, or
re-authorizing any connection fails outright with `invalid_scope`; while the new
`create_app` refusal shape is rejected by *this* server's previous release. API
first makes the second one a recoverable error on one tool — a `create_app` that
needs a credential decision reports a contract error and creates nothing — for
the few minutes between the deploys. MCP first would break re-authorization
entirely, which is worse. Run `backfill-mcp-scope.ts --apply` with the API
deploy.

## 0.2.0

- `delete_project` and `delete_app`: the first deletes on the MCP surface, behind
  a two-step preview → apply flow. The preview reports what would be destroyed —
  apps, products, catalog bindings, remote configs, experiments, customer token
  balances, secret keys, subscribers, purchases, and the analytics history — and
  returns a five-minute signed token. Apply needs that token plus the name typed
  back by the user, and refuses if the target was renamed or its structure
  changed in between. Subscriber and purchase counts are shown but deliberately
  not pinned, so traffic arriving while the user reads the preview does not void
  their approval.
- A target that is already gone reports `alreadyAbsent: true` rather than
  failing. That covers a target removed elsewhere; a same-key retry of a delete
  that already succeeded replays the original result, as every other write does.
- New `workspace:delete` scope. **Existing connections have to be approved
  again** before they can use the delete tools — creating projects and apps was
  what people approved, and deleting them is a different answer. The consent
  screen shows it as its own tier rather than folding it into "View & change".
- `create_app` now binds an Apple credential to a new iOS app when the
  organization has exactly one, the way it already did for Android and Google
  Play. Unlike Android it never blocks: an iOS app works unbound, so the app is
  created and `appleConnectionWarning` explains what stays off until a
  credential is bound in the dashboard.

## 0.1.0

First public release.

- Remote MCP server at `https://mcp.appactor.com/mcp` with OAuth, covering
  workspace and app setup reads, dashboard analytics, catalog reads, subscriber
  lookup, remote config and experiment reads, the AI write history, and
  controlled writes for products, entitlements, offerings, packages, projects,
  apps, remote config, and experiments.
- Eight skills covering the Flutter, iOS, Android, and React Native SDKs, the
  catalog and paywall model, remote config and experiments, and troubleshooting.
- Consent screen scoping: a connection can be limited to chosen organizations
  and projects.
