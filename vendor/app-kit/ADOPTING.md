# Adopting @mikroapps/app-kit 0.6.0

How each app replaces its own copy of the platform module with the vendored kit. Do one app per change, keep the
app's own domain tests green, and delete the app's copies of generic tests only after the kit covers them (the kit's
test titles are the union of the five apps' – `pnpm vitest run --reporter verbose` in the kit lists them).

## 0.5 → 0.6

Additive: nothing to change at 0.5.x call sites. Only apps that send SMS (Bookworks, SignWorks, CyberWorks) act:

0. Vendor: `node <kit>/bin/app-kit.mjs sync <app-repo>` (plus `pnpm install` when the kit lives in a workspace
   package), raise `appKit.minVersion` to `0.6.0`, `node vendor/app-kit/bin/app-kit.mjs check` passes.
1. Manifest: add `"smsworks:messages:write"` (`SMSWORKS_WRITE_SCOPE`) to `requires`. Without it every send answers
   `unavailable` / `no_scope`. The portal must also have the app's new manifest (re-register / redeploy).
2. Flag: read `smsTransport()` (`SMS_TRANSPORT=smsworks` | `direct`, default `direct`; document it in
   `.env.example`). With `direct` nothing changes.
3. Send: `createSmsWorksClient({ portal })` with the process-wide `PortalClient`, then
   `sms.send({ organizationId, to, text, idempotencyKey, confidential?, causation? })` with a key stable for the
   message (e.g. `notif-<notification id>`; 1–128 of `[A-Za-z0-9_-]`). One recipient per call. Pass `causation`
   (the causation of the platform event being handled) when the SMS is a reaction to an event.
4. The rule – follow it exactly, it is what keeps a message from being sent twice or paid twice:
   - `queued` → done; keep `messageId`. SmsWorks sends and bills (the app does NOT `consumeUsage` for it).
   - `unavailable` → the ONLY outcome that may fall back to the app's own direct sending (SmsWorks not enabled for
     the company, no token / scope, an SmsWorks without the action or without `confidential`).
   - `retry` → try again later (`retryAfterMs` when given) with the SAME `idempotencyKey`; never switch to direct
     sending – SmsWorks may already have queued it, and the same key replays its answer.
   - `refused` → final (`budget_exceeded`, `limit_exceeded`, `invalid_recipient`, `invalid_text`, …): mark the
     notification failed with `reason`, show `message` (SmsWorks' Polish `userMessage` when given); never send
     another way.
5. One-time codes (SignWorks OTP): `confidential: true` – SmsWorks does not keep the text readable. An SmsWorks
   older than that flag answers 422 on `/confidential`, mapped to `unavailable` so the code goes the direct way.
6. Never log the text (the client does not); log `reason` and `messageId`.
7. Tests: `createFakeSmsWorks()` in `createFakePortal({ apps: [smsworks, …] })`; set `smsworks.outcome` (or push
   one-off outcomes to `smsworks.next`) to cover queued / refused / `rate_limited` / `server_error` /
   `not_enabled`; assert on `smsworks.messages`. Hand-written `PortalClient` doubles need only `callAction`.

## 0.4 → 0.5

Additive. Per app: `app-kit sync`, raise `appKit.minVersion` to `0.5.1` (0.5.1 also caps platform action bodies) (a lower minimum lets `check:kit` pass on a
stale copy – the audit found 0.3.0 still vendored in most apps), run the app's tests, then:

0. After `sync`, run `pnpm install` again when the kit lives in a workspace package (`sync` replaces the directory,
   including its `node_modules`). Apps coming from 0.3.0: hand-written `PortalClient` test doubles need the 0.4.0
   methods `consumeUsage` / `releaseUsage`.

1. **Client IP.** Replace every own `X-Forwarded-For` parsing with `clientIp(req)` / `clientIpFrom(await headers())`
   from `@mikroapps/app-kit/platform/request`, and delete the app's copy (`client-ip.ts`, `request.ts` …). Grep for
   `x-forwarded-for` and `split(",")[0]` – any left-most pick is the bug. Set `TRUSTED_PROXY_HOPS` only if more than
   one proxy (Railway edge) sits in front of the app; document it in `.env.example`.
   Known left-most picks (audit 2026-12-17): Bookworks `server/bookings/public-api.ts`, KanbanWorks, OfferWorks,
   OCRWorks; CyberWorks falls back to `x-real-ip` first.
2. **Body caps.** Every internet-facing route that calls `req.text()`, `req.json()`, `req.arrayBuffer()` or
   `req.formData()` reads through `readTextCapped` / `readBodyCapped` / `readFormDataCapped` with a route-specific
   limit and answers 413 on null; `JSON.parse` the text afterwards. Delete the app's own `readBodyCapped`.
   Known uncapped routes: ImportWorks upload; TableWorks `/api/app` and attachments; SalesWorks attachments and logo;
   ChatWorks chat and embeddings; the webhook routes of LinkedWorks, OfferWorks and Bookworks if they do not use
   `webhookRoute`.
3. **Tests without Postgres.** Copy the kit's two-project `vitest.config.ts` pattern (`unit` / `db`, classified by
   imports) so `pnpm test:unit` runs anywhere and CI can run `test:db` against a Postgres service.

## 0.3 → 0.4

Additive: nothing to change at 0.3.0 call sites. An app that bills operations through the portal (Bookworks: SMS
through the shared mikroapps account, metric `bookworks.sms_parts`) calls `portal.consumeUsage` BEFORE the operation
with a stable `key` (e.g. `sms:<notification id>`), does not perform it on `PortalError` `budget_exceeded` (show
`scope` / `retryAt`), alerts on `not_billable` (operator setup), retries `unreachable` (and, if the operation was then
performed anyway, reports it late with `force: true` and the same `key`), and calls `portal.releaseUsage` when an
allowed operation did not happen. App tests use the fake portal's `usagePrices` / `usageBudgets`. Bookworks carried
these as a local edit of its vendored 0.3.0 copy; re-vendoring 0.4.0 replaces that edit (`appKit.minVersion` `0.4.0`).

## 0.2 → 0.3

Status (2026-12-08): all five apps vendor 0.3.0 with `appKit.minVersion` `0.3.0`. The adoptions were done on the
apps' branches (`claude/platform-api-v1` in KanbanWorks, TableWorks, SignWorks, FormWorks; the
`claude/inter-tool-data-exchange-arch-*` branch in Bookworks) and are being merged into each app's `main` now; no
`TODO(app-kit 0.3)` shim is left on those `main` branches. The table below records what was replaced – use it for
an app branch that still predates the merge.

All 0.3.0 changes are backward compatible: sync (`app-kit sync`), raise `appKit.minVersion` to `0.3.0`, run the
app's tests, then delete the `TODO(app-kit 0.3)` shims below one by one.

| App | Shim (file:line in the worktree) | Replace with |
|---|---|---|
| KanbanWorks | `src/server/platform/portal-errors.ts:11` `tokenFailureStatus` | `PlatformCallError.status` / `.error` / `.retryable` (item 1) |
| KanbanWorks | `src/server/platform/portal-errors.ts:24` `unwrapCallError` | delete – `callAction` rethrows `PlatformCallError` / `AppApiError` as they are (2) |
| KanbanWorks | `src/server/platform/api.ts:48` `annotateManifest` wrapper | per action `annotateInput(schema)` or `SchemaDocs.postProcess(name, schema)` (3) |
| KanbanWorks | `src/server/platform/actions/execute.ts:188` `withOwnMessageKeys` | delete – put the keys in `texts.validation.custom`; they apply to every issue code (4) |
| KanbanWorks | `src/server/mikroapps/reactions.ts:211` pre-read for `too_deep` | `createWebhookInbox({ onTooDeep })` logs "skipped: loop" on the rule (5) |
| KanbanWorks | `src/test/fake-portal.ts:8` (whole file) | kit `createFakePortal` (`objects` / `visibleTo` / `records`, `onAction` + `calls`, catalogue `events` / `actions`, `organizations` / `members`, `mode: "timeout"`, `requests[].headers`, `failTokenNext`; the old global `down` mode = `failNext(503, n)`) (6) |
| KanbanWorks, TableWorks | imports of `policy` through `@mikroapps/app-kit/platform/automations` | `@mikroapps/app-kit/platform/automations/policy` (7) |
| TableWorks | `apps/web/src/server/platform/api.ts:78` `RESULT_SHIM` + `output` placeholder | `result: "table"` / `returnsObject: false` on the field / structure actions (10) |
| TableWorks | `apps/web/src/server/platform/api.ts:155` `manifest()` override (`closeObjects`) | delete (9) |
| TableWorks | `apps/web/src/server/platform/actions/handler.ts:107` `strictInput` + `droppedKeys` / `closeObjects` in `validation.ts` | `createPlatformApi({ refuseUnknownProperties: true })` (9) |
| SignWorks | `src/server/platform/telemetry.ts:123` hand-built audit entry | `createPlatformTelemetry({ automationName: (p) => p.actorName, summary: ({ name, title, input }) => actionSummary(name, title, input) })` (11) |
| SignWorks | `src/server/platform/api.ts:118` hand-written token / limiter / principal lines | `guarded(async () => { const { principal } = await platformApi().authenticate(req, "environment"); … })` (12) |
| SignWorks | `src/server/automations/presets.ts:85` client copy of `presetOf` | `@mikroapps/app-kit/platform/automations/presets` (`presetOf(TRIGGER_PRESETS, events, conditions)`, `ruleSummary`) (13) |
| SignWorks | `src/server/platform/actions/catalog.ts:94` `withButtonHint` | `host.actions({ …, buttonResourceHint: "signworks.envelope" })` (14) |
| SignWorks | `src/server/platform/actions/catalog.ts:108` read guard on test / environment | `userMessages.readForbidden` (+ `buttonForbidden`) (15) |
| SignWorks | `src/server/platform/actions/catalog.ts:110` `returnsObject: false` patch on delete | delete – built in (16) |
| SignWorks | `src/server/automations/host.ts:172` derived `ButtonOptions` | `import type { ButtonOptions }` (17) |

Also in 0.3.0:

- **Migrations (18)** – `platformUsageTable` now declares `platform_usage_due_idx` and `platformAuditOutboxTable` the
  state check, exactly as the SQL helpers create them. KanbanWorks (`src/db/migrations/0015_platform_usage_audit.sql:42`,
  hand-written state check) and SignWorks (`src/db/migrations/0004_app_kit_platform.sql:60`, hand-written due index):
  run drizzle-kit once after the sync; if it emits `CREATE INDEX` / `ADD CONSTRAINT` for objects that already exist,
  make that statement `IF NOT EXISTS` (or refresh the snapshot) – the database itself is already right.
- **Automations resource (19)** reports `lastRun.outcome: "running"` while a run is in progress – no app change.
- **Views and panels through the platform API (20)** – `@mikroapps/app-kit/platform/extension-api`:
  `createViewApi` / `createPanelApi` over a `ViewStore` / `PanelStore` (Bookworks: adapters over its repositories;
  apps without storage: `savedViewsTable` / `panelsTable` + `drizzleViewStore` / `drizzlePanelStore`). Bookworks can
  delete `server/platform/{resources,actions}/{views,panels}.ts` and the view / panel parts of `actions/formats.ts`
  (optional; not done yet – Bookworks' `main` still has its own view / panel resources and actions).
  SignWorks / FormWorks: only worth it once their panel lists read saved views.
- **Schema limit (21)** – action input / output schemas may be 64 KiB (portal change); `lintManifest` reports larger.
- **Extension texts (8)** – `mergeTexts({ extensions: { appForbidden } })`.
- **`listObjects` (23)** – `portal.listObjects(org, app, collection, filters, max)` for filtered reads of another app.

## 0. Common steps (every app)

1. **Vendor** from the kit checkout:
   - single-app repos (KanbanWorks, SignWorks): `node ~/Projects/mikroapps-app-kit/bin/app-kit.mjs sync .` →
     `vendor/app-kit`; dependency `"@mikroapps/app-kit": "link:./vendor/app-kit"`.
   - monorepos (Bookworks, TableWorks, FormWorks): add `"appKit": { "dir": "packages/app-kit", "minVersion": "0.1.0" }`
     to the ROOT `package.json`, then `node ~/Projects/mikroapps-app-kit/bin/app-kit.mjs sync .`; dependency of
     `apps/web`: `"@mikroapps/app-kit": "workspace:*"` (`packages/*` is already in `pnpm-workspace.yaml`).
   - `pnpm install`; commit the vendored directory (Railway builds from the repository contents).
2. **Check in CI / lint**: `"check:kit": "node <dir>/bin/app-kit.mjs check"` and run it from `lint` or `test`.
3. **Next**: `transpilePackages: ["@mikroapps/app-kit"]` in `next.config.ts`. **Vitest / tsx** need nothing.
   TypeScript: `moduleResolution: "Bundler"` (all five already use it).
4. **Wire** (one module, e.g. `server/platform/api.ts`): `createPlatformApi({ app, name, scopes, resources, actions,
   events, requires, subscriptions, extensionPoints, deps, createContext, createActionContext, envelopePrincipal })`.
   Keep `deps()` lazy and process-wide: `globalSingleton("<app>.platformDeps", …)`.
5. **Resources**: `ResourceDef<C>` is the shape the apps already have; change `envelope(...)` →
   `objectEnvelope(APP_KEY, appUrl, name, path, row)`, `envelopeSchema(name)` → `objectEnvelopeSchema(APP_KEY, name)`,
   `typeOf(name)` → `typeOf(APP_KEY, name)` (or `appRefs(APP_KEY).typeOf`). `search` gets a 4th argument
   (`searchFilters` values) and stays optional. `ListQuery` now always has `multi` (repeatable filters).
6. **Principal**: keep the app's `resolvePrincipal(token)` (tenant lookup + local role) but return
   `{ ...principalBase(token, tenant.id), role, …own fields }` – the kit needs `tenantId`; throw
   `new ApiProblem(organizationUnavailable())` / `new ApiProblem(noAccess())`.
7. **Actions**: `defineAction<MyActionCtx, Schema>({ resource, verb, scope, effect, title, description, input, output?,
   returnsObject?, roles?, run })`. Throw `failures.notFound() / conflict(message, userMessage) / validation(details)
   / forbidden(message, userMessage)`; return the object id, `null`, or `{ data }`. Side effects after commit:
   `ctx.afterCommit(fn)` (expose `base.afterCommit` in `createActionContext`).
8. **Events**: `defineEventCatalog(APP_KEY, EVENT_DEFS)`; one emitter per app:
   `createEventEmitter({ catalog, outbox: { table, tenantKey }, isOperational, afterInsert? })`. Keep a one-line
   wrapper with the app's old signature (`emitPlatformEvent(tdb, type, id, fields, opts)` →
   `emitter.emit(tdb.conn, tdb.tenantId, type, id, fields, opts)`) so call sites do not change.
9. **Sender** (worker): `createOutboxSender({ db, outbox, tenants, config: eventSenderConfigFromEnv() })` →
   `runLoop({ signal })`; the daily / hourly cleanup job calls `sender.cleanup()` and
   `idempotency.deleteExpired(db, new Date())`.
10. **Portal client**: `globalSingleton("<app>.portal", () => createPortalClient(portalClientConfigFromEnv(process.env,
    { ownApp: APP_KEY, requires: MANIFEST_REQUIRES })!))` – `portalClientConfigFromEnv` returns `null` when the OIDC
    client is not configured (switch the feature off instead of crashing).
11. **Manifest test**: `validateManifest(platform.manifest(), { key: APP_KEY, apiBaseUrl })` and
    `lintManifest(...)` must pass – the portal's own rules.
12. **Tests**: use `createPlatformTestKit({ audience })` from `@mikroapps/app-kit/testing` for tokens and
    `createFakePortal` for portal / other apps.

## 1. Differences between the copies and what the kit does

"Won" = whose behaviour the kit implements. "Param" = a real difference, kept as a parameter.

| Module | Won | What changes for the others |
|---|---|---|
| token: error classification | Bookworks (key-source guard) | KW, TW, SW: no whitelist of jose codes – an unforeseen token error is 401, not 500 (fail closed). FW: no `instanceof errors.JWKS*` (duplicate-jose safe); lifetime check is strict 600 s (FW allowed 605) and `maxTokenAge` is dropped (redundant). |
| token: `organizationId` | kit | lower-cased (uuid columns compare case-insensitively anyway; rate-limit keys become stable). |
| http: error body | Bookworks + FW/KW | `apiError(status, code, message, { headers, userMessage, details })` – the 4th parameter is now an options object (was `headers`, then `userMessage` in BW). `server_error` code; `X-Content-Type-Options: nosniff` on every response (KW). Echoed parameter names cut to 100 chars (KW). |
| http: identity | KanbanWorks (`crossGraphClass`) + Bookworks (`X.is`) | Every kit error class is branded; `instanceof` and `is()` both work across module graphs. TW's bare `instanceof ApiProblem` becomes safe. Brand namespace `mikroapps.app-kit.class.*` (was `kanbanworks.crossGraph.*`). |
| principal | Param | Each app keeps its role model (owner/employee/reception; owner/member; admin/member; owner/editor/viewer) in its resolver. Kit adds `tenantId` to the principal; `hasPlatformBearer` (SW) for shared `/api/v1`. |
| listing: key | SW/FW/KW (`updatedAt` may be SQL) | BW, TW: `keysetConditions/keysetOrder/updatedAtText` accept columns as before. |
| listing: repeatable filters | TableWorks (`maxValues`, `multi`, `manifestFilter`) | BW, KW, SW, FW gain the `id` "get many" filter by declaring `{ name: "id", schema: uuidParam, maxValues: 100 }`. |
| rate limiter | TW/SW/KW (async interface) | BW, FW: in-memory limiter is `createMemoryRateLimiter()` (600/min); `Retry-After` is ≥ 1 (FW). Key `{org}:{client}`; DB-backed limiters add their own prefix. |
| handlers: get | FW/KW | a query parameter on `GET /{collection}/{id}` is 400; the id is lower-cased before `get`. |
| handlers: search | BW (optional `search`) + TW (`searchFilters`) | KW, SW, TW: `search` becomes optional (manifest `operations` follows). |
| handlers: dispatch | KanbanWorks | catch-all `dispatch(req, segments)` with 405 for non-POST actions / non-GET collections; apps with static routes call `handleList/handleGet/…` directly. |
| manifest builder | kit | `buildManifest({ … })` takes `requires`, `subscriptions` (KW, TW), `extensionPoints`; `requires` sorted/deduplicated like the portal stores it. |
| manifest: action input schema | Bookworks (`io: "input"`) | KW, FW: fields with `.default()` are no longer listed as `required`. TW, SW already `input`. |
| manifest: validation | portal | new: `validateManifest` = portal `parseManifest` rules; `lintManifest` = contract rules the portal does not check. |
| actions: order | Bookworks + FW | unknown → 404, scope → 403, declarative `roles` → 403 `forbidden` (FW; optional), query parameters → 400 (FW), `Idempotency-Key`, causation, body size → 400; all before the key is used. |
| actions: body | kit (param) | `maxActionBodyBytes`, default 256 KiB (TW, SW). BW was 64 KiB, KW/FW 1 MiB – pass the old value to keep it. `content-length` precheck (TW/SW/KW) and strict UTF-8 (SW/KW: invalid UTF-8 = not JSON). KW: `Content-Type: application/json` is no longer required. |
| actions: causation header | SW/KW parser | spaces around `;` tolerated; depth 1–8 (`;01` accepted – FW/TW rejected leading zeros). |
| actions: validation messages | Bookworks (`zodDetails`, Polish, required detection, per-key unknown properties) | TW, SW, FW: 422 `details[].message` become Polish; KW: Polish via the kit's own texts instead of `z.locales.pl()`, details at most 50 (KW). Texts overridable (`texts: mergeTexts(...)`). |
| actions: idempotency 409s | Bookworks | KW, TW, SW, FW: `idempotency_conflict` / `idempotency_in_progress` gain a Polish `userMessage`. |
| actions: idempotency storage | Param (columns) | Any layout via `drizzleIdempotencyStore`; expiry from `expiresAt` when present, else `createdAt` + 24 h. Clock: the injected `now` (FW) – BW used wall time for the TTL. |
| actions: lock key | SW/KW/TW (unambiguous) | `platform-action:` + JSON array of (tenant, client, subject, action, key). BW, FW: lock names change – deploy with no action requests in flight (or accept one replay window of overlap). SW: prefix `platform-idem:` → `platform-action:`. |
| actions: request hash | Bookworks (`json:` / `raw:` prefixes) | KW: a raw body can no longer collide with a JSON body. Stored hashes of the other apps stay compatible only within one app's own scheme – expect a one-time `idempotency_conflict` for a key reused across the deploy (24 h window). |
| actions: read effect, `output` | Bookworks | KW, TW, SW, FW gain `effect: "read"` (no key, always rolled back) and `output`. |
| actions: result object | Bookworks (generic) + param | SW's envelope-specific branch goes; `envelopePrincipal(principal, readScope)` lifts row filters for the envelope read (BW: clear `ownEmployeeId`). |
| actions: after-commit | FW / KW | `ctx.afterCommit(fn)` – runs after commit, never for replays / failures / read actions; errors are logged. |
| actions: forbidden from `run` | Bookworks | SW's `actionForbidden` (thrown ApiProblem) → `failures.forbidden`: same answer, savepoint rolled back, not stored. |
| events: emit causation | SW/FW (explicit `null` = none) | BW: `causation: null` no longer falls back to the ambient causation. |
| events: causation store | KW/SW/FW (on globalThis) | BW: the module-level AsyncLocalStorage (cross-graph bug) is gone. TW: ambient causation now available (explicit still works). |
| events: transaction guard | Bookworks (`is(tx, PgTransaction)`) | KW gains the guard. |
| events: batch, `occurredAt` | TW/FW (batch), SW (`occurredAt`) | `emitMany` (chunks of 500; FW used 1000), all fields validated before any insert; `nextAttemptAt = occurredAt` (KW). |
| events: automation enqueue | Param | BW/SW/FW call it from emit → `afterInsert(tx, rows)` hook. |
| sender | union | Basic auth form-encoded (KW's `encodeURIComponent` was wrong for `!'()*~` and spaces; SW/FW had private copies); 400/401 logged as operator errors (FW, KW); per-tenant failure isolation (KW); abort `signal` (SW, KW); `TenantTableSpec` + `OutboxTableSpec` for both layouts; retention 7/90 days. Lock name `platform-outbox:{tenantId}` unchanged. |
| config | union | `PLATFORM_SERVICES_URL` (BW), `PLATFORM_PORTAL_URL` (TW), `MIKROAPPS_URL` (SW) all accepted; default = issuer without `/oidc`. |
| portal client | TableWorks/KanbanWorks shape + Bookworks semantics | One client for catalogue, links, tokens and other apps. `apiBase` from option > `PLATFORM_APP_API_BASES` > catalogue (BW/SW/FW no longer need the env); own app and apps outside the catalogue refused; token dedup, bounded cache 2000 (TW/KW); timeouts and `redirect: "error"` everywhere; `scopes` narrowing and empty-`subject` refusal (BW). |
| portal client: errors | Bookworks codes + TW extras | `PortalError` (semantic code + `status`, `error`, `retryAfterMs`, `retryable`), `AppApiError` (`no_access`/`forbidden`/`not_found`/…), `PlatformCallError`. KW's single `PlatformError` and TW's `http`/`timeout` codes map onto these. |
| portal client: catalogue | Bookworks | TTL capped at 5 min; failures not cached unless `catalogFailureTtlMs` (KW: pass 30 000 to keep its behaviour). Catalogue entries with a non-http(s) `apiBase` dropped (TW did not check). |
| portal client: links | union | `listLinksOfOther` (KW/TW), `putLinks` batch (TW), non-UUID `createdBy` dropped (BW; KW sent it), `deleteLink` 404 = success (BW/KW; TW threw). |
| portal client: callAction | Bookworks | **KW, TW: pass the handled event's causation as `causedBy` – the kit adds 1** (they sent the pre-incremented value); depth > 8 and foreign action names are refused locally. `idempotencyKey` optional (read actions). Returns `retryAfterMs` (TW). |
| portal client: resolve / search | Bookworks | resolve returns a `Map` per distinct ref (TW/KW returned an ordered array incl. duplicates); search clamps `q` ≤ 100 and `limit` 1–25 and passes `filters` (TW/KW did not); summary `url` only http(s) (KW). `getMany` (repeatable `id`) and `getObject` (TW/KW) added. |
| links service | Bookworks | KW/TW link pickers can use it with their own `objectAccess` and `subjectOf`; foreign / unlinkable types in search hits are dropped (KW). |
| automations lib | Bookworks (`allowed`, `userMessage`, `-` in paths) | SW/FW HEAD were behind (SW's working tree already equals BW). TW's `packages/core/src/json-schema.ts` additions (`schemaAt`, `schemaTypes`, `forEachStringLeaf`, `schemaProperties`, exported `pointerPart`) are in `automations`. TW's token regex `\{\{[^{}]*\}\}` differs from the kit's template grammar – check TW's editor tests after switching. |
| **0.2.0** | | |
| json-schema module | Bookworks (logic identical in TW / KW) + TW navigation + KW `orderedProperties`/`hintedTypes`/`hintedIdsDeep` + FW keys-from | Placeholder grammar is a parameter (`PlaceholderSyntax`; KW passes `{karta}`). `asObjectSchema` returns null for arrays (BW/SW/FW treated an array as a schema). KW: `const` mismatch reports `const`; its `hintedIds` becomes `hintedIdsDeep`. |
| suggest `closest` | KanbanWorks (case-insensitive) | BW/SW/FW: a different-case name now ranks first. |
| automations core | Bookworks working tree | SW/FW: pure upgrade (schedule / button triggers, nullable-object descent, `InvokeResult.stop`, env `selectable` / `triggerKinds` / `roles`). |
| manifest validation | portal working tree | `usageMetrics` validated leniently (bad entries dropped); `requires` accepts `x-*:tools:read|write`; keys-from / values-from hints linted. |
| alternative read scope | SignWorks `alsoReadableWith` | KW renames `alsoReadWith`; honoured in list / get / resolve / search and action results. |
| extension rights (§3.9) | union of the four `extensions.ts` + KW configuration rights | `createExtensionRights` + `configuration: true` on actions: app writes refused centrally (403, not stored). |
| `details[].allowed` | KW (discriminators) + BW (names) | enum values get `allowed` everywhere. |
| event intake (webhooks) | KW + TW inbox; `signature.ts` byte-identical in all five | `createWebhookInbox`; TW's `{ platform: {…} }` payload becomes KW's flat shape – drain in-flight rows first; handlers run under `withCausation(depth + 1)`, root = event id for a first event. |
| portal client | kit | connectors (`x-<key>:tools:*`), catalogue `kind` / `thirdParty` / `usageMetrics`, `reportUsage`, `postAudit`. |
| usage / audit | new (portal §16 / §17) | every app: two new tables, two worker loops, `usageMetrics` in the manifest. |
| telemetry hooks | new | `{app}.api_requests` per API request; one audit entry per successful write action (via `mcp` / `api` / `automation`). |
| automation server | Bookworks base; FW enqueue (batch, one lookup per type, partial hourly limit); parent-bound rules and input redaction (FW) as parameters | SW / FW get schedules and buttons after `automationScheduleColumnsSql()`; run `createdAt` from the host clock; a failing `loadObject` retries the run; `buttonRun` visibility via `seesAllRuns`. |
| script step | new (stage 13) | OFF by default; per-company config read on every call; `{app}.script_runs` counted; per-company caps. |
| link service | BW / SW / FW (identical) | KW gains same-app resolution, per-person search limit and change hook (optional). |
| link cleanup | KW queue + BW moves + FW delete-without-listing | BW / SW / FW: pg-boss job → queue table (or keep pg-boss calling `dropLinksOf`); a 403 is retried until give-up. |
| panels server | Bookworks | storage, placements and access are callbacks. |

## 2. Per-app checklists

### SignWorks (single app, `src/`) – recommended FIRST

- Vendor: `vendor/app-kit`, `"@mikroapps/app-kit": "link:./vendor/app-kit"`; `next.config.ts` `transpilePackages`.
- Delete: `src/server/platform/{token,http,errors,refs,listing,basic-auth,basic-auth.test,outbound,outbound.test,
  outbound.subject.test,catalog}.ts`, `portal/*`, `events/{emit,causation,config,sender,sender.test}.ts`,
  `actions/{handler,errors,idempotency,types}.ts`, `handlers.ts`, `manifest.ts`, `test-helpers.ts` (token part →
  kit `testing`), `src/lib/automations/*` and `src/lib/suggest/*` (the working tree already equals the kit).
- Keep: `scopes.ts`, `config.ts` (APP_KEY, MANIFEST_REQUIRES), `resources/*`, `actions/envelopes.ts` +
  `actions/catalog.ts` (→ `createActionRegistry`), `events/catalog.ts` (→ `defineEventCatalog`),
  `events/audit-events.ts` (uses the emitter with `occurredAt`), `principal.ts` (resolver only).
- Parameters:
  - `app: "signworks"`, `name: "SignWorks"`; scopes `signworks:envelopes:read`, `:recipients:read` (personal),
    `:templates:read`, `:envelopes:write` (personal), `:automations:read`.
  - tenants: `{ table: workspaces, idKey: "id", organizationIdKey: "organizationId", operational: operationalWorkspaceCondition }`
    (`src/server/workspaces/status.ts`); `isOperational: (tx, id) => getWorkspaceStatus(tx, id).then(isOperational)`.
  - outbox: `{ table: platformOutbox, tenantKey: "workspaceId" }`.
  - idempotency: `{ table: platformIdempotency, columns: { tenant: "workspaceId", clientId: "clientId", subject: "subject",
    action: "action", key: "key", requestHash: "requestHash", status: "responseStatus", body: "responseBody",
    createdAt: "createdAt", expiresAt: "expiresAt" } }`.
  - limiter: `(key) => rateLimit(\`platform:${key}\`, PLATFORM_RATE_LIMIT)` (Postgres, unchanged).
  - `maxActionBodyBytes`: 262144 (default). `createContext`: `{ principal, wdb: workspaceDb(principal.tenantId, db), appUrl }`.
  - `createActionContext`: build `actor` (`actorOf`), `meta` (`requestMeta` needs the request – keep it in a
    request-scoped AsyncLocalStorage via `globalSingleton`, or drop it) and `subject` there; `actorOf`'s 403
    `no_access` moves into `resolvePrincipal` for `user` tokens.
  - `requires`: `bookworks:bookings:read, bookworks:customers:read, kanbanworks:boards:read, kanbanworks:cards:read,
    tableworks:bases:read, tableworks:tables:read, tableworks:records:read, formworks:forms:read,
    formworks:responses:read, bookworks:bookings:write, bookworks:customers:write, kanbanworks:cards:write,
    kanbanworks:boards:write, tableworks:records:write, formworks:forms:write, formworks:responses:write`; no subscriptions.
  - routes: `/api/v1` is shared with the public API – keep the `[...path]` catch-all and call `platform.dispatch`
    when `hasPlatformBearer(req)`.
  - globals to drop: `__signworksPlatformDeps`, `__signworksPortalClient`, `__signworksPlatformClient`,
    `__signworksCausation` (the kit's causation store replaces it).
- Behaviour changes: Polish 422 details; `userMessage` on idempotency 409s; lock prefix; read actions available;
  `callAction` can act on behalf of a person; `searchApp` filters.

### FormWorks (monorepo, `apps/web/src/`) – SECOND

- Vendor: `packages/app-kit`, root `appKit.dir`; `apps/web` dependency `workspace:*`. **Add**
  `transpilePackages: ["@mikroapps/app-kit"]` to `apps/web/next.config.ts` (FormWorks' own packages are prebuilt
  `dist`; the kit has no build – keep it in `transpilePackages`, it is compatible with `withStylex`).
- Delete: `apps/web/src/server/platform/{token,http,refs,listing,basic-auth,basic-auth.test,outbound,outbound.test,
  outbound.subject.test,catalog}.ts`, `portal/*`, `events/{emit,config,sender,sender.test}.ts`,
  `actions/{handler,idempotency,types}.ts`, `handlers.ts`, `manifest.ts`, `apps/web/src/lib/automations/*`.
- Keep: `scopes.ts`, `config.ts`, `resources/*`, `actions/definitions.ts` (rewrite each def with `defineAction`;
  `roles` stays declarative; `ActionResult` → return id / throw `failures.*`; `afterCommit` → `ctx.afterCommit`),
  `actions/effects.ts` (closed over in `createActionContext`), `events/catalog.ts`, `principal.ts` (resolver).
- Parameters:
  - `app: "formworks"`, `name: "FormWorks"`; scopes `formworks:forms:read`, `:responses:read` (personal),
    `:forms:write`, `:responses:write` (personal), `:automations:read`.
  - tenants `{ table: tenants, …, operational: operationalTenantCondition }` (`src/server/tenancy/status.ts`).
  - outbox `{ table: platformOutbox, tenantKey: "tenantId" }`.
  - idempotency `{ table: platformIdempotency, columns: { tenant: "tenantId", clientId: "clientId", subject: "subject",
    action: "action", key: "key", requestHash: "requestHash", status: "statusCode", body: "body",
    createdAt: "createdAt", expiresAt: "expiresAt" } }`.
  - limiter: `getRateLimiter("platform-api", { limit: 600, windowMs: 60_000 })` wrapped as a function, or
    `createMemoryRateLimiter()`.
  - `maxActionBodyBytes: 1048576` (answers can be large).
  - `createActionContext`: `{ tdb: tenantDb(principal.tenantId, tx), principal, userId, effects, now, afterCommit }` –
    look the local `userId` up in `resolvePrincipal` (today `localUserId` in the handler) and carry it on the principal.
  - `objectId(\`formworks.${r}\`, label)` replaces `idOf(r, label)`.
  - `requires`: `bookworks:{bookings,customers,services,employees}:read, kanbanworks:{boards,cards,members}:read,
    tableworks:{bases,tables,records}:read, signworks:{envelopes,templates,recipients}:read,
    bookworks:{bookings,customers}:write, kanbanworks:{cards,boards}:write, tableworks:records:write,
    signworks:envelopes:write`; no subscriptions.
  - globals to drop: `__formworksPlatformDeps`, `__formworksPortalClient`, `__formworksPlatformClient`,
    `Symbol.for("formworks.platform.causation")`.
  - `emitPlatformEvents(tx, type, items)` → `emitter.emitMany(tx, tenantId, items.map(i => ({ type, ...i })))`.
  - Cleanup job `platform.cleanup` (`40 3 * * *`): `sender.cleanup()` + `idempotency.deleteExpired(db, now)`.
- Behaviour changes: manifest inputs in `io: "input"`; Polish 422 details; idempotency 409 `userMessage`; lock
  names change; `;01` causation accepted; read actions available.

### Bookworks (monorepo, `apps/web/src/`) – THIRD

The reference. Kit 0.2.0 contains Bookworks' working-tree extension cores (`schedule.ts`, `online.ts`, …) as of the
end of this round – re-diff `apps/web/src/lib/*` against the kit before deleting, in case Bookworks changed since.

- Vendor: `packages/app-kit`, root `appKit.dir`; `apps/web` dependency `workspace:*`; `transpilePackages`.
- Delete: `src/server/platform/{token,http,refs,listing,basic-auth,basic-auth.test,outbound,outbound.test,
  outbound.subject.test,catalog,handlers,manifest}.ts`, `portal/*`, `events/{emit,causation,config,sender,
  sender.test}.ts`, `actions/{types,execute,idempotency,validation,registry}.ts`, `src/lib/{automations,views,panels,
  custom-fields,suggest}/` (imports `@/lib/x` → `@mikroapps/app-kit/x`), `src/server/links/service.ts` (→
  `createLinkService` with `objectAccess` from `targets.ts` and `subjectOf` = the users-table lookup).
- Keep: `scopes.ts`, `config.ts`, `resources/*`, `actions/{bookings,customers,custom-fields,views,panels,automations,
  formats}.ts`, `events/catalog.ts`, `principal.ts` (resolver), `extensions.ts`, `custom-fields.ts`,
  `automation-environment.ts`, `components/links/*` (markup, fed by the kit's view models).
- Parameters:
  - `app: "bookworks"`, `name: "Bookworks"`; scopes = `SCOPE_DEFS` (bookings/customers(personal)/services/employees
    read, bookings/customers(personal) write, extensions read/write).
  - tenants `{ table: tenants, idKey: "id", organizationIdKey: "organizationId", operational: operationalTenantCondition }`.
  - outbox `{ table: platformOutbox, tenantKey: "tenantId" }`; `afterInsert: (tx, rows) => enqueueAutomationRuns(...)`
    per row (adapt the row type: `InsertedEvent` carries id, type, version, occurredAt, subject, fields, causation).
  - idempotency `{ table: platformActionIdempotency, columns: { tenant: "tenantId", clientId: "clientId", subject: "sub",
    action: "action", key: "key", requestHash: "requestHash", status: "responseStatus", body: "responseBody",
    createdAt: "createdAt" } }` (no `expiresAt`).
  - limiter `createMemoryRateLimiter()` (600/min); `maxActionBodyBytes: 65536` to keep 64 KiB.
  - `envelopePrincipal: (p, s) => ({ ...p, scopes: new Set([...p.scopes, s]), ownEmployeeId: undefined })`.
  - `actionDocs: { override: annotateFormats, inputProps: platformText.inputProps }`.
  - `requires`: `MANIFEST_REQUIRES` (15 scopes in `config.ts`); no subscriptions.
  - globals to drop: `__bookworksPlatformDeps`, `__bookworksPortalClient`, `__bookworksPlatformClient`.
  - `PLATFORM_APP_API_BASES` becomes optional (catalogue).
- Behaviour changes: explicit `causation: null` means none; body limit stays only if passed; lock names change;
  `Retry-After` ≥ 1; `nosniff`; GET with query parameters is 400; `apiError` 4th parameter is an options object.

### TableWorks (monorepo, `apps/web/src/` + `packages/core`) – FOURTH

- Vendor: `packages/app-kit`, root `appKit.dir`; `apps/web` dependency `workspace:*`; `transpilePackages`.
- Delete: `apps/web/src/server/platform/{token,http,refs,listing,handlers,manifest}.ts` (keep `limiter.ts` as the
  Postgres adapter), `events/{emit,config,sender,sender.test}.ts`, `actions/{handler,idempotency,types}.ts`,
  `portal/*` and the client half of `links/portal.ts`; `packages/core/src/json-schema.ts` (→ kit `automations`).
- Keep: `resources/*` (`search` now optional, gets `filters`), `actions/{records,values}.ts`, `events/catalog.ts`,
  `events/from-changes.ts` (uses `emitMany`), the link sync machinery (`links/{sync,audit,adopt,enqueue,service}.ts`)
  – re-point it at the kit's `PortalClient` (`putLinks`, `listLinksOfOther`, `PortalError.retryable/retryAfterMs`).
- Parameters:
  - `app: "tableworks"`, `name: "TableWorks"`; scopes `tableworks:bases:read`, `:tables:read`, `:records:read`
    (personal), `:records:write` (personal), `:automations:read`.
  - tenants `{ table: tenants, …, operational: operationalTenantCondition }`; resolver keeps
    `resolvePublicTenantByOrganization`.
  - outbox `{ table: platformOutbox, tenantKey: "tenantId" }`.
  - idempotency `{ table: platformIdempotency, columns: { tenant: "tenantId", clientId: "clientId", subject: "subject",
    action: "action", key: "key", requestHash: "requestHash", status: "responseStatus", body: "responseBody",
    createdAt: "createdAt", expiresAt: "expiresAt" } }`.
  - limiter: `createPlatformLimiter(db)` as `(key) => limiter.hit(key)`; body 256 KiB (default).
  - portal env: `PLATFORM_PORTAL_URL` keeps working (`portalClientConfigFromEnv`).
  - `requires`: `bookworks:{bookings,customers,services,employees}:read, bookworks:{customers,bookings}:write,
    kanbanworks:{boards,cards,members}:read, kanbanworks:{cards,boards}:write, signworks:{envelopes,recipients,
    templates}:read, signworks:envelopes:write, formworks:{forms,responses}:read, formworks:{forms,responses}:write`;
    `subscriptions: ["bookworks.*", "kanbanworks.*", "signworks.*", "formworks.*"]`.
  - routes: `/api/v1` is shared with the personal-token API – keep the static platform routes and call
    `platform.handleList("records")` etc., or `dispatch` behind `hasPlatformBearer`.
  - globals to drop: `__tableworksPlatformDeps`, `__tableworksPortalClient`.
- Behaviour changes: **`callAction` takes the event's causation (`causedBy`) and adds 1 itself**; token default
  scopes are all declared scopes of the target (TW defaulted to read scopes) – pass `scopes` for read paths;
  `resolve` returns a `Map`; `deleteLink` 404 is success (the sync stops retrying it); Polish 422 details;
  idempotency 409 `userMessage`; ambient causation available.

### KanbanWorks (single app, `src/`) – LAST

The most intrusive: its domain functions run in an ambient transaction (`runInAmbientTransaction`,
`deferUntilCommit`) and attribute company-level writes (`runAsPlatformWrite`).

- Vendor: `vendor/app-kit`, `link:`; `transpilePackages`.
- Delete: `src/server/platform/{token,http,refs,listing,handlers,request,manifest}.ts`, `events/{config,sender,sender.test}.ts`,
  `events/emit.ts` (replace by a thin wrapper over the kit emitter), `actions/{execute,idempotency,causation}.ts`,
  `outbound/client.ts`, `outbound/client.test.ts`, `outbound/fake-portal.ts` (→ kit `testing`), `testing.ts` (token
  part), `src/lib/cross-graph.ts` (→ `brandClass` from `platform/cross-graph`; re-brand `AiError`, `ProviderError`,
  `LocalStorage`, `LinkError` with `brandClass(X, "kanbanworks.X")`).
- Keep: `context.ts` (platform-write context; set `causation` from the kit's `currentCausation()`),
  `actions/{catalog,subject}.ts`, `events/{catalog,from-activity}.ts`, `links/*` (service on the kit client),
  `resources/*`.
- Action wiring: `run: (ctx, input) => runInAmbientTransaction(ctx.tx, () => runAsPlatformWrite({ causation:
  currentCausation(), system }, () => domainFn(...)))`, forwarding the collected post-commit steps to
  `ctx.afterCommit`. Domain errors (`BoardAccessError`, refusal mapping, `FIELD_ALIASES`) are translated to
  `failures.*` inside `run`.
- Parameters:
  - `app: "kanbanworks"`, `name: "KanbanWorks"`; scopes `kanbanworks:boards:read`, `:cards:read`, `:members:read`
    (personal), `:automations:read`, `:boards:write`, `:cards:write`.
  - tenants `{ table: workspaces, idKey: "id", organizationIdKey: "organizationId", operational: operationalWorkspaceCondition }`.
  - outbox `{ table: platformOutbox, tenantKey: "workspaceId" }` (state is text + check: fine).
  - idempotency `{ table: platformActionIdempotency, columns: { tenant: "workspaceId", clientId: "clientId",
    subject: "subject", action: "action", key: "key", requestHash: "requestHash", status: "responseStatus",
    body: "responseBody", createdAt: "createdAt" } }` (no `id` column needed).
  - limiter `(key) => rateLimit(\`platform:${key}\`.slice(0, 500), { limit: config.rateLimitPerMinute, windowMs: 60_000 })`
    (`PLATFORM_API_RATE_LIMIT_PER_MINUTE` stays app config); `maxActionBodyBytes: 1048576`.
  - portal client: `catalogFailureTtlMs: 30_000`; `requires` = `LINK_READ_SCOPES` + `bookworks:services:read,
    bookworks:employees:read, signworks:templates:read, signworks:recipients:read, tableworks:bases:read,
    tableworks:tables:read, formworks:forms:read, bookworks:bookings:write, bookworks:customers:write,
    signworks:envelopes:write, tableworks:records:write, formworks:forms:write, formworks:responses:write`;
    `subscriptions: ["bookworks.*", "signworks.*", "tableworks.*", "formworks.*"]`.
  - routes: `isPlatformRequest` → `hasPlatformBearer` + `platform.dispatch`.
  - hourly cleanup (`23 * * * *`): `sender.cleanup()` + `idempotency.deleteExpired(db, new Date())`.
  - globals to drop: `__kanbanworksPlatformDeps`, `__kanbanworksLinksClient` (→ `globalSingleton`).
- Behaviour changes: **`callAction` causation (`causedBy`, +1 by the kit)**; token `scopes` narrowing available (pass
  read scopes for link pickers); Basic auth of the sender fixed; Content-Type no longer required on actions; Polish
  texts from the kit instead of zod's locale; emit requires a transaction (already true via `recordActivity`).

## 2b. What 0.2.0 adds per app (paths from the working trees at the end of this round)

Do the 0.1.0 checklist above first (platform core), then these. Each block lists what the app deletes, what wiring
stays, and the parameter values.

### All five apps

- **Extension cores** – imports `@/lib/<x>` → `@mikroapps/app-kit/<x>` (`automations`, `custom-fields`, `views`,
  `panels`, `suggest`, `json-schema`).
- **Webhook intake** – delete `server/mikroapps/signature.ts` (identical in all five) and the generic half of
  `server/mikroapps/inbox.ts` (`receiveWebhook`, the `processEvent` transaction, `stuckEventIds`); wire
  `createWebhookInbox({ db, inbox: { table: mikroappsEvents }, ownApp, secrets: webhookSecretsFromEnv(), subscriptions,
  lifecycleTypes, enqueue })`. Keep `server/mikroapps/{events,reactions,jobs,purge}.ts` (lifecycle schemas → `lifecycleTypes`,
  `reactions.ts` → the `lifecycle` handler), `webhooks-v1.fixture.json` and the contract tests (run them against the
  kit's `verifySignature`). No migration: every app's `mikroapps_events` already has the expected columns.
- **Extension rights** – replace `server/platform/extensions.ts` (BW, SW, TW, FW) with `createExtensionRights({ app,
  ownerRole, canPanelRead, canPanelWrite })`; mark configuration actions `configuration: true`. Keep TW's error
  mapping and BW's `localUserId`.
- **Usage and audit (new)** – migration (generated): `platformUsageSql({ tenantTable, tenantColumn })` +
  `platformAuditOutboxSql({ tenantTable, tenantColumn })` (or the drizzle factories `platformUsageTable` /
  `platformAuditOutboxTable` and drizzle-kit). Wiring:
  `const telemetry = createPlatformTelemetry({ app, usage: createUsageCounter(spec), audit: createAuditRecorder(spec, { app }) })`,
  `createPlatformApi({ …, onRequest: telemetry.onRequest, onActionSucceeded: telemetry.onActionSucceeded })`;
  worker: `createUsageReporter(…).runLoop` (≈ 5 min), `createAuditSender(…).runLoop`, daily `cleanup()` of both.
  Panel writes: `recorder.record(tx, tenantId, { …auditActorFromSession({ sub }), action, subject, summary })` where
  the app wants them audited. Manifest: `usageMetrics: standardUsageMetrics(app)` (at least `{app}.api_requests`,
  `{app}.automation_runs`; `{app}.script_runs` when scripts are enabled) – without them the portal answers 422 and the
  reporter drops the amounts.

  | App | tenant table / column | usage table | audit table |
  |---|---|---|---|
  | Bookworks, TableWorks, FormWorks | `tenants` / `tenant_id` | `platform_usage` | `platform_audit_outbox` |
  | KanbanWorks, SignWorks | `workspaces` / `workspace_id` | `platform_usage` | `platform_audit_outbox` |

### Bookworks (`apps/web/src/`)

- Delete `lib/{automations,custom-fields,views,panels,suggest}/` (incl. their tests except
  `custom-fields/widget-parity.test.ts`, which keeps checking `packages/widget` against the kit).
- Automation server: delete `server/automations/{enqueue,runner,schedule,buttons,invoke,builtin,repository,service,
  messages,catalog}.ts`, `presets.ts` (keep the preset DATA), `server/platform/resources/automations.ts`,
  `server/platform/actions/automations.ts`. Keep `environment.ts`, `selection.ts` (→ `selectObjects`), `objects.ts`,
  `objects-deps.ts`, `editor.ts`, `extension-points.ts`, `actions.ts`, `button-actions.ts`, `index.ts` (re-wired),
  `server/platform/automation-environment.ts` (→ `environmentData`).
  `createAutomationHost({ app: "bookworks", appName: "Bookworks", tenants: { table: tenants, idKey: "id",
  organizationIdKey: "organizationId", operational: operationalTenantCondition, timeZoneKey: "timezone" },
  rules: { table: automationRules, tenantKey: "tenantId" }, runs: { table: automationRuns, tenantKey: "tenantId" },
  usage: counter, … })`; run inputs readable with `bookworks:customers:read`; `objectVisible` = an employee only on own
  bookings. No migration (schedules and buttons already exist).
- Links: delete `server/links/service.ts` (→ `createLinkService`; `targets.ts` → `objectAccess`, `deps.ts` →
  `subjectOf`); `server/links/cleanup.ts` either keeps pg-boss calling `dropLinksOf` or moves to the kit queue
  (`linkCleanupTableSql`; customer merges call `enqueueLinkCleanup` with `movedTo`).
- Panels: delete `server/panels/{service,editor,remote}.ts` (→ `createPanelService` / `createPanelEditor`); keep
  `server/panels/{repository,placements,actions,load,deps}.ts`.

### SignWorks (`src/`)

- Delete `lib/automations/*`, `lib/suggest/index.ts`.
- Automation server: delete `server/automations/{enqueue,runner,invoke,builtin,repository,service,messages,catalog}.ts`,
  `presets.ts` (keep its data), `server/platform/{resources,actions}/automations.ts`. Keep `environment.ts`,
  `objects.ts`, `objects-deps.ts`, `editor.ts`, `extension-points.ts`, `actions.ts`.
  Host: `tenants: { table: workspaces, …, operational: operationalWorkspaceCondition }` (no zone column → default
  `Europe/Warsaw`), `rules/runs: { …, tenantKey: "workspaceId" }`; `invokeOwn` builds the audit actor
  `automation(ruleName)`. **Migration** for schedules / buttons: `automationScheduleColumnsSql()` (adds
  `trigger_kind`, `next_fire_at`, `trigger_key`); without it rules stay event-only.
- Links: delete `server/links/service.ts`; `cleanup.ts` → kit queue (`envelopes/lifecycle.ts` `deleteDraft` calls
  `enqueueLinkCleanup`).
- Its `server/platform/events/audit-events.ts` stays (platform events derived from its own audit trail – not the portal
  audit log; both can coexist).

### FormWorks (`apps/web/src/`)

- Delete `lib/automations/*`, `lib/suggest/index.ts`, `lib/keys-from.ts` (imports → `@mikroapps/app-kit/json-schema`
  in `schema-form.tsx`, `server/automations/{objects,actions}.ts`, `objects.test.ts`). Keep `lib/form-format`.
- Automation server: same delete list as SignWorks. Keep `environment.ts` (answers as fields, per form), `objects.ts`
  (+ test), `objects-deps.ts`, `editor.ts`, `extension-points.ts`, `actions.ts`.
  Host: `rules: { table: automationRules, tenantKey: "tenantId", parentKey: "formId" }`, `parentOfEvent` =
  `fields.formId` or the form subject, `liveParents` = forms not deleted, `redactInputsAfterDays: 7`, run inputs
  readable with `formworks:responses:read`. **Migration**: `automationScheduleColumnsSql()` for schedules / buttons.
- Links: delete `server/links/service.ts`; `cleanup.ts` → kit queue (`responses/results.ts`,
  `results/retention.ts` call `enqueueLinkCleanup`, chunked).

### TableWorks (`apps/web/src/` + `packages/core`)

- Delete `packages/core/src/json-schema.ts` (`packages/core` depends on `@mikroapps/app-kit` `workspace:*`; keep the
  re-export from `core/index.ts`; token syntax `{ isDynamic: s => /\{\{[^{}]*\}\}/.test(s), isWhole: … }`),
  `lib/suggest/index.ts`.
- Keeps its own automation engine (`server/automations/*`) and link sync (`server/platform/links/*`); from the kit it
  takes only `platform/automations` `policy` (classify / backoff / idempotency key / causation rules), the inbox
  (`server/automations/external.ts` handoff → `onPlatformEvent`) and `isSubscribed`.

### KanbanWorks (`src/`)

- Delete `lib/suggest.ts`, `lib/cross-graph.ts` (→ `brandClass`). Trim `server/automation/model/cross-app.ts` to its
  placeholder grammar; the JSON-Schema part comes from `@mikroapps/app-kit/json-schema` with
  `{ dynamic: true, placeholders: { isDynamic: hasPlaceholder, isWhole: isWholePlaceholder } }`; `hintedIds` →
  `hintedIdsDeep` (callers read `.path`).
- Keeps its own automation engine; takes `policy` and the inbox (`reactions.ts` platform branch →
  `inbox.onPlatformEvent("*", …)` calling `rulesForEvent`). `actions/define.ts` `rights: "configuration"` →
  `configuration: true`.
- Links: `server/platform/links/cleanup.ts` → kit job with `{ table: platformLinkCleanup, tenantKey: "workspaceId",
  ref: { idKey: "cardId", app: "kanbanworks", resource: "card" } }` (existing table and trigger, no migration);
  `service.ts` may move to `createLinkService` (`resolveOwn`, `searchLimiter` 60/min, `onChange` = activity + realtime).

### Enabling scripts (any app with the kit's automation host – default OFF)

- Add `quickjs-emscripten-core` and `@jitl/quickjs-wasmfile-release-sync`, both **exactly `0.32.0`**, to the
  `dependencies` of the package that runs `next start` / the worker (`apps/web` in the monorepos). The pool's worker
  resolves them at runtime (`moduleBases` when bundling moves the kit away from `node_modules`).
- With `output: "standalone"`, add the two packages (incl. the `.wasm`) to `outputFileTracingIncludes`, or the build
  output will not contain them. None of the five uses standalone output today.
- Per company config (`ScriptsConfig`, stored by the app, read on every call – the kill switch); the host refuses to
  run a script step for a company with scripts off, and refuses saving changed script steps for roles that
  `scriptEditingAllowed` rejects. Usage `{app}.script_runs` is counted; set the host's per-company script caps.
- Read `docs/script-step.md` §§ threat model and residual risks before turning it on for anyone.

## 3. Recommended order

1. **SignWorks** – smallest surface, its automations already equal the kit, workspace layout proves the column
   mapping in production.
2. **FormWorks** – monorepo + `transpilePackages` with StyleX, declarative roles, after-commit effects.
3. **Bookworks** – the reference; the largest automation / panels / links surface moves to the kit.
4. **TableWorks** – largest portal-client consumer (link sync); after the client has run in three apps.
5. **KanbanWorks** – ambient transactions and platform-write contexts need the most glue.

After each adoption: `check:kit` green, the app's domain tests green, `validateManifest` + `lintManifest` green,
deploy, then the next app. Kit changes needed on the way go into the kit repository (with a test), are released as
a new version, and every adopted app re-syncs.
