# CyberWorks – centrala (plan 1 z 4) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A working CyberWorks central service: source keys, ingest API, event store, detection rules, alerts with
e-mail/SMS, retention and the Noc panel, behind mikroapps sign-in limited to our team.

**Architecture:** New single-app repo `/Users/konrad/Projects/cyberworks`, bootstrapped from KanbanWorks' skeleton
(Next.js App Router, Drizzle + Postgres, pg-boss worker, OIDC via `openid-client`, shadcn/ui Noc, i18n `pl`).
Ingest writes events and per-minute traffic rows; a pg-boss job evaluates pure rule functions over recent windows
and upserts grouped alerts; notifications go through pg-boss jobs.

**Tech Stack:** TypeScript strict, ESM, Node 22, pnpm, Next 16, React 19, Tailwind 4 + shadcn/ui, Drizzle 0.45,
postgres.js, pg-boss 12, zod 4, openid-client 6, nodemailer, `maxmind` (mmdb reader), Vitest.

**Spec:** `docs/superpowers/specs/2026-12-13-cyberworks-design.md` (this worktree). Read it before any task.

**Later plans (not in this one):** 2 – `app-kit/security` + portal + Bookworks; 3 – tunnel server, agent, CrowdSec,
Laravel package, wpworks (real IP); 4 – remaining four apps and further servers. This plan freezes the ingest
contract (Task 3) that plans 2–4 build on.

## Global Constraints

- UI only in Polish, texts in `src/i18n/pl.ts` (modules), never hard-coded in components. Code, identifiers, comments, commits in English.
- Times stored and sent in UTC (ISO 8601 with `Z`); displayed in `Europe/Warsaw`; zone math via a DST-aware library (`date-fns-tz` as in KanbanWorks), never fixed offsets.
- Tokens only from `src/app/globals.css` (copied from the portal's Noc block); no hex values or Tailwind palette classes in components; text contrast ≥ 4.5:1; visible focus; reduced-motion respected.
- Never store e-mails, passwords, tokens, cookies, request bodies in events. Account without `sub` → `actor.key` = HMAC-SHA256 hex (computed by the source).
- Retention: events with IP/account 90 days; traffic counts without IP 13 months; alerts 13 months (their events reduced to a summary after 90 days).
- Ingest: batch 1–500 events; `occurredAt` ≤ 7 days old and ≤ 5 min in the future; `attributes` ≤ 4 KiB JSON; unknown top-level fields rejected.
- Panel access: OIDC `organization_id` must equal `CYBERWORKS_ORGANIZATION_ID` AND `sub` must be in `operators`; one role.
- Secrets only in env (`.env` local, Railway variables); `.env.example` lists names without values.
- Local DB: docker compose Postgres 17 on port **54338**, user/password/db `cyberworks`; app dev port **5100**.

## Review Focus

1. Same batch sent twice / partially accepted batch retried → no duplicate events, response per event (`duplicate`). Test in Task 4.
2. IPv4-mapped IPv6 (`::ffff:1.2.3.4`), uppercase IPv6, and garbage in `ip` → normalised or rejected per event, never a crash; rules key on the normalised form. Test in Task 3.
3. One source floods (e.g. 50 000 `auth.login.failure` in 10 min) → exactly one open alert per (rule, key) whose count grows; notification sent once, not per evaluation. Test in Task 7.
4. Secrets slipping into `attributes` (keys like `password`, `token`, `email`, `authorization`, `cookie`, case-insensitive, nested) → event rejected with `forbidden_attribute`. Test in Task 3.
5. "Outside 07–21" escalation and the 07:00 digest across the DST change (last Sunday of March/October) → evaluated in Europe/Warsaw local time. Test in Task 8.

---

### Task 1: Repository skeleton

**Files:**
- Create: `/Users/konrad/Projects/cyberworks/` by copying from `/Users/konrad/Projects/kanbanworks`: `package.json` (renamed, deps trimmed to the Tech Stack), `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `components.json`, `vitest.config.ts`, `drizzle.config.ts`, `docker-compose.yml` (port 54339, `cyberworks`), `src/app/globals.css`, `src/app/layout.tsx`, `src/components/ui/*`, `src/components/shell/*` (no domain palettes), `src/components/world/*`, `src/lib/utils.ts`, `src/i18n/index.ts` (+ empty `pl.ts` modules), `src/db/client.ts`, `src/db/migrate.ts`, `src/jobs/boss.ts`, `src/jobs/shutdown.ts`, `src/test/{setup,global-setup,db,server-only-stub}.ts`, `CLAUDE.md` (short: stack, rules above), `.env.example`, `.gitignore`.
- Create: `src/app/(app)/page.tsx` placeholder „Przegląd”, `src/jobs/worker.ts` (boss start, no jobs yet).
- Test: `src/app/smoke.test.ts`, `src/i18n/index.test.ts` (copied)

No KanbanWorks domain code (boards, cards, platform, mikroapps webhooks, app-kit vendoring – CyberWorks is not a platform app with resources).

- [ ] **Step 1:** `git init`, copy files, rename every `kanbanworks`/`kw_` identifier to `cyberworks`/`cw_`.
- [ ] **Step 2:** `pnpm install && pnpm db:up && pnpm typecheck && pnpm test` → all green.
- [ ] **Step 3:** `pnpm dev` → `http://localhost:5100` renders the shell in Noc with title „CyberWorks”.
- [ ] **Step 4: Commit** `chore: bootstrap CyberWorks from the KanbanWorks skeleton`

### Task 2: Schema

**Files:**
- Create: `src/db/schema.ts`, migration via `pnpm db:generate`
- Test: `src/db/schema.test.ts`

**Interfaces – Produces** (Drizzle tables, `casing: "snake_case"`, all timestamps `timestamptz`):
- `operators { subject text pk, name text, addedAt, addedBy text null }`
- `sources { id uuid pk, name text unique, kind 'app'|'server', environment text, expectedIntervalSeconds int default 60, trapPaths text[] (null = default list), lastSeenAt null, agentVersion text null, droppedTotal bigint default 0, createdAt, disabledAt null }`
- `sourceKeys { id uuid pk, sourceId fk, keyHash text unique (sha256 hex), prefix text (first 8 chars, for display), createdAt, expiresAt null, revokedAt null }`
- `events { sourceId fk, id uuid, occurredAt, receivedAt, kind text, severity 'info'|'notice'|'warning'|'critical', ip inet null, country char(2) null, asn int null, userAgent text null, actorSub text null, actorKey text null, actorRole text null, target text null, attributes jsonb default {} } pk (sourceId, id)`; indexes `(kind, occurredAt)`, `(ip, occurredAt)`, `(actorSub, occurredAt)`, `(actorKey, occurredAt)`, `(sourceId, occurredAt)`
- `trafficMinutes { sourceId, minute (truncated UTC), status2xx, status3xx, status4xx, status5xx, count401, count403, count404, count429 int, avgMs int, maxMs int } pk (sourceId, minute)`
- `trafficTopIps { sourceId, minute, ip inet, requests int, errors4xx int } pk (sourceId, minute, ip)`
- `alerts { id uuid pk, ruleId text, groupKey text, severity, state 'open'|'acknowledged'|'closed', title text, reason text, firstSeenAt, lastSeenAt, eventCount int, sourceIds uuid[], acknowledgedBy text null, closedBy text null, note text null, summary jsonb null, notifiedSeverity text null }`; partial unique index `(ruleId, groupKey) where state <> 'closed'`
- `alertEvents { alertId fk, sourceId, eventId } pk (alertId, sourceId, eventId)` (max 200 per alert)
- `ruleSettings { ruleId pk, enabled bool, params jsonb }`
- `mutes { id uuid pk, ruleId text, groupKey text, until null, reason text, createdBy text, createdAt }`
- `recipients { id uuid pk, name, email null, phone null (E.164), smsCritical bool, emailAll bool, digest bool }`
- `settings { key text pk, value jsonb }` (keys: `tunnelIps`, `allowedIps`)
- `ruleRuns { id serial pk, startedAt, finishedAt null, error text null }`

- [ ] **Step 1:** test asserts the partial unique index rejects a second open alert for the same `(ruleId, groupKey)` and allows one after closing.
- [ ] **Step 2:** run → FAIL (no tables). **Step 3:** write schema, generate migration. **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(db): CyberWorks schema`

### Task 3: Event contract and validation

**Files:**
- Create: `src/server/ingest/contract.ts`, `src/server/ingest/ip.ts`
- Test: `src/server/ingest/contract.test.ts`, `src/server/ingest/ip.test.ts`

**Interfaces – Produces:**
- `EVENT_KINDS` = `auth.login.success`, `auth.login.failure`, `auth.lockout`, `auth.token.rejected`, `auth.role.changed`, `auth.admin.granted`, `webhook.signature.invalid`, `data.export`, `http.summary`, `http.suspicious_path`, `ssh.login.success`, `ssh.login.failure`, `ssh.sftp.login.success`, `ssh.sftp.login.failure`, `vpn.session.start`, `vpn.session.end`, `crowdsec.decision`, `panel.login`, `panel.setting.changed`; plus any `custom.<name>` matching `^custom\.[a-z][a-z0-9_.]{0,62}$`.
- `type IngestEvent = { id: string; occurredAt: string; kind: string; severity?: Severity; ip?: string; userAgent?: string; actor?: { sub?: string; key?: string; role?: string; name?: string }; target?: string; attributes?: Record<string, unknown> }`
- `parseBatch(body: unknown, now: Date): { events: NormalisedEvent[]; rejected: { index: number; id?: string; reason: RejectReason }[] } | { error: "invalid_batch" }`
- `RejectReason = "invalid_entry" | "unknown_kind" | "invalid_time" | "invalid_ip" | "attributes_too_large" | "forbidden_attribute"`
- `http.summary` attributes schema: `{ minute, status: {2xx,3xx,4xx,5xx}, counts: {401,403,404,429}, avgMs, maxMs, topIps: [{ ip, requests, errors4xx }] (≤ 20) }`; `data.export` needs `attributes.records` int; `crowdsec.decision` needs `attributes.scenario`, `attributes.duration`; `actor.key` must be 64 hex chars.
- `normaliseIp(raw: string): string | null` – strips `::ffff:` mapping, lowercases, validates with `node:net` `isIP`.

- [ ] **Step 1: Write failing tests:** a valid mixed batch parses; 501 events → `invalid_batch`; event 8 days old → `invalid_time`; `attributes: { user: { Password: "x" } }` → `forbidden_attribute`; forbidden keys set = `password, passwd, secret, token, authorization, cookie, email, e-mail, session` (case-insensitive, any depth); 5 KiB attributes → `attributes_too_large`; `::ffff:10.0.0.1` → `10.0.0.1`; `not-an-ip` → `invalid_ip`; unknown top-level field → `invalid_entry`; `custom.backup.done` accepted, `custom.` rejected.
- [ ] **Step 2:** run → FAIL. **Step 3:** implement with zod 4 strict objects. **Step 4:** run → PASS.
- [ ] **Step 5: Commit** `feat(ingest): event contract and validation`

### Task 4: Source keys and ingest endpoints

**Files:**
- Create: `src/server/sources/keys.ts`, `src/server/sources/service.ts`, `src/server/ingest/store.ts`, `src/server/ingest/geo.ts`, `src/server/ingest/rate-limit.ts`, `src/app/api/ingest/events/route.ts`, `src/app/api/ingest/heartbeat/route.ts`
- Test: `src/server/sources/keys.test.ts`, `src/server/ingest/store.test.ts`, `src/app/api/ingest/ingest.test.ts`

**Interfaces – Consumes:** `parseBatch`, schema. **Produces:**
- `createSource(input: { name; kind; environment; expectedIntervalSeconds? }): Promise<{ source: Source; key: string }>`
- `rotateKey(sourceId): Promise<{ key: string }>` (previous active key gets `expiresAt = now + 24h`), `revokeKey(keyId)`
- `authenticateKey(authorizationHeader: string | null, now: Date): Promise<Source | null>` – `Bearer cw_<43 base64url chars>`, lookup by sha256, rejects revoked/expired/disabled.
- `storeEvents(sourceId, events: NormalisedEvent[]): Promise<{ id; status: "accepted" | "duplicate" }[]>` – `INSERT … ON CONFLICT (source_id, id) DO NOTHING RETURNING id`; `http.summary` events are additionally upserted into `trafficMinutes`/`trafficTopIps` (and not stored in `events` past 90 days – they are normal events).
- `lookupGeo(ip): { country: string | null; asn: number | null }` – `maxmind` readers for DB-IP Lite country + ASN mmdb at `GEOIP_DIR`; returns nulls when files are absent (logged once).
- `POST /api/ingest/events` → `200 { results: [{ id, status: "accepted"|"duplicate"|"rejected", reason? }] }` in request order; `400 invalid_batch`; `401`; `429` with `Retry-After`. Limit 600 requests/min per source (in-memory fixed window).
- `POST /api/ingest/heartbeat` `{ version: string, dropped: int ≥ 0 }` → sets `lastSeenAt`, `agentVersion`, adds to `droppedTotal`; when `dropped > 0` stores an internal event `custom.source.dropped`.

- [ ] **Step 1: Failing tests:** key round-trip; rotated key works for 24 h then fails; revoked fails; same batch twice → second all `duplicate`; mixed valid/invalid → per-index results in order; event `sourceId` always from the key even if the body has a `source` field (→ `invalid_entry`); `http.summary` creates a `trafficMinutes` row; 601st request in a minute → 429.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(ingest): source keys and ingest endpoints`

### Task 5: Operator sign-in

**Files:**
- Create: `src/server/auth/*` adapted from KanbanWorks (`oidc.ts`, `config.ts`, `claims.ts`, `session.ts`, `service.ts`, `sign-in.ts`, `return-to.ts`, `backchannel.ts`, `tokens.ts`), `src/server/auth/operators.ts`, `src/cli/operators.ts`, `src/app/api/auth/*`, `src/app/(auth)/*`, `src/proxy.ts`
- Test: `src/server/auth/operators.test.ts`, `src/server/auth/sign-in.test.ts` (with KanbanWorks' `src/test/fake-issuer.ts`)

**Interfaces – Produces:**
- `resolveOperatorAccess(identity: Identity): Promise<{ ok: true; operator } | { ok: false; reason: "wrong_organization" | "not_operator" }>` – bootstrap: when `operators` is empty and `identity.sub === CYBERWORKS_BOOTSTRAP_SUBJECT`, insert it.
- `requireOperator(): Promise<SessionContext>` for every page and server action; `SESSION_COOKIE = "cw_session"`.
- CLI `pnpm operators add <sub> <name>` / `remove <sub>` / `list`.
- Successful sign-in stores an internal `panel.login` event (internal source `cyberworks`, created by migration seed); a denied one stores `auth.login.failure` with `attributes.reason`.

- [ ] **Step 1: Failing tests:** other organization → `wrong_organization`; right org, unknown sub → `not_operator`; bootstrap on empty table; bootstrap ignored once a row exists; denied sign-in shows the Polish page „Brak dostępu” and stores the failure event.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(auth): operator-only sign-in through mikroapps`

### Task 6: Rule engine and starter rules

**Files:**
- Create: `src/server/rules/types.ts`, `src/server/rules/registry.ts`, `src/server/rules/defs/*.ts` (one file per rule), `src/server/rules/window.ts`
- Test: `src/server/rules/defs/*.test.ts` (pure, no DB), `src/server/rules/window.test.ts` (DB)

**Interfaces – Produces:**
- `interface RuleDef<P> { id: string; severity: Severity; defaults: P; paramsSchema: ZodType<P>; windowMinutes: (p: P) => number; evaluate(ctx: RuleContext<P>): Finding[] }`
- `interface Finding { groupKey: string; title: string; reason: string; severity: Severity; eventRefs: { sourceId; eventId }[]; sourceIds: string[] }` – `title`/`reason` are Polish strings built from `pl.ts` templates.
- `RuleContext<P> = { now: Date; params: P; events: EventRow[]; traffic: TrafficRow[]; sources: SourceRow[]; settings: { tunnelIps: string[]; allowedIps: string[] }; history: HistoryReader }` where `HistoryReader.countryFirstSeen(actorSub, country, sinceDays): Promise<boolean>` and `exportMedian(actor, days): Promise<number | null>` are precomputed by `loadWindow` before `evaluate` (keep `evaluate` synchronous and pure).
- `loadWindow(ruleIds: string[], now: Date): Promise<…>` – one query per kind group over `max(windowMinutes)`.

Rules (ids → defaults; spec §8):
`login-failures-account` (≥10/10 min, key `actorSub|actorKey`), `login-failures-ip` (≥20/10 min, ≥2 distinct accounts), `login-success-after-failures` (success within 30 min after ≥5 failures, critical), `admin-new-country` (`actorRole` in owner/admin, country unseen 90 days), `admin-granted` (info; critical when local time outside 07:00–21:00 Europe/Warsaw), `ssh-admin-outside-tunnel` (`ssh.login.success` with ip ∉ `tunnelIps`, critical; disabled while `tunnelIps` is empty), `http-scan-ip` (≥100 of 401/403/404 in 5 min from one ip, from `trafficTopIps`), `trap-paths` (≥5 distinct `http.suspicious_path` targets/5 min/ip), `wp-login-burst` (≥30 `http.suspicious_path` with target `/wp-login.php` or `/xmlrpc.php` and `attributes.method = POST`/5 min/ip), `errors-5xx` (> 5% of requests over 5 min per source, min 100 requests), `webhook-signatures` (≥3/10 min/source), `large-export` (> 3× 30-day median for actor or > 10 000 records), `source-silent` (no heartbeat/event for 3× `expectedIntervalSeconds`), `source-dropping` (`custom.source.dropped` in window, info), `crowdsec-multi-server` (same ip in `crowdsec.decision` from ≥2 sources/24 h, info). IPs in `allowedIps` never trigger ip-keyed rules.

- [ ] **Step 1: Failing tests per rule:** threshold-1 → no finding; threshold → one finding with the expected `groupKey`; allowed IP ignored; `admin-granted` at 06:30 Warsaw on 2027-03-28 (after DST start) → critical, at 12:00 → info.
- [ ] **Step 2:** FAIL. **Step 3:** implement rules. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(rules): rule engine and starter rules`

### Task 7: Alerts and the rules job

**Files:**
- Create: `src/server/alerts/service.ts`, `src/jobs/rules-job.ts`, modify `src/jobs/worker.ts`, `src/jobs/definitions.ts`
- Test: `src/server/alerts/service.test.ts`, `src/jobs/rules-job.test.ts`

**Interfaces – Consumes:** registry, `loadWindow`. **Produces:**
- `applyFindings(ruleId, findings: Finding[], now): Promise<{ opened: AlertId[]; escalated: AlertId[] }>` – for each finding: skip if an active mute matches `(ruleId, groupKey)`; else upsert into the open/acknowledged alert (update `lastSeenAt`, `eventCount += new refs`, `severity = max`, insert `alertEvents` up to 200) or insert a new one. `escalated` = severity rose above `notifiedSeverity`.
- `acknowledge(id, by)`, `close(id, by, note?)`, `mute({ ruleId, groupKey, until?, reason, by })` – each stores `panel.setting.changed`.
- Job `rules.run` scheduled every minute (`* * * * *`, singleton); records `ruleRuns`; enqueues `alerts.notify` for opened and escalated ids.

- [ ] **Step 1: Failing tests:** 50 000 failures across 3 runs → 1 alert, `eventCount` grows, `alertEvents` capped at 200, `alerts.notify` enqueued once; muted key → no alert; after close a new finding opens a new alert; severity info→critical → escalated.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(alerts): grouped alerts and the rules job`

### Task 8: Notifications and the morning digest

**Files:**
- Create: `src/server/notify/email.ts` (from KanbanWorks `src/server/email/*` incl. memory transport), `src/server/notify/sms.ts` (port of Bookworks `packages/notifications/src/smsapi/client.ts` + `phone.ts` + `errors.ts`, only `sendSms`), `src/server/notify/alerts.ts`, `src/server/notify/digest.ts`
- Test: `src/server/notify/alerts.test.ts`, `src/server/notify/digest.test.ts`

**Interfaces – Produces:**
- Job `alerts.notify { alertId }` → e-mail to recipients with `emailAll`; SMS to `smsCritical` recipients only when severity is `critical`; sets `notifiedSeverity`. SMS text ≤ 160 GSM chars: `CyberWorks: <title>. <panel URL>/alarmy/<id>`.
- Job `digest.send` scheduled `0 7 * * *` with `tz: "Europe/Warsaw"` → one e-mail per `digest` recipient: open alerts, new alerts in last 24 h, silent sources, top 5 IPs by 4xx.
- Env: `SMSAPI_TOKEN`, `SMSAPI_SENDER`, `SMTP_*` (as KanbanWorks), `CYBERWORKS_PUBLIC_URL`.

- [ ] **Step 1: Failing tests (memory transport, fake fetch):** warning alert → e-mail, no SMS; critical → both; second run for the same severity → nothing; digest covers exactly 24 h in Warsaw time on 2027-10-31 (25-hour day).
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(notify): alert e-mail/SMS and morning digest`

### Task 9: Retention and self-health

**Files:**
- Create: `src/jobs/retention-job.ts`, `src/app/api/health/route.ts`
- Test: `src/jobs/retention-job.test.ts`, `src/app/api/health/health.test.ts`

**Interfaces – Produces:**
- Job `retention.run` daily `30 3 * * *` Warsaw: delete `events` with `occurredAt < now − 90 d` (first, for alerts that reference them, write `alerts.summary = { kinds: {kind: count}, ips: top 10, firstAt, lastAt }` and delete their `alertEvents`); delete `trafficTopIps` older than 90 d; delete `trafficMinutes`, closed `alerts` and `ruleRuns` older than 13 months.
- `GET /api/health` → `200 { db: "ok", rules: "ok" }` when DB answers and the last finished `ruleRuns` is < 5 min old; else `503` with the failing part. No auth, no data. README documents pointing an external dead-man monitor (e.g. Healthchecks.io / Better Stack) at it.

- [ ] **Step 1: Failing tests:** 91-day-old event deleted and its alert gets a summary; 89-day-old kept; health 503 when last run is 6 min old.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(ops): retention and health endpoint`

### Task 10: Panel

**Files:**
- Create under `src/app/(app)/`: `page.tsx` (Przegląd), `alarmy/page.tsx`, `alarmy/[id]/page.tsx`, `zdarzenia/page.tsx`, `zrodla/page.tsx`, `zrodla/[id]/page.tsx`, `reguly/page.tsx`, `ustawienia/page.tsx`, `actions.ts`; `src/server/queries/*.ts` (read models); `src/components/{overview,alerts,events,sources,rules,settings}/*`; `src/i18n/modules/*.ts`
- Test: `src/server/queries/*.test.ts`, `src/app/(app)/actions.test.ts`

**Interfaces – Consumes:** everything above. **Produces** (screens per spec §10):
- Przegląd: open alerts by severity, source status (`żyje` / `milczy` / `porzuca`), 24 h chart of requests and 4xx/5xx from `trafficMinutes` (KanbanWorks' chart approach or plain SVG – follow the dataviz rules), top 5 IPs.
- Alarmy: filter state/severity; detail with reason, event timeline (`alertEvents` or `summary`), buttons Potwierdź / Zamknij (z notatką) / Wycisz (czas: 1 h, 24 h, 7 dni, na stałe + powód).
- Zdarzenia: filters source, kind, ip, actor (`sub` or `key`), time range; keyset pagination 50; clicking an IP → filter by that IP.
- Źródła: create (name, kind, environment, interval) → key shown once in a dialog with copy button and install snippet (curl example for now; plans 2–3 add package/agent snippets); rotate/revoke; last seen, version, dropped.
- Reguły: per rule enable + params form generated from `paramsSchema`; list of mutes with delete.
- Ustawienia: recipients CRUD (E.164 phone validation), `tunnelIps`, `allowedIps` (IP or CIDR list).
- Every action: `requireOperator()`, zod input, stores `panel.setting.changed`.

- [ ] **Step 1: Failing tests:** query for source status; events filter by ip returns only that ip with stable cursor; creating a source returns the key once and the next read never exposes it; actions refuse without operator session.
- [ ] **Step 2:** FAIL. **Step 3:** implement queries, actions, screens. **Step 4:** PASS; `pnpm typecheck`.
- [ ] **Step 5:** Run the app, sign in through the local portal (:3100) and compare each screen with the portal mock „W aplikacji” (`/Users/konrad/Projects/microapps/docs/design/noc.html`); send a sample batch with curl and see it in Zdarzenia and an alert in Alarmy.
- [ ] **Step 6: Commit** `feat(panel): overview, alerts, events, sources, rules, settings`

### Task 11: Ingest documentation and deploy notes

**Files:**
- Create: `docs/ingest-api.md` (contract from Task 3/4: auth, endpoints, every kind with required attributes, limits, retry rules – accepted/duplicate → done, rejected → do not retry, 429/5xx → back off and retry the batch; curl, PHP and Python examples), `README.md` (running locally, env, operators CLI, health monitor, Railway: web + worker services, region Amsterdam, `GEOIP_DIR` download step for DB-IP Lite with attribution).
- Test: `src/app/api/ingest/docs.test.ts` – every `EVENT_KINDS` entry appears in `docs/ingest-api.md`.

- [ ] **Step 1:** failing doc test. **Step 2:** write docs. **Step 3:** PASS.
- [ ] **Step 4: Commit** `docs: ingest API and operations`

**Not in this plan (owner actions):** registering `cyberworks` in the portal (`pnpm apps:upsert`), creating the internal company and enabling the app there, creating the Railway services. Listed in README; the executor reports them at the end instead of doing them.
