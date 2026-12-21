# CyberWorks – API przyjmowania zdarzeń

Kontrakt, według którego źródła (ServerWorks – `src/server/cyberworks/client.ts` w jego repozytorium, paczka Laravel,
agent serwerowy, dowolny skrypt) wysyłają zdarzenia bezpieczeństwa do centrali CyberWorks. `@mikroapps/app-kit`
(0.5.1) nie ma modułu `security` – planowana paczka dla aplikacji mikroapps jeszcze nie istnieje, a CyberWorks nie
korzysta z app-kit. Kontrakt jest **zamrożony**: zmiany mogą go tylko rozszerzać
w sposób zgodny wstecz. Źródło prawdy w kodzie: `src/server/ingest/contract.ts` (walidacja),
`src/server/ingest/http.ts` (uwierzytelnianie, limity, błędy), `src/server/ingest/store.ts` (zapis, idempotencja),
`src/app/api/ingest/events/route.ts` i `src/app/api/ingest/heartbeat/route.ts` (endpointy). Ten dokument jest z nimi
zgodny; test `src/app/api/ingest/docs.test.ts` pilnuje, że wymienia każdy rodzaj zdarzenia, wagę, powód odrzucenia
i błąd paczki.

## Spis treści

1. [Źródła i klucze](#1-źródła-i-klucze)
2. [Endpointy](#2-endpointy)
3. [Zdarzenie](#3-zdarzenie)
4. [Rodzaje zdarzeń](#4-rodzaje-zdarzeń)
5. [Zakazane klucze w `attributes`](#5-zakazane-klucze-w-attributes)
6. [Odpowiedzi i ponawianie](#6-odpowiedzi-i-ponawianie)
7. [Limity – zestawienie](#7-limity--zestawienie)
8. [Przykłady: curl, PHP, Python](#8-przykłady)

---

## 1. Źródła i klucze

- **Źródło** to jedna usługa lub serwer (np. `bookworks-prod`, `vps-1`): nazwa, rodzaj (`app` / `server`),
  środowisko i oczekiwany odstęp zgłoszeń (domyślnie 60 s). Tworzy się je w panelu (ekran „Źródła”).
- **Klucz źródła** ma postać `cw_` + 43 znaki base64url (32 losowe bajty), czyli 46 znaków, wzorzec
  `^cw_[A-Za-z0-9_-]{43}$`. Panel pokazuje go **raz**; w bazie leży tylko jego SHA-256 i pierwsze 8 znaków
  (do rozpoznania na liście).
- Każde zapytanie niesie nagłówek `Authorization: Bearer cw_…` (słowo `Bearer` bez względu na wielkość liter).
  Brak nagłówka, zły format, nieznany, unieważniony albo wygasły klucz, a także wyłączone źródło → `401`.
- **Obrót klucza**: panel wydaje nowy klucz, a dotychczasowe aktywne klucze tego źródła działają jeszcze **24 godziny**
  (potem wygasają). W tym czasie podmień klucz w konfiguracji źródła. **Unieważnienie** działa natychmiast.
- Źródło zdarzenia bierze się **z klucza**, nigdy z treści zapytania – źródło nie podszyje się pod inne.
- Klucz to sekret: tylko w zmiennych środowiskowych / pliku konfiguracyjnym źródła, nigdy w repozytorium ani w logach.

## 2. Endpointy

Oba endpointy: metoda `POST`, treść JSON (`Content-Type: application/json`), odpowiedź JSON z
`Cache-Control: no-store`. Kolejność sprawdzeń: klucz (`401`) → limit zapytań (`429`) → rozmiar treści (`413`) →
poprawny JSON i kształt (`400`).

### `POST /api/ingest/events`

Treść: obiekt z **jednym** polem `events` – tablicą **1–500** zdarzeń:

```json
{
  "events": [
    {
      "id": "7d0f3c1e-5a2b-4c8d-9e6f-0a1b2c3d4e5f",
      "occurredAt": "2026-12-13T09:15:02.123Z",
      "kind": "auth.login.failure",
      "severity": "notice",
      "ip": "203.0.113.7",
      "userAgent": "Mozilla/5.0 …",
      "actor": { "key": "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08" },
      "attributes": { "reason": "bad_password" }
    }
  ]
}
```

Cała paczka jest odrzucana (`400 { "error": "invalid_batch" }`, nic nie zapisano), gdy treść nie jest poprawnym
JSON-em w UTF-8, nie jest obiektem (np. goła tablica), nie ma `events`, `events` jest puste lub ma ponad 500 pozycji,
albo obok `events` jest jakiekolwiek inne pole. W przeciwnym razie **każde zdarzenie jest oceniane osobno**:

```json
{
  "results": [
    { "id": "7d0f3c1e-5a2b-4c8d-9e6f-0a1b2c3d4e5f", "status": "accepted" },
    { "id": "1b4e28ba-2fa1-41d2-883f-0016d3cca427", "status": "duplicate" },
    { "id": "6fa459ea-ee8a-4ca4-894e-db77e160355e", "status": "rejected", "reason": "invalid_time" },
    { "status": "rejected", "reason": "invalid_entry" }
  ]
}
```

- `results` ma tyle pozycji co `events`, **w tej samej kolejności** (pozycja _i_ odpowiada zdarzeniu _i_).
- `status`: `accepted` (zapisane), `duplicate` (zdarzenie o tym `id` z tego źródła już było – nic nie zapisano),
  `rejected` (odrzucone, z `reason`, patrz [§6](#6-odpowiedzi-i-ponawianie)).
- `id` w odpowiedzi jest zapisane małymi literami. Odrzucone zdarzenie ma `id` tylko wtedy, gdy wysłane `id` było
  poprawnym UUID.
- Odpowiedź to `200` także wtedy, gdy wszystkie zdarzenia odrzucono.
- Idempotencja: para (źródło, `id`) jest unikalna. Ponowna wysyłka tej samej paczki (albo jej części) zwraca
  `duplicate` dla zapisanych wcześniej zdarzeń i niczego nie dubluje – także liczników ruchu z `http.summary`.
  Powtórzone `id` **w jednej paczce**: pierwsze wystąpienie decyduje, kolejne dostają `duplicate`.
- Każde uwierzytelnione zapytanie z poprawną paczką (nawet z samymi odrzuceniami) liczy się jako zgłoszenie źródła
  (ostatnie zgłoszenie w panelu, reguła „Źródło milczy”).

### `POST /api/ingest/heartbeat`

„Żyję” – wysyłaj **co minutę** (lub częściej niż oczekiwany odstęp źródła), także gdy nie ma zdarzeń.

```json
{ "version": "moj-agent/1.2.0", "dropped": 0 }
```

| Pole | Typ | Zasady |
|---|---|---|
| `version` | tekst | wersja paczki/agenta, 1–64 znaki drukowalne ASCII (0x20–0x7E) |
| `dropped` | liczba całkowita | 0–1 000 000 000: ile zdarzeń źródło **porzuciło od poprzedniego heartbeatu** (np. przepełniony bufor) |

- Żadnych innych pól. Zła treść → `400 { "error": "invalid_batch" }`. Sukces → `200 { "ok": true }`.
- Centrala ustawia ostatnie zgłoszenie i wersję źródła, dodaje `dropped` do sumy porzuconych, a przy `dropped > 0`
  zapisuje własne zdarzenie `custom.source.dropped` (waga `warning`, `attributes: { dropped, version }`), z którego
  działa reguła „Źródło porzuca zdarzenia”. `dropped` to przyrost, nie suma – po udanym heartbeacie wyzeruj licznik.
- Reguła „Źródło milczy” alarmuje, gdy źródło nie zgłosiło się (heartbeat ani paczka zdarzeń) dłużej niż
  3 × oczekiwany odstęp (mnożnik domyślny, zmienialny w panelu).

## 3. Zdarzenie

| Pole | Wymagane | Typ i zasady |
|---|---|---|
| `id` | tak | UUID (dowolna wersja, wielkość liter bez znaczenia; zapisywany małymi). **Klucz idempotencji**: generuj raz, przy powstaniu zdarzenia, i wysyłaj ten sam przy każdej próbie. |
| `occurredAt` | tak | ISO 8601 w UTC z `Z`, z sekundami, ułamek sekund opcjonalny: `2026-12-13T09:15:02Z`, `2026-12-13T09:15:02.123Z`. Bez przesunięć (`+01:00`), bez małego `z`, bez spacji. Najwyżej **7 dni** wstecz i **5 minut** w przód względem zegara centrali. |
| `kind` | tak | rodzaj z [§4](#4-rodzaje-zdarzeń) albo własny `custom.<nazwa>`; ≤ 128 znaków. |
| `severity` | nie | podpowiedź źródła: `info` / `notice` / `warning` / `critical`. Brak = `info`. |
| `ip` | nie | adres klienta (IPv4 lub IPv6, sam adres – bez portu, maski ani `%strefy`), ≤ 256 znaków. |
| `userAgent` | nie | tekst ≤ 1024 znaki. |
| `actor` | nie | obiekt, tylko pola poniżej. |
| `actor.sub` | nie | identyfikator konta z portalu mikroapps (OIDC `sub`), ≤ 256 znaków. |
| `actor.key` | nie | HMAC-SHA256 (hex, dokładnie 64 znaki `0-9a-f`, wielkość liter dowolna, zapisywany małymi) – patrz niżej. |
| `actor.role` | nie | rola aktora w firmie, w której dzieje się zdarzenie (`owner` / `admin` / `member` albo rola aplikacji), ≤ 64 znaki. |
| `actor.name` | nie | nazwa konta systemowego (np. użytkownik SSH), ≤ 256 znaków. **Nigdy e-mail.** |
| `target` | nie | czego dotyczy zdarzenie (ścieżka, zasób, konto, któremu nadano rolę …), ≤ 2048 znaków. |
| `attributes` | nie | zwykły obiekt JSON (nie tablica), po serializacji ≤ **4096 bajtów** UTF-8. Zasady kluczy w [§5](#5-zakazane-klucze-w-attributes). Brak = `{}`. |

Zasady ogólne:

- Pola opcjonalne można pominąć albo wysłać jako `null` – znaczy to samo.
- **Nieznane pole** (na poziomie zdarzenia albo w `actor`) odrzuca zdarzenie (`invalid_entry`).
- Teksty nie mogą zawierać znaku NUL ani niesparowanych surogatów UTF-16 (`invalid_entry`); dotyczy to też
  kluczy i wartości w `attributes`. Liczby w `attributes` muszą być skończone.
- **Nigdy** nie wysyłaj e-maili, haseł, tokenów, ciasteczek ani treści żądań – ani w polach, ani w `attributes`.
- Kraj i sieć (ASN) dopisuje centrala z lokalnej bazy GeoIP (DB-IP Lite) na podstawie `ip`; nie wysyłaj ich.

### Adres IP

Centrala zapisuje adres w postaci kanonicznej i na niej opierają się reguły, więc ten sam adres zawsze daje ten sam
klucz:

- IPv4 bez zmian (wiodące zera, zakresy, spacje → odrzucenie),
- IPv6 małymi literami i skrócony wg RFC 5952: `2001:DB8:0::1` → `2001:db8::1`,
- IPv4 zapisany jako IPv6 (`::ffff:1.2.3.4`, `::ffff:102:304`, `0:0:0:0:0:ffff:1.2.3.4`) → `1.2.3.4`,
- cokolwiek innego (strefa `fe80::1%eth0`, maska `/24`, nazwa hosta, pusty tekst) → zdarzenie odrzucone (`invalid_ip`).

Źródło za pośrednikami (proxy, Cloudflare) musi wysyłać **prawdziwy adres klienta**, nie pośrednika.

### Konto: `actor.sub`, `actor.key`, `actor.role`

- Znane konto portalu → `actor.sub`.
- Konto bez `sub` (nieudane logowanie na nieistniejące konto, logowanie przed uwierzytelnieniem) → `actor.key` =
  **HMAC-SHA256 znormalizowanego e-maila** (przycięty, małe litery) z sekretem przechowywanym w źródle, jako hex.
  Pozwala liczyć próby na jedno konto bez przechowywania e-maili. E-maila nie wysyła się nigdy.
- Wysyłaj `actor.key` przy **każdym** zdarzeniu logowania, dla którego źródło umie go policzyć – także przy
  `auth.login.success`, obok `actor.sub`. Nieudane próby przed uwierzytelnieniem mają tylko klucz; klucz przy
  udanym logowaniu łączy je z tym samym kontem (reguła „Udane logowanie po serii nieudanych”).
- Reguły kont porównują `actor.sub` i `actor.key` między **wszystkimi** źródłami. Ta sama osoba ma ten sam klucz
  tylko przy tym samym sekrecie i tej samej normalizacji – źródła, których próby mają się sumować, muszą używać
  wspólnego sekretu HMAC.
- `actor.role` podaje źródło (CyberWorks nie pyta portalu o członków). Reguła „Logowanie administratora /
  właściciela z nowego kraju” patrzy na role `owner` i `admin`.

## 4. Rodzaje zdarzeń

Wymagane atrybuty są sprawdzane przy przyjęciu (brak / zły typ → `invalid_entry`). „Używane przez reguły” to pola,
bez których dana reguła zdarzenia nie zauważy – zdarzenie zostanie przyjęte, ale nie zadziała w regule.

| Rodzaj | Kiedy | Wymagane `attributes` | Używane przez reguły |
|---|---|---|---|
| `auth.login.success` | udane logowanie (portal, aplikacja przez OIDC) | – | `actor.sub` i/lub `actor.key`; `actor.role` + `ip` (kraj) dla „admin z nowego kraju” |
| `auth.login.failure` | nieudane logowanie | – | `actor.sub` lub `actor.key` (seria na konto, sukces po serii); `ip` (seria z adresu) |
| `auth.lockout` | blokada konta po nieudanych próbach | – | – |
| `auth.token.rejected` | odrzucony token / klucz API | – | – |
| `auth.role.changed` | zmiana roli lub członkostwa | – | – |
| `auth.admin.granted` | nadanie roli administratora / właściciela | – | `target` = konto, któremu nadano rolę (inaczej `actor.sub` / `actor.key`); poza 07:00–21:00 czasu warszawskiego (domyślnie) alarm krytyczny |
| `webhook.signature.invalid` | przychodzący webhook ze złym podpisem | – | liczone per źródło |
| `data.export` | eksport danych (CSV, API) | `records`: liczba całkowita ≥ 0 | `records`, konto (`actor.sub` / `actor.key`) |
| `http.summary` | podsumowanie ruchu z jednej minuty (niżej) | cały obiekt – ścisły schemat niżej | `status`, `topIps` |
| `http.suspicious_path` | żądanie o ścieżkę-pułapkę (`/.env`, `/.git/` …) albo POST na `/wp-login.php` / `/xmlrpc.php` | – | `ip`, `target` = ścieżka; `method` (np. `"POST"`) dla reguły WordPress |
| `ssh.login.success` | udane logowanie SSH **konta administracyjnego** | – | `ip`, `actor.name`; spoza adresu serwera pośredniczącego = alarm krytyczny |
| `ssh.login.failure` | nieudane logowanie SSH konta administracyjnego | – | – |
| `ssh.sftp.login.success` | udane logowanie SFTP klienta (konta stron) | – | – |
| `ssh.sftp.login.failure` | nieudane logowanie SFTP klienta | – | – |
| `vpn.session.start` | (nieużywane – WireGuard zastąpiony tunelem SSH) | – | – |
| `vpn.session.end` | (nieużywane) | – | – |
| `crowdsec.decision` | decyzja CrowdSec o adresie | `scenario`, `duration`, `origin` (niżej) | `ip`, `origin` |
| `panel.login` | logowanie do panelu CyberWorks (zapisuje sama centrala) | – | – |
| `panel.setting.changed` | zmiana w panelu CyberWorks (zapisuje sama centrala) | – | – |
| `custom.<nazwa>` | własne zdarzenia usługi | – | – |

Uwagi:

- **SSH a SFTP**: reguła „Udane logowanie administracyjne SSH nie z adresu serwera pośredniczącego” patrzy tylko na
  `ssh.login.success`. Logowania kont SFTP klientów (zmienne adresy) wysyłaj jako `ssh.sftp.login.*`, inaczej każde
  da alarm krytyczny.
- **`custom.<nazwa>`**: wzorzec `^custom\.[a-z][a-z0-9_.]{0,62}$` (małe litery, cyfry, `_`, `.`). Inny rodzaj spoza
  tabeli → `unknown_kind`. Przestrzeń `custom.source.*` jest **zarezerwowana dla centrali** (`custom.source.dropped`
  z heartbeatu) – takie zdarzenie wysłane przez źródło jest odrzucane (`reserved_kind`). Przestrzeń
  `custom.serverworks.*` należy do źródła o nazwie `serverworks` – od każdego innego źródła takie zdarzenie jest
  odrzucane (`reserved_kind`). Jego zdarzenia z wagą `warning` lub `critical` otwierają alarm (reguła „Błąd
  zgłoszony przez ServerWorks”, grupowanie po rodzaju i `target`, waga alarmu = waga zdarzenia).
- `panel.login` i `panel.setting.changed` zapisuje centrala jako własne źródło `cyberworks` (bez klucza); wysłane
  przez źródło zewnętrzne są odrzucane (`reserved_kind`). Tak samo każdy inny rodzaj `panel.*`.

### `http.summary`

Zwykłych żądań nie wysyła się pojedynczo. Źródło liczy ruch w każdej minucie UTC i wysyła jedno zdarzenie na minutę.
Schemat `attributes` jest **ścisły**: żadnych dodatkowych kluczy na żadnym poziomie (`invalid_entry`). Każdy licznik to
liczba całkowita od 0 do 2 147 483 647 (zakres Postgres `integer`).

```json
{
  "id": "0f8fad5b-d9cb-469f-a165-70867728950e",
  "occurredAt": "2026-12-13T09:16:00Z",
  "kind": "http.summary",
  "attributes": {
    "minute": "2026-12-13T09:15:00Z",
    "status": { "2xx": 1840, "3xx": 120, "4xx": 37, "5xx": 2 },
    "counts": { "401": 5, "403": 1, "404": 29, "429": 0 },
    "avgMs": 84,
    "maxMs": 2310,
    "topIps": [
      { "ip": "203.0.113.7", "requests": 412, "errors4xx": 3 },
      { "ip": "2001:db8::1", "requests": 97, "errors4xx": 0 }
    ]
  }
}
```

| Klucz | Znaczenie |
|---|---|
| `minute` | początek minuty, ISO 8601 UTC z `Z` (centrala i tak zaokrągla w dół do pełnej minuty) |
| `status` | liczba odpowiedzi wg klasy: `2xx`, `3xx`, `4xx`, `5xx` (wszystkie cztery wymagane) |
| `counts` | liczba odpowiedzi `401`, `403`, `404`, `429` (wszystkie cztery wymagane) |
| `avgMs`, `maxMs` | średni i maksymalny czas odpowiedzi w **całych** milisekundach (zaokrąglij przed wysłaniem) |
| `topIps` | najwyżej **20** najaktywniejszych adresów: `ip`, `requests` (żądania), `errors4xx` (odpowiedzi 4xx dla tego adresu). Może być pustą tablicą. |

- `occurredAt` to zwykłe pole zdarzenia (np. chwila wysłania) i podlega oknu 7 dni / 5 min jak każde inne.
- Adresy w `topIps` są normalizowane jak `ip` (§3); niepoprawny adres odrzuca całe zdarzenie (`invalid_entry`).
  Powtórzony adres w `topIps` jest sumowany.
- Kilka podsumowań tej samej minuty z jednego źródła (np. kilka procesów) jest **sumowanych**; `avgMs` liczona jest
  jako średnia ważona liczbą żądań, `maxMs` to maksimum. Sumy zatrzymują się na 2 147 483 647.
- Reguły: „Skok błędów 5xx w usłudze” (z `status`) i „Skok błędów 401/403/404 z jednego adresu” (suma `errors4xx`
  z `topIps` po minutach i źródłach).

### `crowdsec.decision`

| Klucz | Typ | Znaczenie |
|---|---|---|
| `scenario` | tekst 1–256 znaków | scenariusz CrowdSec, np. `crowdsecurity/ssh-bf` |
| `duration` | tekst 1–64 znaki **albo** liczba całkowita ≥ 0 | czas decyzji: tekst w formacie Go (`"4h"`, `"3h59m58s"`) albo liczba sekund |
| `origin` | tekst 1–32 znaki | pochodzenie decyzji w CrowdSec: `crowdsec` (lokalne wykrycie), `CAPI` / `lists` (listy społeczności) … |

Inne klucze są dozwolone (np. `type`, `scope`). Adres blokowany wysyłaj w polu zdarzenia `ip`. Reguła „Ten sam adres
blokowany przez CrowdSec na ≥ 2 serwerach” liczy domyślnie tylko decyzje z `origin` = `crowdsec` (bez względu na
wielkość liter; lista ustawiana w regule); decyzje z list społeczności przychodzą na wszystkie serwery naraz i nie alarmują.

### `data.export`

`records` – liczba całkowita ≥ 0 (liczba wyeksportowanych rekordów); inne klucze dozwolone (np. `format`). Reguła
„Nietypowo duży eksport danych” porównuje ją z medianą eksportów tego samego konta z 30 dni (> 3×) i z progiem
10 000 rekordów; eksporty poniżej 100 rekordów nigdy go nie wywołują.

## 5. Zakazane klucze w `attributes`

Każdy klucz w `attributes`, **na każdym poziomie zagnieżdżenia** (także w obiektach wewnątrz tablic), jest dzielony
na słowa: na granicach camelCase, litera→cyfra oraz na `_`, `-`, `.` i białych znakach, po czym zamieniany na małe
litery. Zdarzenie jest odrzucane (`forbidden_attribute`), gdy w zbiorze zakazanych słów jest:

- którekolwiek słowo,
- którykolwiek ciąg do **trzech** sąsiednich słów złączonych razem (`X-Api-Key` → `apikey`),
- cały klucz bez separatorów (`pass_word` → `password`).

Każdy z tych kandydatów sprawdzany jest także po obcięciu końcowego `s` lub `es`, więc liczba mnoga też jest
zakazana: `emails`, `tokens`, `passwords`, `cookies`, `secrets`, `sessions`, `apiKeys`.

Zakazane słowa: `password`, `passwd`, `pwd`, `secret`, `token`, `authorization`, `auth`, `cookie`, `email`, `mail`,
`session`, `apikey`, `bearer`, `otp`.

Odrzucane są więc m.in. `access_token`, `user_email`, `sessionId`, `apiKey`, `X-Api-Key`, `Authorization`, a także
niewinnie wyglądające `tokenType`, `sessionCount` czy `sessions_total` – wybieraj neutralne nazwy (`credentialType`,
`visits`).
Liczą się tylko całe słowa: `records`, `author`, `mailbox`, `oauthProvider` są dozwolone. Sprawdzane są **klucze**,
nie wartości – wartości też nie mogą zawierać sekretów ani e-maili (to obowiązek źródła). `forbidden_attribute`
wygrywa z innymi błędami w `attributes`, więc wyciek sekretu zawsze jest zgłoszony jako taki.

## 6. Odpowiedzi i ponawianie

### Kody odpowiedzi

| Kod | Treść | Znaczenie | Co zrobić |
|---|---|---|---|
| `200` | `{ "results": [...] }` / `{ "ok": true }` | przyjęto do oceny | patrz statusy zdarzeń niżej |
| `400` | `{ "error": "invalid_batch" }` | zły JSON lub kształt paczki / heartbeatu | **nie ponawiaj** tej treści – to błąd źródła; zaloguj |
| `401` | `{ "error": "unauthorized" }` | brak / zły / unieważniony / wygasły klucz albo wyłączone źródło | nie ponawiaj w pętli; sprawdź klucz (zachowaj bufor, ponów po zmianie konfiguracji) |
| `413` | `{ "error": "payload_too_large" }` | treść > 1 MiB (1 048 576 bajtów) | podziel paczkę na mniejsze i wyślij je (te same `id`) |
| `429` | `{ "error": "rate_limited" }` + nagłówek `Retry-After` (sekundy) | przekroczony limit zapytań źródła | odczekaj `Retry-After`, potem wyślij **tę samą** paczkę |
| `5xx` / brak odpowiedzi / timeout | – | błąd centrali lub sieci | odczekaj z rosnącym odstępem (np. 1 s, 2 s, 4 s … do kilku minut, z losowym rozrzutem) i wyślij **tę samą** paczkę |

Pole `error` przyjmuje tylko wartości `invalid_batch`, `unauthorized`, `payload_too_large` i `rate_limited`.

### Statusy zdarzeń (`200`)

| `status` | Co zrobić |
|---|---|
| `accepted` | gotowe – usuń z bufora |
| `duplicate` | gotowe (było przyjęte wcześniej) – usuń z bufora |
| `rejected` | **nie ponawiaj** – usuń z bufora i zaloguj `reason` (bez treści zdarzenia, jeśli mogłaby zawierać dane wrażliwe); to błąd źródła do poprawienia |

Powody odrzucenia (sprawdzane w tej kolejności, wygrywa pierwszy):

| `reason` | Kiedy |
|---|---|
| `invalid_entry` | zdarzenie nie jest obiektem; nieznane pole (w zdarzeniu lub `actor`); zły typ; `id` nie jest UUID; `severity` spoza listy; `actor.key` nie jest 64 znakami hex; za długi tekst; NUL lub niesparowany surogat; `attributes` nie jest zwykłym obiektem |
| `unknown_kind` | `kind` spoza [§4](#4-rodzaje-zdarzeń) i niepasujący do `custom.<nazwa>` |
| `reserved_kind` | `kind` zarezerwowany dla centrali: `panel.*` albo `custom.source.*`; albo `custom.serverworks.*` od źródła innego niż `serverworks` |
| `invalid_time` | `occurredAt` nie jest ISO 8601 UTC z `Z` albo jest starsze niż 7 dni lub ponad 5 min w przyszłości |
| `invalid_ip` | `ip` nie jest czystym adresem IPv4/IPv6 ([§3](#adres-ip)) |
| `forbidden_attribute` | zakazany klucz w `attributes` ([§5](#5-zakazane-klucze-w-attributes)) |
| `attributes_too_large` | `attributes` po `JSON.stringify` ma ponad 4096 bajtów UTF-8 |
| `invalid_entry` | wymagane atrybuty rodzaju: ścisły schemat `http.summary`, `records` w `data.export`, `scenario` / `duration` / `origin` w `crowdsec.decision` |

### Zasady ponawiania – podsumowanie

- `id` nadaj zdarzeniu **raz**, gdy powstaje, i trzymaj je w buforze razem ze zdarzeniem. Dzięki temu ponowienie
  całej paczki po timeoucie jest bezpieczne – już zapisane wrócą jako `duplicate`.
- Po `200` usuń z bufora wszystko: `accepted`, `duplicate` i `rejected`.
- Ponawiaj całą paczkę tylko po `429`, `5xx` i błędach sieci; po `413` dziel ją; po `400` i `401` nie ponawiaj
  w pętli.
- Pamiętaj o oknie czasu: zdarzenie starsze niż 7 dni zostanie odrzucone (`invalid_time`), więc bufor źródła nie musi
  trzymać starszych. Reguły oceniają zdarzenia wg **czasu przyjęcia** przez centralę, więc zdarzenia z bufora
  (np. po przerwie w sieci) nadal zostaną ocenione.
- Przy przepełnieniu bufora porzucaj najstarsze zdarzenia i zgłaszaj ich liczbę w `dropped` heartbeatu.
- Źródło nigdy nie powinno blokować ani przerywać obsługi żądań aplikacji z powodu centrali (wysyłka w tle).

## 7. Limity – zestawienie

| Limit | Wartość | Skutek przekroczenia |
|---|---|---|
| Rozmiar treści zapytania | 1 MiB (1 048 576 bajtów; sprawdzany nagłówek `Content-Length` i faktycznie odczytane bajty) | `413 payload_too_large` |
| Zdarzeń w paczce | 1–500 | `400 invalid_batch` |
| Zapytań na źródło | 600 na minutę, oba endpointy razem (okno stałe liczone od pierwszego zapytania, w pamięci każdego procesu centrali) | `429 rate_limited` + `Retry-After` |
| `occurredAt` | ≤ 7 dni wstecz, ≤ 5 min w przód | `invalid_time` |
| `attributes` | ≤ 4096 bajtów UTF-8 JSON | `attributes_too_large` |
| `http.summary.topIps` | ≤ 20 pozycji | `invalid_entry` |
| Liczniki `http.summary` | 0–2 147 483 647 | `invalid_entry` |
| Długości tekstów | `occurredAt` 64, `kind` 128, `ip` 256, `userAgent` 1024, `actor.sub` 256, `actor.role` 64, `actor.name` 256, `target` 2048 | `invalid_entry` |
| Heartbeat | `version` 1–64 znaki ASCII, `dropped` 0–1 000 000 000 | `400 invalid_batch` |

Przy wolumenie typowym dla jednego źródła (paczka co kilka sekund + heartbeat co minutę) limit zapytań nie jest
osiągalny; `429` oznacza zwykle pętlę ponowień bez odstępu.

## 8. Przykłady

W przykładach adres centrali i klucz pochodzą ze zmiennych środowiskowych `CYBERWORKS_URL` i `CYBERWORKS_KEY`
(np. `https://cyberworks.example` i `cw_…`), a sekret HMAC z `CYBERWORKS_HMAC_SECRET`. To nazwy przykładowe po
stronie źródła, nie zmienne centrali.

### curl

```bash
# Jedno zdarzenie custom.test (to samo pokazuje panel przy dodaniu źródła).
curl -sS -X POST "$CYBERWORKS_URL/api/ingest/events" \
  -H "Authorization: Bearer $CYBERWORKS_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"events\":[{\"id\":\"$(uuidgen | tr A-Z a-z)\",\"occurredAt\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"kind\":\"custom.test\"}]}"

# Heartbeat.
curl -sS -X POST "$CYBERWORKS_URL/api/ingest/heartbeat" \
  -H "Authorization: Bearer $CYBERWORKS_KEY" \
  -H "Content-Type: application/json" \
  -d '{"version":"curl-test/1.0","dropped":0}'
```

### PHP (8.1+, rozszerzenie curl)

```php
<?php
function uuid4(): string {
    $b = random_bytes(16);
    $b[6] = chr((ord($b[6]) & 0x0f) | 0x40);
    $b[8] = chr((ord($b[8]) & 0x3f) | 0x80);
    return vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($b), 4));
}

/** actor.key: HMAC-SHA256 (hex) of the normalised e-mail. The e-mail itself is never sent. */
function actorKey(string $email): string {
    return hash_hmac('sha256', strtolower(trim($email)), getenv('CYBERWORKS_HMAC_SECRET'));
}

/** POSTs JSON; returns [status, decoded body|null, headers]. */
function cyberworksPost(string $path, array $payload): array {
    $headers = [];
    $ch = curl_init(rtrim(getenv('CYBERWORKS_URL'), '/') . $path);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_HTTPHEADER => [
            'Authorization: Bearer ' . getenv('CYBERWORKS_KEY'),
            'Content-Type: application/json',
        ],
        CURLOPT_POSTFIELDS => json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR),
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 10,
        CURLOPT_HEADERFUNCTION => function ($ch, $line) use (&$headers) {
            $parts = explode(':', $line, 2);
            if (count($parts) === 2) $headers[strtolower(trim($parts[0]))] = trim($parts[1]);
            return strlen($line);
        },
    ]);
    $body = curl_exec($ch);
    $status = $body === false ? 0 : curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    return [$status, $body === false ? null : json_decode($body, true), $headers];
}

$event = [
    'id' => uuid4(),                                   // generate once, keep it for every retry
    'occurredAt' => gmdate('Y-m-d\TH:i:s\Z'),
    'kind' => 'auth.login.failure',
    'severity' => 'notice',
    'ip' => $_SERVER['REMOTE_ADDR'] ?? null,           // the real client address, not a proxy's
    'actor' => ['key' => actorKey('Jan.Kowalski@example.pl ')],
    'attributes' => ['reason' => 'bad_password'],
];

[$status, $body, $headers] = cyberworksPost('/api/ingest/events', ['events' => [$event]]);
if ($status === 200) {
    foreach ($body['results'] as $i => $r) {
        if ($r['status'] === 'rejected') error_log("cyberworks: event $i rejected: {$r['reason']}");
    }
    // accepted / duplicate / rejected: all done – drop the batch from the buffer.
} elseif ($status === 429) {
    $wait = (int) ($headers['retry-after'] ?? 60);     // retry the same batch after $wait seconds
} elseif ($status === 0 || $status >= 500) {
    // network error or server error: retry the same batch later with growing backoff
} else {
    error_log("cyberworks: HTTP $status " . json_encode($body)); // 400/401/413: do not retry as is
}
```

### Python (3.10+, tylko biblioteka standardowa)

```python
import hashlib
import hmac
import json
import os
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

URL = os.environ["CYBERWORKS_URL"].rstrip("/")
KEY = os.environ["CYBERWORKS_KEY"]


def actor_key(email: str) -> str:
    """actor.key: HMAC-SHA256 (hex) of the normalised e-mail. The e-mail itself is never sent."""
    secret = os.environ["CYBERWORKS_HMAC_SECRET"].encode()
    return hmac.new(secret, email.strip().lower().encode(), hashlib.sha256).hexdigest()


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def post(path: str, payload: dict) -> tuple[int, dict | None, dict]:
    req = urllib.request.Request(
        URL + path,
        data=json.dumps(payload).encode(),
        method="POST",
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            return res.status, json.load(res), dict(res.headers)
    except urllib.error.HTTPError as err:
        body = err.read()
        return err.code, json.loads(body) if body else None, dict(err.headers)
    except (urllib.error.URLError, TimeoutError):
        return 0, None, {}


event = {
    "id": str(uuid.uuid4()),  # generate once, keep it for every retry
    "occurredAt": utc_now(),
    "kind": "data.export",
    "actor": {"sub": "b7c1e0de-…", "role": "admin"},
    "target": "reports/customers.csv",
    "attributes": {"records": 1250, "format": "csv"},
}

status, body, headers = post("/api/ingest/events", {"events": [event]})
if status == 200:
    for i, r in enumerate(body["results"]):
        if r["status"] == "rejected":
            print(f"cyberworks: event {i} rejected: {r['reason']}")
    # accepted / duplicate / rejected: all done – drop the batch from the buffer.
elif status == 429:
    wait = int(headers.get("Retry-After", "60"))  # retry the same batch after `wait` seconds
elif status == 0 or status >= 500:
    pass  # network or server error: retry the same batch later with growing backoff
else:
    print(f"cyberworks: HTTP {status} {body}")  # 400/401/413: do not retry as is

post("/api/ingest/heartbeat", {"version": "my-service/1.0", "dropped": 0})
```
