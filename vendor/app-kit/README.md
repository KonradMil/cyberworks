# @mikroapps/app-kit

The shared package of the mikroapps micro-apps (Bookworks, KanbanWorks, TableWorks, SignWorks, FormWorks). It
implements **platform contract v1** (`docs/platform-contract.md` in the portal repository, beside `docs/integration-guide.md`) once – the code that
existed as five near-identical copies – plus the extension cores every app builds on (automations, saved views,
panels, custom fields, "did you mean").

- TypeScript source, strict, ESM, Node ≥ 22. **No build step**: apps compile it with their own toolchain
  (Next `transpilePackages`, Vitest, tsx).
- Peer dependencies: `zod` 4, `jose` 6 (token modules), `drizzle-orm` 0.45 (database helpers). No Next.js, React or
  app imports anywhere (enforced by `test/package.test.ts`).
- Distributed by **vendoring** (see below). Version **0.6.0** – see `CHANGELOG.md`; adoption: `ADOPTING.md`.

## Layout and exports

Import by subpath only (tree-shakeable; nothing pulls in what it does not use):

| Subpath | What | Server only |
|---|---|---|
| `platform/token` | access-token verification (§2): provenance-based errors (`KeysUnavailableError` → 500, everything else `InvalidTokenError` → 401), ≤ 10 min lifetime, asymmetric algorithms only, `portalKeys(issuer)` | yes |
| `platform/principal` | `BasePrincipal`, `verifyRequestToken`, `requireScope`, `principalBase`, `hasPlatformBearer` (JWT vs an app's own API key) | yes |
| `platform/http` | `apiJson`, `apiError` (with `userMessage`, `details[].allowed`), contract errors, branded `ApiProblem`, `guarded` | yes |
| `platform/request` | `clientIp` / `clientIpFrom` (right of `X-Forwarded-For`, `TRUSTED_PROXY_HOPS`), `readBodyCapped` / `readTextCapped` / `readFormDataCapped` (byte cap that also stops chunked bodies) | yes |
| `platform/refs` | `parseRef`, `formatRef`, `typeOf`, `appRefs(app)`, `UUID_RE` | – |
| `platform/listing` | keyset cursor, `parseListQuery` (single + repeatable filters with `maxValues`), `keysetConditions` / `keysetOrder` / `updatedAtText` (column or SQL expression) | yes |
| `platform/limiter` | `PlatformLimiter` (async), in-memory fixed window | – |
| `platform/manifest` | manifest types, `buildManifest`, `validateManifest` (**the portal's own rules**), `lintManifest`, `isSubscribed` | – |
| `platform/resources` | `ResourceDef<C>`, `Summary`, `objectEnvelope(Schema)`, `envelopeOnly`, `refSchema`, `escapeLike`, `containsPattern`, param schemas | – |
| `platform/actions` | `defineAction`, `createActionRegistry` (zod → JSON Schema, `io: "input"`, titles, `x-mikroapps-resource`), `executeAction` (scope → roles → envelope checks → idempotency → validation → savepoint → result → record → after-commit; read-effect actions), `failures`, Polish `zodDetails`, `drizzleIdempotencyStore` | yes |
| `platform/events` | webhook intake (`verifySignature`, `createWebhookInbox`: verify, store once, dispatch with causation), `defineEventCatalog`, `createEventEmitter` (transaction guard, strict fields, tenancy, causation, batch), `withCausation` / `currentCausation` / `parseCausationHeader`, `createOutboxSender` (ordering, backoff, Retry-After, results, locks, abort, retention) | yes |
| `platform/portal` | one `createPortalClient`: catalogue (≤ 5 min cache, in-flight sharing), links (`ref=`, `other=`, batch, delete), app → app tokens (company-level / on behalf of a person, per-scope, cache separation, dedup), `search` / `resolve` / `getObject` / `getMany` / `callAction`, billable usage `consumeUsage` / `releaseUsage` (`POST /usage/consume`, `/usage/release`; `PortalError` `budget_exceeded` with `scope` / `retryAt`, `not_billable`); free functions over `AppApiCall` | yes |
| `platform/smsworks` | `createSmsWorksClient({ portal }).send(…)` – an SMS through SmsWorks (`smsworks.message.send`) mapped to `queued` / `unavailable` (direct sending allowed) / `refused` (final) / `retry` (same key), `confidential` for one-time codes, `smsTransport()` (`SMS_TRANSPORT`), `SMSWORKS_SEND_ACTION`, `SMSWORKS_WRITE_SCOPE` | yes |
| `platform/links` | headless link section and picker: `createLinkService` (view models), `linkableApps`, `linkItems`, `dropLinksOf` | yes |
| `platform/handlers` | `createPlatformApi` – manifest, list, get, resolve, search, actions and a catch-all `dispatch` over the app's registries | yes |
| `platform/config` | env readers (`OIDC_*`, `APP_URL`, `PLATFORM_*`, `MIKROAPPS_URL`) | yes |
| `platform/db` | drizzle helpers over the APP's tables (`TenantTableSpec`, `OutboxTableSpec`, `IdempotencyTableSpec`), advisory locks, recommended table definitions + DDL | yes |
| `platform/basic-auth`, `platform/texts`, `platform/cross-graph` | RFC 6749 §2.3.1 credentials; overridable Polish texts; branding / singletons | – |
| `platform/extensions` | §3.9 building tools: `createExtensionRights` (user = the app's panel rights, service = owner without a person, app = read-only), `automationScopes` | yes |
| `platform/usage` | `createUsageCounter` (transactional, per tenant / metric / UTC day, fail-safe) and `createUsageReporter` (`POST /usage`, stable `reportId`s, never double counts) + table factory / SQL | yes |
| `platform/audit` | `createAuditRecorder` (validated, fail-safe, bounded backlog) and `createAuditSender` (accepted / duplicate / rejected), actor helpers for a principal, a panel session, an automation | yes |
| `platform/telemetry` | the automatic hooks: `{app}.api_requests` per API request and an audit entry per successful write action (`createPlatformApi({ onRequest, onActionSucceeded })`) | yes |
| `platform/automations` | the automation SERVER side: `createAutomationHost` (enqueue from the event emitter, runner with retries / idempotency keys / auto-disable / retry-from-step / expiry, schedules + catch-up, buttons, built-in steps `mikroapps.link.*` and the script step, invoke of own and other apps' actions, presets, messages, resources and actions incl. environment / test, repository), `policy` for apps with their own engine | yes |
| `platform/panels` | panels server service (page view, picker, add-new, editor data) over the app's storage callbacks | yes |
| `json-schema` | the one JSON-Schema-subset validator / form description for all apps (placeholder syntax as a parameter), keys-from / values-from hints | – |
| `testing` | `createPlatformTestKit` (real RS256 tokens + verifier), `createFakePortal` (discovery, token endpoint, catalogue, links, apps, usage incl. budget-checked consume / release), `createFakeSmsWorks` (`smsworks.message.send` with a configurable outcome) | tests |
| `automations`, `views`, `panels`, `custom-fields`, `suggest` | the extension cores (pure, isomorphic: client components may import them) | – |
| `automations/script` | the script step `mikroapps.script.run`: QuickJS-WASM sandbox in a worker pool, `runScript`, `validateScript`, step schema / issues / feature flag – see [docs/script-step.md](docs/script-step.md) | yes |

### Database access

The kit never imports an app schema. Database helpers take the app's drizzle table objects and the TS keys of the
columns that differ between apps:

```ts
const tenantsSpec = { table: tenants, idKey: "id", organizationIdKey: "organizationId", operational: operationalTenantCondition };
const outbox = { table: platformOutbox, tenantKey: "tenantId" };            // "workspaceId" in KanbanWorks / SignWorks
const idempotency = drizzleIdempotencyStore({ table: platformActionIdempotency, columns: { tenant: "tenantId", subject: "sub",
  status: "responseStatus", body: "responseBody", clientId: "clientId", action: "action", key: "key",
  requestHash: "requestHash", createdAt: "createdAt" /* expiresAt: "expiresAt" when the table has it */ } });
```

Tenant status is always the app's own decision (`operational()` / `isOperational()` come from its tenancy module).

### Wiring an app (sketch)

```ts
export const platform = createPlatformApi<MyPrincipal, MyCtx, MyActionCtx>({
  app: "bookworks", name: "Bookworks", scopes: SCOPE_DEFS, resources: RESOURCES, actions: ACTIONS, events: EVENTS,
  requires: MANIFEST_REQUIRES, subscriptions: [], extensionPoints: () => [...],
  deps: () => globalSingleton("bookworks.platformDeps", () => ({ db, audience, verifier, limiter, idempotency, resolvePrincipal })),
  createContext: (principal, db) => ({ principal, tdb: tenantDb(principal.tenantId, db), appUrl }),
  createActionContext: ({ principal, tx, now, afterCommit }) => ({ principal, tx: tenantDb(principal.tenantId, tx), now, afterCommit }),
});
// app/api/v1/[...path]/route.ts
export const GET = async (req: Request, { params }) => platform.dispatch(req, (await params).path);
export const POST = GET;
```

`examples/consumer` is a complete, building example (Next 16, Postgres, real tokens).

## The cross-graph rule

Every app hit this bug: `instanceof` failing because `next dev` evaluates a module once per module graph (route
handlers, server actions, instrumentation, the worker), while singletons on `globalThis` cross them. The kit's rule
(`src/platform/cross-graph.ts`):

1. Every error class is **branded** (`brandClass`): plain `instanceof` and the static `X.is(e)` check a process-wide
   `Symbol.for` brand, so an error thrown by another copy of the module is still recognised.
2. Process-wide state – the causation `AsyncLocalStorage`, clients, caches – lives in **`globalSingleton(key, …)`**,
   never in a module-level `const`.
3. Drizzle objects are compared with drizzle's `is()` (entity kinds), never `instanceof`.

Apps should follow the same rule for their own classes (`brandClass(MyError, "myapp.MyError")`).

## Vendoring

Apps deploy with `railway up` from their repository directory – no registry, no token. So the package is copied
into each app:

```sh
node ~/Projects/mikroapps-app-kit/bin/app-kit.mjs sync ~/Projects/kanbanworks     # → vendor/app-kit (or appKit.dir)
node vendor/app-kit/bin/app-kit.mjs check                                          # in the app repo / CI
```

- `sync` copies the published files (`src` without tests, `bin`, docs, a trimmed `package.json`) and writes
  `app-kit.vendor.json`: kit version, source revision, a SHA-256 per file and a content hash over all of them.
- `check` fails when a vendored file was edited, is missing or was added, when the manifest itself was edited, or
  when the version is below `appKit.minVersion` (or `--min`). Put it in the app's `lint`/CI script.
- The app depends on it as a normal package named `@mikroapps/app-kit`:
  single-app repos `"@mikroapps/app-kit": "link:./vendor/app-kit"`; monorepos sync into `packages/app-kit` and use
  `"workspace:*"`. Next: `transpilePackages: ["@mikroapps/app-kit"]`.
- Configuration in the app repo's root `package.json`: `"appKit": { "dir": "vendor/app-kit", "minVersion": "0.1.0" }`.
- **Switching to a private registry later** is a one-line change of that dependency (`"@mikroapps/app-kit": "^0.1.0"`),
  plus deleting the vendored directory and the `check` script. Imports do not change. (A registry build would also
  have to emit JavaScript or keep `transpilePackages`.)

Never edit the vendored copy. Change the kit, add a test, bump the version, `sync`.

## UI: headless only (decision for 0.1.0)

The five apps share `@astryxdesign/core` + StyleX + Tailwind, but each composes its own primitives – Bookworks'
links UI, the obvious candidate, is built on its local shadcn-style `@/components/ui/*`, lucide icons, its i18n
modules and its server actions. Shipping that markup would force one look and wiring on every app, and StyleX in a
vendored source package needs each app's compiler plugin to include the vendored path. 0.1.0 therefore ships the
**logic**, not the markup:

- links: `createLinkService` returns `LinksView` / `LinkSearchResult` view models (badge states `ok` / `unavailable`
  / `error`, grouped hits, skipped-app notes, `canManage`), `linkableApps`, `linkItems`;
- panels: `panels/sources` + `panels/values` (rows, formatted cells) are already render-ready data;
- automation schema forms: `automations/json-schema` `schemaFields` / `schemaProperties` / `schemaAt` /
  `resourceHintOf` describe the form; each app renders it with its own inputs and pickers.

A shared astryx-based component layer can be added later as its own subpath once two apps have converged on it.

## Script step: residual risks (read before enabling)

Scripts are OFF by default (per company, `ScriptsConfig`, read on every call – a kill switch). The boundary is
QuickJS compiled to WebAssembly inside a worker pool (`docs/script-step.md`). What it does NOT defend against:

- a QuickJS engine bug (confined to that worker's WASM memory; a V8 WASM-runtime bug would expose the process) –
  keep `quickjs-emscripten-core` / `@jitl/quickjs-wasmfile-release-sync` current (both pinned exactly, `0.32.0`);
- timing side channels (the sandbox has a clock; other companies' data share the address space);
- fairness: the pool is process-wide – the automation host's per-company concurrency / hourly caps limit one company;
- the static screen is a convenience, not a defence; a V8 crash in the worker takes the process down;
- engine error messages are shown to the author verbatim; a script may compute wrong results over its own data.

A stronger boundary needs a separate process or service with OS-level confinement; `runScript` is shaped so a remote
runner can replace the pool.

## Development

```sh
pnpm install
pnpm test          # Vitest: pure tests + Postgres tests (creates/drops appkit_test on localhost:54329, user bookworks)
pnpm typecheck
cd examples/consumer && pnpm install && pnpm test   # sync → check → typecheck → next build → e2e against next start
```

Override the databases with `APPKIT_ADMIN_DATABASE_URL` / `APPKIT_TEST_DATABASE_URL`; only `appkit_*` databases are
ever created or dropped.
