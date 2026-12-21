# CyberWorks

Wewnętrzne narzędzie zespołu mikroapps do monitoringu bezpieczeństwa. Centrala przyjmuje zdarzenia bezpieczeństwa
z aplikacji mikroapps i serwerów (logowania, odrzucone tokeny, złe podpisy webhooków, eksporty, podsumowania ruchu
HTTP, logowania SSH, decyzje CrowdSec …), wykrywa podejrzane wzorce regułami i wysyła alarmy e-mailem (wszystkie)
i SMS-em (krytyczne). Panel (wygląd „Noc”, tylko po polsku) jest dostępny wyłącznie dla operatorów z naszego zespołu,
z logowaniem przez portal mikroapps.

- Kontrakt dla źródeł (klucze, endpointy, rodzaje zdarzeń, limity, ponawianie, przykłady curl/PHP/Python):
  **[docs/ingest-api.md](docs/ingest-api.md)**.
- Projekt i plan: [docs/superpowers/specs/2026-12-13-cyberworks-design.md](docs/superpowers/specs/2026-12-13-cyberworks-design.md),
  [docs/superpowers/plans/2026-12-13-cyberworks-central.md](docs/superpowers/plans/2026-12-13-cyberworks-central.md).
- Zasady pracy w repozytorium: [CLAUDE.md](CLAUDE.md).

## Spis treści

1. [Składniki](#składniki)
2. [Uruchomienie lokalne](#uruchomienie-lokalne)
3. [Zmienne środowiskowe](#zmienne-środowiskowe)
4. [Dostęp do panelu i operatorzy](#dostęp-do-panelu-i-operatorzy)
5. [Rejestracja w portalu mikroapps (właściciel)](#rejestracja-w-portalu-mikroapps-właściciel)
6. [Zadania w tle](#zadania-w-tle)
7. [Przechowywanie danych](#przechowywanie-danych)
8. [Pilnowanie samej centrali](#pilnowanie-samej-centrali)
9. [GeoIP (DB-IP Lite)](#geoip-db-ip-lite)
10. [Wdrożenie na Railway](#wdrożenie-na-railway)

## Składniki

| Część | Gdzie | Uruchomienie |
|---|---|---|
| Aplikacja webowa: panel, API przyjmowania (`/api/ingest/*`), logowanie (`/api/auth/*`), zdrowie (`/api/health`) | `src/app`, `src/server` | `pnpm dev` / `pnpm build` + `pnpm start` |
| Worker zadań w tle (pg-boss): reguły, powiadomienia, podsumowanie dzienne, retencja | `src/jobs` | `pnpm worker` |
| Baza Postgres 17 (Drizzle, migracje SQL w `src/db/migrations`; pg-boss trzyma kolejki w tej samej bazie) | `src/db` | `pnpm db:up`, `pnpm db:migrate` |
| CLI operatorów panelu | `src/cli/operators.ts` | `pnpm operators …` |

Stos: Next.js 16 (App Router), React 19, TypeScript strict, Node 22, pnpm, Drizzle 0.45 + postgres.js, pg-boss 12,
zod 4, openid-client 6, nodemailer, `maxmind`, Tailwind 4 + shadcn/ui, Vitest.

## Uruchomienie lokalne

Wymagania: Node 22, pnpm 10, Docker.

```bash
pnpm install
cp .env.example .env          # uzupełnij wartości – opis zmiennych w pliku i niżej
pnpm db:up                    # Postgres 17 na localhost:54338 (użytkownik/hasło/baza: cyberworks)
pnpm db:migrate               # migracje z src/db/migrations
pnpm dev                      # panel i API na http://localhost:5100
pnpm worker                   # w osobnym terminalu: reguły, powiadomienia, retencja
```

- **Baza.** `pnpm db:up` uruchamia usługę `cyberworks-db` z `docker-compose.yml` (kontener `cyberworks-db`, wolumen
  `cyberworks-pgdata`) na porcie **54338** (54339 zajmuje baza portalu). Inny port: `CYBERWORKS_DB_PORT=… pnpm db:up`
  i ten sam port w `DATABASE_URL`. `pnpm db:down` zatrzymuje kontener.
- **Uwaga – sieci Dockera.** Na maszynie z wieloma projektami `pnpm db:up` może się nie udać z błędem
  „all predefined address pools have been fully subnetted” (docker compose tworzy własną sieć, a pula adresów
  Dockera się wyczerpała). Wtedy usuń nieużywane sieci (`docker network prune` – usuwa sieci wszystkich projektów,
  które nie mają działających kontenerów) albo uruchom bazę bez compose, w domyślnej sieci:

  ```bash
  docker run -d --name cyberworks-db -p 54338:5432 \
    -e POSTGRES_USER=cyberworks -e POSTGRES_PASSWORD=cyberworks -e POSTGRES_DB=cyberworks \
    -v cyberworks-pgdata:/var/lib/postgresql/data postgres:17
  ```

- **Logowanie lokalnie** wymaga działającego portalu mikroapps na :3100 (repozytorium
  `/Users/konrad/Projects/microapps`: `pnpm dev` + `pnpm worker`, wcześniej `pnpm dev:seed`) i CyberWorks
  zarejestrowanego tam jako aplikacja (patrz [Rejestracja w portalu](#rejestracja-w-portalu-mikroapps-właściciel);
  lokalnie `APP_URL=http://localhost:5100`, `OIDC_ISSUER=http://localhost:3100/oidc`, `OIDC_CLIENT_ID=cyberworks`).
- **E-mail lokalnie**: Mailpit z konfiguracji mikroapps/Bookworks już działa na tej maszynie (SMTP `localhost:54325`,
  podgląd http://localhost:54326) – `docker-compose.yml` go nie uruchamia.
- **Pierwsze zdarzenia**: w panelu „Źródła” dodaj źródło; okno z kluczem pokazuje gotowe polecenie `curl`
  (zdarzenie `custom.test`). Pełny kontrakt: [docs/ingest-api.md](docs/ingest-api.md).

Polecenia:

| Polecenie | Co robi |
|---|---|
| `pnpm dev` | serwer deweloperski Next.js na porcie `PORT` (domyślnie 5100) |
| `pnpm build` / `pnpm start` | build produkcyjny / start (port `PORT`, domyślnie 5100) |
| `pnpm worker` | worker pg-boss (osobny proces) |
| `pnpm operators add <sub> <nazwa…>` / `remove <sub>` / `list` | operatorzy panelu |
| `pnpm test` | testy Vitest (z bazą testową, niżej) |
| `pnpm typecheck` | `tsc --noEmit` |
| `pnpm db:up` / `pnpm db:down` | baza w Dockerze |
| `pnpm db:migrate` | stosuje migracje (`DATABASE_URL`) |
| `pnpm db:generate` | generuje migrację ze zmian w `src/db/schema.ts` |

**Testy** korzystają z osobnej bazy: `TEST_DATABASE_URL`, a bez niej `<baza z DATABASE_URL>_test`. Baza jest tworzona
i migrowana automatycznie (`src/test/global-setup.ts`); pliki testów biegną po kolei. Kilku agentów równolegle → każdy
z własną bazą (`…/cyberworks_test_<agent>`).

## Zmienne środowiskowe

Pełna lista z opisami, **bez wartości**: [`.env.example`](.env.example). Lokalnie wartości są w `.env` (poza
repozytorium), na produkcji w zmiennych Railway. Sekretów nie commitujemy.

| Grupa | Zmienne |
|---|---|
| Baza | `DATABASE_URL`, `TEST_DATABASE_URL` (testy) |
| Dev (opcjonalne) | `NEXT_DIST_DIR`, `NEXT_ALLOWED_DEV_ORIGINS` |
| GeoIP | `GEOIP_DIR` – katalog z plikami mmdb DB-IP Lite ([niżej](#geoip-db-ip-lite)) |
| Szyfrowanie | `CREDENTIALS_KEY` – 32 bajty base64 (sesje, pieczętowane ciasteczka logowania) |
| Logowanie (OIDC) | `APP_URL`, `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`; opcjonalnie `MIKROAPPS_URL`, `OIDC_REDIRECT_URI`, `OIDC_POST_LOGOUT_REDIRECT_URI` |
| Adres klienta | `TRUSTED_PROXY_HOPS` – liczba zaufanych pośredników dopisujących się do `X-Forwarded-For` (0 = brak; na produkcji ustaw zawsze) |
| Dostęp do panelu | `CYBERWORKS_ORGANIZATION_ID`, `CYBERWORKS_BOOTSTRAP_SUBJECT` |
| Powiadomienia | `CYBERWORKS_PUBLIC_URL` (linki w e-mailach i SMS, domyślnie `APP_URL`), `APPMAILER_API_URL` + `APPMAILER_API_KEY` (produkcja) albo `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (lokalnie), `MAIL_FROM`, `SMSAPI_TOKEN`, `SMSAPI_SENDER` |
| SMS przez SmsWorks (opcjonalnie) | `SMS_TRANSPORT` (`direct` – domyślnie, albo `smsworks`), `CYBERWORKS_SMS_ORGANIZATION_ID` (domyślnie `CYBERWORKS_ORGANIZATION_ID`), opcjonalnie `PLATFORM_API_AUDIENCE` ([niżej](#sms-przez-smsworks-opcjonalnie)) |

Web i worker korzystają z tego samego `.env` / tych samych zmiennych. Worker **nie wystartuje** (kod wyjścia 1,
komunikat z nazwami brakujących zmiennych, bez wartości) bez: kompletnego transportu e-mail, `MAIL_FROM`, adresu do
linków (`CYBERWORKS_PUBLIC_URL` / `APP_URL`) oraz `SMSAPI_TOKEN`, gdy którykolwiek odbiorca ma włączone SMS. Transport
wybiera `selectMailTransport` (`src/server/notify/email.ts`): ustawione oba `APPMAILER_API_URL` i `APPMAILER_API_KEY`
→ API AppMailer przez HTTPS (produkcja – Railway blokuje wychodzący SMTP; `SMTP_*` wtedy niepotrzebne); żaden →
SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_PASS` gdy ustawiono `SMTP_USER`); tylko jeden z nich → błąd konfiguracji.
Lokalnie wystarczy wspólny Mailpit (`SMTP_HOST=localhost`, `SMTP_PORT=54325`).

**SMS-y alarmowe idą celowo prosto do SMSAPI, nie przez SmsWorks:** alarmy nie mogą zależeć od ekosystemu
mikroapps, który CyberWorks monitoruje (awaria portalu albo SmsWorks nie może uciszyć alarmu o tej awarii).

## Dostęp do panelu i operatorzy

Uwierzytelnia portal mikroapps (OIDC, `openid-client`), o dostępie decyduje CyberWorks
(`src/server/auth/operators.ts`). Wejść może tylko ktoś, kto spełnia **oba** warunki:

1. firma logowania (`organization.id` z tokenu ID) to `CYBERWORKS_ORGANIZATION_ID`, **oraz**
2. jego `sub` (identyfikator konta w portalu – nigdy e-mail) jest w tabeli `operators`.

Jest jedna rola – każdy operator ma te same prawa. Logowania do panelu (`panel.login`), odmowy
(`auth.login.failure`) i zmiany w panelu (`panel.setting.changed`) są zapisywane jako zdarzenia własnego źródła
`cyberworks`.

**Pierwszy operator**: dopóki tabela `operators` jest pusta, osoba o `sub` = `CYBERWORKS_BOOTSTRAP_SUBJECT`
(z właściwej firmy) zostaje wpuszczona i dopisana jako pierwszy operator. Gdy pierwszy operator już istnieje,
**wyczyść `CYBERWORKS_BOOTSTRAP_SUBJECT`** (pusta wartość w `.env` / usuń zmienną w Railway). Potem listą zarządza się
z linii komend:

```bash
pnpm operators add <sub> Jan Kowalski   # dodaje (albo zmienia nazwę)
pnpm operators remove <sub>             # usuwa i kończy jego sesje
pnpm operators list                     # sub, nazwa, data dodania, kto dodał
```

Na produkcji polecenie musi widzieć bazę produkcyjną: uruchom je w powłoce usługi web na Railway albo lokalnie
z `DATABASE_URL` ustawionym na publiczny adres bazy Railway.

## Rejestracja w portalu mikroapps (właściciel)

Tych kroków nie wykonuje kod CyberWorks – robi je właściciel, raz na środowisko:

1. **Rejestracja klienta OIDC** w repozytorium portalu (`/Users/konrad/Projects/microapps`, kontrakt:
   `docs/integration-guide.md` tam):

   ```bash
   pnpm apps:upsert --key cyberworks --name CyberWorks \
     --launch-url https://<host-cyberworks>/ \
     --redirect-uri https://<host-cyberworks>/api/auth/callback \
     --post-logout-redirect-uri https://<host-cyberworks>/ \
     --backchannel-logout-uri https://<host-cyberworks>/api/auth/backchannel-logout
   ```

   Sekret klienta jest wypisany **raz** → `OIDC_CLIENT_SECRET` w zmiennych CyberWorks. Lokalnie host to
   `http://localhost:5100`. CyberWorks nie przyjmuje webhooków portalu (bez `--webhook-url`).
2. **Wewnętrzna firma**: utwórz w portalu firmę zespołu (albo użyj istniejącej) i włącz CyberWorks **tylko dla niej**.
   Jej identyfikator (UUID) → `CYBERWORKS_ORGANIZATION_ID`. Ukrycie CyberWorks w katalogu aplikacji dla innych firm
   to zmiana po stronie portalu (plan 2).
3. **Zmienne OIDC** w CyberWorks: `APP_URL`, `OIDC_ISSUER` (np. `https://<host-portalu>/oidc`), `OIDC_CLIENT_ID`
   (`cyberworks`), `OIDC_CLIENT_SECRET`, oraz `CYBERWORKS_BOOTSTRAP_SUBJECT` = `sub` pierwszego operatora.
4. Zaloguj się jako pierwszy operator, dodaj pozostałych (`pnpm operators add`), odbiorców powiadomień
   (panel → Ustawienia) i źródła (panel → Źródła).
5. **Źródło ServerWorks**: w panelu → Źródła dodaj źródło o nazwie dokładnie **`serverworks`** (rodzaj: aplikacja);
   jego klucz trafia do `/etc/serverworks/cyberworks-key` na serwerze pośredniczącym (README ServerWorks). Tylko to
   źródło może wysyłać zdarzenia `custom.serverworks.*` – od każdego innego są odrzucane (`reserved_kind`), a reguła
   „Błąd zgłoszony przez ServerWorks” liczy wyłącznie zdarzenia źródła o tej nazwie (jej alarmy mają wagę zdarzenia,
   więc nikt inny nie może podszyć się pod ServerWorks i wysłać SMS-a). Nie zmieniaj nazwy tego źródła.

### SMS przez SmsWorks (opcjonalnie)

Domyślnie (`SMS_TRANSPORT` puste albo `direct`) SMS-y alarmów idą bezpośrednio przez SMSAPI – bez zmian. Z
`SMS_TRANSPORT=smsworks` idą przez SmsWorks i są rozliczane w portalu na firmę operatorów
(`CYBERWORKS_SMS_ORGANIZATION_ID`, domyślnie `CYBERWORKS_ORGANIZATION_ID`); `SMSAPI_TOKEN` zostaje wymagany jako
zapas. Przed przełączeniem, w repozytorium portalu:

1. `pnpm apps:upsert --key cyberworks … --api-base-url https://<host-cyberworks>/api/v1` (pozostałe opcje jak wyżej),
2. `pnpm apps:manifest cyberworks` – portal czyta `GET /api/v1/manifest` (bez zakresów i zasobów, tylko
   `requires: ["smsworks:messages:write"]`) i zapisuje go; bez zapisanego manifestu portal nie wyda tokenu do SmsWorks,
3. włącz **SmsWorks** dla tej samej firmy co CyberWorks.

Zachowanie (`src/server/notify/smsworks.ts`): przyjęty przez SmsWorks → wysłany; odmowa (budżet, limit, numer) →
dostawa SMS nieudana z powodem w `alert_deliveries.reason`, bez wysyłki inną drogą, a odbiorca z adresem e-mail (bez
„wszystkie alarmy”) dostaje alarm e-mailem; SmsWorks niedostępny dla firmy / brak tokenu → od razu SMSAPI; błąd
chwilowy (429/5xx/sieć, portal nie odpowiada) → ponowienie z tym samym kluczem, a w 3. próbie (≈ 1,5 min) SMSAPI.
Pilny alarm nie czeka więc na SmsWorks dłużej; ceną jest możliwy podwójny SMS, gdy SmsWorks jednak wyśle swój.

## Zadania w tle

Worker (`pnpm worker`, `src/jobs/worker.ts`) obsługuje kolejki pg-boss (`src/jobs/definitions.ts`):

| Zadanie | Kiedy | Co robi |
|---|---|---|
| `rules.run` | co minutę (cron `* * * * *`) | ocenia włączone reguły na oknie ostatnich zdarzeń i ruchu, otwiera lub dopisuje alarmy grupowane po (reguła, klucz), kolejkuje powiadomienia; zamknięty alarm nie wraca z tych samych zdarzeń (nowy alarm otwiera dopiero zdarzenie, które dotarło po zamknięciu; reguły ruchu milczą przez swoje okno, „źródło milczy” – do następnego zgłoszenia źródła); przebiegi nigdy się nie nakładają (`exclusive`) |
| `alerts.notify` | po otwarciu lub eskalacji alarmu | e-mail do odbiorców z „wszystkie alarmy”, SMS (SMSAPI) tylko przy alarmach krytycznych; ponawianie błędów chwilowych 5 razy z rosnącym odstępem od 30 s; dziennik dostaw (`alert_deliveries`) chroni przed ponownym wysłaniem tej samej wiadomości |
| `digest.send` | codziennie **07:00 Europe/Warsaw** (cron `0 7 * * *`) | poranne podsumowanie e-mailem: otwarte alarmy, nowe alarmy z okresu, milczące źródła, najaktywniejsze adresy z błędami 4xx; okres od poprzedniej 07:00 czasu lokalnego (23/25 h przy zmianie czasu) |
| `retention.run` | codziennie **03:30 Europe/Warsaw** (cron `30 3 * * *`) | polityka przechowywania (niżej) |

Strefy czasowe liczy pg-boss (`tz`) i `date-fns-tz`, z uwzględnieniem zmiany czasu. Pominięte uruchomienie
`digest.send` / `retention.run` (worker był wyłączony) wykona się raz po jego powrocie.

## Przechowywanie danych

`retention.run` (`src/jobs/retention-job.ts`) usuwa partiami:

| Dane | Okres |
|---|---|
| Zdarzenia (`events` – mają adres IP lub konto) | **90 dni** |
| Najaktywniejsze adresy z ruchu (`traffic_top_ips` – mają adresy IP) | 90 dni |
| Liczniki ruchu bez adresów (`traffic_minutes`) | **13 miesięcy** |
| Zamknięte alarmy (wg ostatniego wystąpienia) i przebiegi reguł (`rule_runs`) | 13 miesięcy |
| Wyciszenia z datą końca (`mutes`) | 30 dni po wygaśnięciu (bezterminowe zostają do usunięcia) |
| Otwarte i potwierdzone alarmy | bez limitu, dopóki nie zostaną zamknięte |
| Wygasłe sesje operatorów i zapamiętane identyfikatory wylogowań | po wygaśnięciu |

Zdarzenia alarmu starsze niż 90 dni nie znikają bez śladu: przed ich usunięciem powiązania alarmu z nimi są
składane do **podsumowania alarmu** (`alerts.summary`: liczba zdarzeń wg rodzaju, 10 najczęstszych adresów z liczbami,
pierwsze i ostatnie wystąpienie). Podsumowanie narasta przy kolejnych przebiegach; powiązania z jeszcze
przechowywanymi zdarzeniami zostają, więc szczegóły alarmu pokazują je dalej.

## Pilnowanie samej centrali

Alarmy CyberWorks nie powiedzą, że CyberWorks nie działa. Do tego służy publiczny endpoint zdrowia
(`src/app/api/health/route.ts`):

```
GET /api/health
200 {"db":"ok","rules":"ok","notify":"ok"}
503 {"db":"ok","rules":"fail","notify":"ok"}     – patrz „rules” niżej
503 {"db":"ok","rules":"ok","notify":"fail"}     – patrz „notify” niżej
503 {"db":"fail","rules":"fail","notify":"fail"} – baza nie odpowiada albo odpowiada wolniej niż 2 s
```

- `rules: fail` – żaden **udany** przebieg `rules.run` nie skończył się w ostatnich 5 minutach (także zaraz po
  wdrożeniu). Udany = okno zdarzeń się wczytało i każda reguła została oceniona; przebieg, w którym nie dało się
  wczytać okna (np. błąd bazy), jest zapisany w `rule_runs` z błędem, ale się nie liczy. `rules` jest też `fail`,
  gdy któraś reguła zgłosiła błąd w każdym przebiegu z ostatnich 10 minut (nazwy reguł i błędy: `rule_runs.failed_rules`
  / `rule_runs.error`, ucięte do 4 KiB).
- `notify: fail` – otwarty lub potwierdzony, niewyciszony alarm czeka na powiadomienie (waga powyżej już
  powiadomionej) dłużej niż 15 minut (SMTP / SMSAPI nie działa albo jest źle ustawione, worker stoi), **albo** żaden
  odbiorca nie ma adresu e-mail z zaznaczonym „E-mail o każdym alarmie”. Ten sam warunek pokazuje czerwony baner na
  stronie Przegląd.

Odpowiedź nie zawiera żadnych danych ani treści błędów, ma `Cache-Control: no-store`.

**Monitor zewnętrzny (dead man's switch)**: skieruj sprawdzenie HTTP zewnętrznej usługi (np. Healthchecks.io albo
Better Stack Uptime) na `https://<host-cyberworks>/api/health` co **1–5 minut** i alarmuj (e-mail / SMS z tej
usługi) przy **każdym kodzie innym niż 200 albo braku odpowiedzi** (timeout). Kod `503` z `"rules":"fail"` oznacza
zwykle, że worker nie działa. Po świeżym wdrożeniu endpoint zwraca `503`, dopóki pierwszy `rules.run` się nie skończy
(około minuty) – i dopóki w panelu nie ma odbiorcy e-maili.

## GeoIP (DB-IP Lite)

Kraj i sieć (ASN) adresu dopisywane są przy przyjęciu zdarzenia z lokalnych plików **DB-IP Lite** w formacie mmdb
(`src/server/ingest/geo.ts`). W katalogu `GEOIP_DIR` aplikacja bierze pierwszy plik `*.mmdb`, którego nazwa zawiera
`country`, i pierwszy zawierający `asn`. Pliki są czytane raz na proces (po podmianie: restart). Bez nich zdarzenia
są zapisywane z `country`/`asn` = `null` (jedno ostrzeżenie w logu), a reguła „administrator z nowego kraju” nie
działa.

Pobranie (DB-IP publikuje nowe pliki co miesiąc; na początku miesiąca bieżący może jeszcze nie istnieć – wtedy weź
poprzedni):

```bash
export GEOIP_DIR=/data/geoip           # lokalnie np. ./.dev/geoip (katalog .dev/ jest w .gitignore)
mkdir -p "$GEOIP_DIR"
MONTH=$(date -u +%Y-%m)
curl -fsSL "https://download.db-ip.com/free/dbip-country-lite-$MONTH.mmdb.gz" | gunzip > "$GEOIP_DIR/dbip-country-lite.mmdb"
curl -fsSL "https://download.db-ip.com/free/dbip-asn-lite-$MONTH.mmdb.gz"     | gunzip > "$GEOIP_DIR/dbip-asn-lite.mmdb"
```

**Licencja i atrybucja**: bazy DB-IP Lite są udostępniane na licencji Creative Commons Attribution 4.0 (CC BY 4.0),
która pozwala na użycie komercyjne pod warunkiem podania źródła. Atrybucja:
[IP Geolocation by DB-IP](https://db-ip.com) (https://db-ip.com). Odświeżaj pliki raz w miesiącu.

## Wdrożenie na Railway

Projekt w obszarze roboczym Railway „Konrad Milewski's Projects”, region **EU West (Amsterdam)**. Kształt:

| Usługa | Polecenie | Uwagi |
|---|---|---|
| **web** | build `pnpm build`, start `pnpm start`, przed wdrożeniem `pnpm db:migrate` | Railway podaje `PORT`; domena publiczna = `APP_URL`. Nie ustawiaj `/api/health` jako health checku wdrożenia Railway: przed pierwszym przebiegiem `rules.run` zwraca `503` |
| **worker** | start `pnpm worker` | ten sam kod i te same zmienne co web; bez domeny publicznej; **dokładnie jedna instancja** (`alerts.notify` zakłada jeden proces workera) |
| **Postgres** | baza Railway | `DATABASE_URL` przez referencję zmiennej w obu usługach |

- Zmienne: wszystkie z [`.env.example`](.env.example) potrzebne na produkcji, ustawione w obu usługach (najlepiej
  jako zmienne współdzielone). `TRUSTED_PROXY_HOPS` ustaw zgodnie z liczbą pośredników przed aplikacją –
  od tego zależą adresy IP logowań do panelu.
- GeoIP: pobierz pliki DB-IP Lite (polecenia wyżej) do katalogu `GEOIP_DIR` w usłudze web – np. na wolumen Railway
  podpięty pod ten katalog albo w kroku budowania – i odświeżaj co miesiąc.
- Limit zapytań API przyjmowania (600/min na źródło) jest liczony w pamięci procesu, więc przy kilku instancjach web
  rośnie proporcjonalnie.
- Po wdrożeniu: monitor zewnętrzny na `/api/health` ([wyżej](#pilnowanie-samej-centrali)), rejestracja w portalu
  ([wyżej](#rejestracja-w-portalu-mikroapps-właściciel)).

Do zrobienia przez właściciela (nie jest częścią kodu): rejestracja `cyberworks` w portalu (`pnpm apps:upsert`),
utworzenie wewnętrznej firmy i włączenie w niej aplikacji, utworzenie usług Railway (web, worker, Postgres) z
zmiennymi, pliki GeoIP, monitor zewnętrzny.
