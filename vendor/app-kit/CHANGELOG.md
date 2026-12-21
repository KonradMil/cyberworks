# Changelog

All notable changes of `@mikroapps/app-kit`. Semantic versioning: a vendored app pins a minimum with
`appKit.minVersion`; an incompatible API change bumps the minor version while 0.x.

## 0.6.0 – 2026-12-21

SMS through SmsWorks, billed in one place (Sesja C §3). Additive – 0.5.x call sites compile unchanged; `ADOPTING.md`
"0.5 → 0.6".

### Added
- `@mikroapps/app-kit/platform/smsworks`:
  - `createSmsWorksClient({ portal })` → `send({ organizationId, to, text, idempotencyKey, confidential?,
    stripDiacritics?, causation? })` over `PortalClient.callAction("smsworks", "smsworks.message.send", …)`
    (company-level token, scope `smsworks:messages:write` only, `Idempotency-Key`, `Mikroapps-Causation` one level
    deeper than the given causation). Result `SmsWorksSendResult`:
    - `queued` (`messageId`) – 200 with the message;
    - `unavailable` (`reason`) – SmsWorks certainly did not take it: not in the catalogue (`not_enabled`), no scope
      in `requires` (`no_scope`), token refused (`invalid_target`, …), 401, 403, 404 (no action), and a 422 naming
      `/confidential` (`confidential_unsupported`: an SmsWorks older than the flag) – the ONLY outcome that may fall
      back to direct sending;
    - `refused` (`reason`, `message` = SmsWorks' `userMessage` when given) – final: 409 `conflict` with
      `details.reason` (`budget_exceeded`) or without (`limit_exceeded`), 409 `idempotency_conflict`, 422 at `/to`
      (`invalid_recipient`) / `/text` (`invalid_text`) / other (`validation_failed`), 400, causation deeper than 8;
    - `retry` (`reason`, `retryAfterMs?`) – 429, 5xx, 409 `idempotency_in_progress`, transport / timeout, token
      endpoint 429 / 5xx, an unexpected answer: retry with the SAME key, never switch to direct sending.
    `confidential` is sent only when true. The client never logs and never copies the text into a result.
  - `smsTransport(env = process.env)` – `SMS_TRANSPORT` = `smsworks` | `direct`; default and anything else `direct`.
  - `SMSWORKS_APP`, `SMSWORKS_SEND_ACTION`, `SMSWORKS_WRITE_SCOPE`, `SMS_TRANSPORT_ENV`; the pure mappers
    `smsWorksSendInput`, `mapSmsWorksAnswer`, `mapSmsWorksError`.
- `@mikroapps/app-kit/testing`: `createFakeSmsWorks({ apiBase?, outcome? })` – a `FakeApp` serving
  `smsworks.message.send` with SmsWorks' strict input schema and idempotency (replay, `idempotency_conflict`; 429 /
  5xx / 403 not stored); `outcome` (`queued`, `refused` / `limit_exceeded`, `budget_exceeded`, `invalid_recipient`,
  `invalid_text`, `rate_limited`, `server_error`, `not_enabled`, `no_confidential`), one-off `next`, `messages`.
- Fake portal: `FakeApp.enabled = false` – the app leaves the catalogue, the token endpoint answers
  `400 invalid_target` for it, and requests with an earlier token get `403 organization_unavailable`.

## 0.5.1 – 2026-12-17

### Fixed
- Platform actions (`executeAction`, used by `createPlatformApi().handleAction`) read the body with
  `req.arrayBuffer()` and only checked `Content-Length`, so a chunked request of any size was buffered after token
  verification. The body is now read with `readBodyCapped`; an oversized body still answers 400 `invalid_request`
  (contract §3).

## 0.5.0 – 2026-12-17

Shared request hardening from the 2026-12-17 code-quality audit of all mikroapps apps (the same two bugs were
re-implemented in many repos). Additive – 0.4.0 call sites compile unchanged; `ADOPTING.md` "0.4 → 0.5".

### Added
- `@mikroapps/app-kit/platform/request`:
  - `clientIp(req)` / `clientIpFrom(headers)` – the client address behind `TRUSTED_PROXY_HOPS` proxies (default 1),
    taken from the RIGHT of `X-Forwarded-For`; the left-most entry is client-controlled and must never feed a rate
    limit. Falls back to `X-Real-IP`, then `"unknown"` / null. `trustedProxyHops(env)`.
  - `readBodyCapped(req, maxBytes)` → `Uint8Array | null`, `readTextCapped`, `readFormDataCapped` – refuse a declared
    `Content-Length` above the cap without reading and cancel the stream once the bytes read exceed it (chunked
    requests have no `Content-Length`). Null = too large → answer 413.
- Scripts `test:unit` (no Postgres needed) and `test:db`; `vitest.config.ts` splits the suite into the projects
  `unit` and `db` by whether a file uses `test/support/db`. `pnpm test` runs both and fails loudly without Postgres.

### Fixed
- `webhookRoute` read the portal webhook with `req.text()` before `receive` checked `MAX_WEBHOOK_BODY_BYTES`, so a
  chunked request of any size was buffered in memory first. It now reads with `readTextCapped` and answers 413
  `too_large` without calling the inbox. Every app that uses `webhookRoute` gets the fix by re-vendoring.

## 0.4.0 – 2026-12-14

Billable usage with company budgets (portal contract §5a.3, integration guide §16.4). Additive – 0.3.0 call sites
compile unchanged; `ADOPTING.md` "0.3 → 0.4".

### Added
- `PortalClient.consumeUsage({ organizationId, metric, count, key, force? })` (`POST /usage/consume`): `200`
  `allowed` | `duplicate` → `{ status, spentGrosze, budgetGrosze, state }`; and `PortalClient.releaseUsage({
  organizationId, key })` (`POST /usage/release`) → `{ status: "released" | "already_released" | "not_found" }`.
  Types `ConsumeUsageInput`, `ConsumeUsageResult`.
- `PortalError` codes `budget_exceeded` (402; getters `scope` – `"total"` or the metric key – and `retryAt`, ISO or
  null) and `not_billable` (422 `not_billable`; any other 422 stays `validation_failed`). A 402 without
  `budget_exceeded` is `invalid_response`; 409 `idempotency_conflict` is `conflict`; transport / timeout / 429 / 5xx
  stay the retryable `unreachable`.
- Fake portal: `POST /usage/consume` and `/usage/release` with the portal's rules (atomic budget check, idempotent
  `key`, replayed refusal → 402 again, `force` turning a refusal into one count, release only in the current UTC
  month); options/state `usagePrices`, `usageBudgets` (`total` default 100000 grosze, per-metric budgets),
  `usageSpent`, `usageConsumptions`; `resetFakePortal` clears them.

## 0.3.0 – 2026-12-06

Requests from the first three adopters (KanbanWorks, TableWorks, SignWorks) and the portal. Backward compatible with
0.2.0 call sites; `ADOPTING.md` "0.2 → 0.3" lists the shims each app can delete.

### Added
- `PlatformCallError` carries the token endpoint's `status` / `error` and `retryable`; `callAction` rethrows
  `PlatformCallError` / `AppApiError` as they are (a `no_scope` is no longer retried as `transport`).
- Per-action manifest schema hooks: `ActionDef.annotateInput(schema)`, `SchemaDocs.postProcess(name, schema)` (zod
  shares nodes between properties – annotate the generated JSON Schema instead).
- `ActionDef.refuseUnknownProperties` / `createPlatformApi({ refuseUnknownProperties })`: keys a schema dropped are
  422 at their own path; the manifest input says `additionalProperties: false` at every depth.
- `ActionDef.result` (resource of the returned object when it differs from the name's middle segment); no resource
  check for `returnsObject: false`.
- `createPlatformApi(…).authenticate(req, kind)` for an app's own routes.
- `createWebhookInbox({ onTooDeep })`.
- `portal.listObjects` / `listObjects` (filtered, capped reads); the panels service uses it.
- Telemetry: `automationName(principal)` and `summary(info)` with the validated input.
- Automations: subpaths `platform/automations/policy` and the client-safe `platform/automations/presets`;
  `buttonResourceHint`; `userMessages.readForbidden` / `buttonForbidden`; `ButtonOptions` exported;
  `host.ruleName`, `ruleIdOfSubject`; `lastRun.outcome: "running"`.
- `platform/extension-api`: saved views and panels as resources + actions under the extensions scopes, with stores
  and default tables.
- Fake portal: catalogue events and action shapes, objects / records with per-person visibility, membership and
  credential checks at the token endpoint, `onAction` / `calls` (Idempotency-Key, causation), `timeout` mode,
  request headers, `failTokenNext`.
- Consumer example: an own route under `authenticate`.

### Changed
- `zodDetails` looks up `texts.validation.custom[message]` for every issue code.
- Extension texts (`appForbidden`) overridable through `texts`.
- `automation.delete` declares `returnsObject: false`.
- Manifest action schema limit 32 KiB → 64 KiB (portal change).
- `platformUsageTable` / `platformAuditOutboxTable` declare the due index / state check of their SQL helpers.
- `docs/script-step.md`: exact rendering of `ctx.log` values.

## 0.2.0 – 2026-12-06

Sources: the five apps' WORKING TREES at the end of the platform round (contract with §2 on-behalf tokens, §3.5
read-effect actions and the schedule / button causation rule, §3.7–3.9, §4 hints / `usageMetrics`, §5a.2–5a.5).

### Added
- `json-schema`: the one JSON-Schema-subset validator / form description (Bookworks + TableWorks navigation +
  KanbanWorks ordering / deep hints, placeholder grammar as a parameter) and FormWorks' keys-from / values-from hints.
- Extension cores re-synced from Bookworks: schedule and button triggers (`automations/schedule.ts`), nullable-object
  descent, `InvokeResult.stop`, environment `selectable` / `triggerKinds` / `roles`; custom-field online settings.
- `platform/extensions`: §3.9 building-tool rights; actions `configuration: true` (app principals refused centrally).
- `platform/resources`: `alsoReadableWith`, `reduceObject` (omission rule), automations overview schema with
  `nextRun`, custom-field definition schema.
- `platform/actions`: `onActionSucceeded` hook, `setSubject`, `details[].allowed` for enum values;
  `createPlatformApi({ onRequest, onActionSucceeded, usageMetrics })`.
- `platform/events`: webhook intake – `verifySignature` / `signWebhook` (§11.3) and `createWebhookInbox` (store once,
  dispatch with causation, lifecycle handler, stuck / cleanup); `causationAfter`, `chainForRun`.
- `platform/manifest`: the portal's current rules (`usageMetrics`, `x-*:tools:*` in `requires`, hint lint).
- `platform/portal`: connectors, catalogue `kind` / `usageMetrics`, `reportUsage`, `postAudit`.
- `platform/usage` (§16) and `platform/audit` (§17): transactional counters / recorder, reporter / sender, tables.
- `platform/telemetry`: `{app}.api_requests` per API request, an audit entry per successful write action.
- `platform/automations`: the automation server side of Bookworks / SignWorks / FormWorks (enqueue, runner, schedules,
  buttons, built-ins `mikroapps.link.*`, built-in step registry, invoke, presets, messages, resources, actions,
  repository) over the apps' existing tables; `policy` for apps with their own engine; script-step integration
  (per-company kill switch, caps, logs, owner-only code, `{app}.script_runs`).
- `automations/script` (separate contribution): the sandboxed script step – see `docs/script-step.md`.
- `platform/links`: cleanup queue job (`createLinkCleanupJob`, trigger SQL), `resolveOwn`, `searchLimiter`, `onChange`;
  `platform/panels`: panels server service and editor data.
- `testing`: fake portal `POST /usage` and `POST /audit`, connectors.
- `docs/` is now part of the vendored copy.

### Changed
- `suggest.closest` is case-insensitive; `asObjectSchema` returns null for arrays.
- Kit package peers: `quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync` (exactly 0.32.0, optional –
  only for apps that enable scripts).

### Still per app
- TableWorks' link mirroring / sync and the KanbanWorks / TableWorks automation engines; each app's domain resources,
  actions, environment contents, access rules, panel storage and UI markup.

## 0.1.0 – 2026-12-06

First release: extracted from the five apps' `server/platform` copies (Bookworks `889f0e7` as the reference,
KanbanWorks / TableWorks / SignWorks / FormWorks worktrees `platform-api-v1`).

### Added
- `platform/*`: token verification, principal helpers, HTTP conventions, refs, listing (incl. repeatable filters),
  limiter, manifest types / builder / portal validation, resources, actions pipeline with idempotency stores over
  any table layout, event catalogue / emitter / outbox sender, unified portal client (catalogue, links incl. batch
  and `other=`, app → app tokens, search / resolve / get / get-many / callAction), headless link service, generic
  handlers (`createPlatformApi`, `dispatch`), env config, drizzle helpers, overridable Polish texts, cross-graph
  branding and singletons.
- `testing`: real-token test kit and an in-memory fake portal.
- Extension cores from Bookworks `889f0e7`: `automations` (+ TableWorks' schema navigation helpers), `views`,
  `panels`, `custom-fields`, `suggest`.
- `bin/app-kit.mjs`: `sync`, `check`, `files`, `version`.

### Not yet included (planned for 0.2.0)
- Bookworks' uncommitted extension work in progress at extraction time (`automations/schedule.ts` – schedule and
  button triggers; `custom-fields/online.ts`); Bookworks adopts after it lands here.
- Link registry sync machinery (TableWorks' link outbox / audit / adopt; KanbanWorks' deleted-card cleanup).
- Automation runner / enqueue (domain storage in every app; the pure engine is included).
- Shared React components (see README "UI").
