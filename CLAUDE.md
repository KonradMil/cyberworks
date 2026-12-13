# CyberWorks – monitoring bezpieczeństwa usług mikroapps (narzędzie wewnętrzne)

Centrala zbiera zdarzenia bezpieczeństwa z aplikacji mikroapps i serwerów, wykrywa podejrzane wzorce regułami i
wysyła alarmy (e-mail, SMS). Panel tylko dla naszego zespołu. Projekt i plan (w worktree mikroapps
`.claude/worktrees/cybersec-monitoring-app-09e7dd`): `docs/superpowers/specs/2026-12-13-watchworks-design.md`,
`docs/superpowers/plans/2026-12-13-watchworks-central.md`.
Szkielet przejęty z KanbanWorks (`/Users/konrad/Projects/kanbanworks`) – tam szukaj wzorców.

## Stos

- Jedna aplikacja Next.js 16 (App Router) w korzeniu repo, pakiet `cyberworks`, pnpm, Node 22, TypeScript strict, ESM.
- Postgres 17 + Drizzle 0.45 + postgres.js (migracje SQL w `src/db/migrations`), pg-boss 12 (osobny proces
  `pnpm worker`), zod 4, openid-client 6, nodemailer, `maxmind`, Vitest.
- Tailwind 4 + shadcn/ui (Radix) w wyglądzie „Noc”, tylko ciemny motyw (`<html class="dark">`). Zatwierdzony wygląd:
  makieta portalu `/Users/konrad/Projects/microapps/docs/design/noc.html` (ekran „W aplikacji”).

## Zasady (Global Constraints)

- Interfejs tylko po polsku, teksty w `src/i18n` (`pl.ts` + `modules/<moduł>.ts`), nigdy na sztywno w komponentach.
  Kod, identyfikatory, komentarze i commity po angielsku.
- Czas: zapis i API w UTC (ISO 8601 z `Z`); wyświetlanie w `Europe/Warsaw`; obliczenia na strefach przez bibliotekę
  znającą DST (`date-fns-tz`), nigdy stałe przesunięcia.
- Tokeny tylko z `src/app/globals.css` (wspólny blok Noc skopiowany z portalu + mały blok CyberWorks: `--signal`,
  `--glow`, `--shell-top`); żadnych hexów ani klas palety Tailwinda w komponentach; kontrast tekstu ≥ 4.5:1
  (`src/lib/app-accents.test.ts`), widoczny fokus, ruch tylko bez `prefers-reduced-motion`.
- W zdarzeniach nigdy e-maili, haseł, tokenów, ciasteczek ani treści żądań. Konto bez `sub` → `actor.key` =
  HMAC-SHA256 hex (liczony przez źródło).
- Retencja: zdarzenia z IP/kontem 90 dni; liczniki ruchu bez IP 13 miesięcy; alarmy 13 miesięcy (ich zdarzenia po
  90 dniach zredukowane do podsumowania).
- Przyjmowanie: partia 1–500 zdarzeń; `occurredAt` najwyżej 7 dni wstecz i 5 min w przód; `attributes` ≤ 4 KiB JSON;
  nieznane pola najwyższego poziomu odrzucane.
- Dostęp do panelu: `organization_id` z OIDC musi równać się `CYBERWORKS_ORGANIZATION_ID` ORAZ `sub` musi być
  w `operators`; jedna rola.
- Sekrety tylko w zmiennych środowiskowych (`.env` lokalnie, zmienne Railway); `.env.example` wymienia nazwy bez wartości.
- Lokalna baza: docker compose, Postgres 17 na porcie **54338**, użytkownik/hasło/baza `cyberworks` (`pnpm db:up`;
  testy w osobnej bazie `cyberworks_test`, tworzonej i migrowanej przez `src/test/global-setup.ts`). Aplikacja na
  porcie **3500** (`pnpm dev`).

## Układ

- `src/app` – strony (`(app)/` = panel w powłoce), `globals.css`, `layout.tsx`.
- `src/components/ui/*` – klocki shadcn w Noc (kopie z portalu przez KanbanWorks); `src/components/world/*` –
  `AppMark`, `Panel` (kopie z portalu, zmiana najpierw tam); `src/components/shell/*` – powłoka (`RailShell`,
  `PageContainer`/`PageHeader`, nawigacja w `nav.ts`).
- `src/i18n` – teksty; `src/lib/utils.ts` – `cn`, `SEGMENTED`/`SEGMENT`/`SELECTED_CONTROL`.
- `src/db` – klient (`client.ts`), schemat (`schema.ts`), migracje (`migrate.ts`, `migrations/`).
- `src/jobs` – pg-boss (`boss.ts`, `definitions.ts`), proces `worker.ts`, ograniczone zamykanie (`shutdown.ts`).
- `src/test` – konfiguracja Vitest (`setup.ts`, `global-setup.ts`, `db.ts`).
- Polecenia: `pnpm dev`, `pnpm worker`, `pnpm test`, `pnpm typecheck`, `pnpm db:up`, `pnpm db:generate`, `pnpm db:migrate`.
