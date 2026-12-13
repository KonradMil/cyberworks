# CyberWorks – centrala bezpieczeństwa (projekt)

Data: 2026-12-13. Nazwa „CyberWorks” jest robocza.

## Po co

Dziś nie wiemy, czy ktoś się do nas włamał. Siedem aplikacji mikroapps działa osobno na Railway, każda z własnymi
logami, a nikt ich nie zestawia ani nie reaguje na podejrzane wzorce. Portal ma dziennik audytu, ale ten jest dla
firm-klientów (właściciel widzi „kto co zrobił” w swojej firmie), nie dla nas. Do tego mamy usługi na innych
serwerach, w różnych technologiach (Node, Python, Laravel), o których wiemy jeszcze mniej.

CyberWorks to **wewnętrzne narzędzie naszego zespołu**: zbiera zdarzenia bezpieczeństwa i obraz ruchu z mikroapps
i z innych serwerów, wykrywa podejrzane wzorce i podnosi alarm.

Sukces: o próbie włamania, wycieku konta albo skanowaniu dowiadujemy się z alarmu w ciągu minut, a w panelu widać,
co dokładnie się stało, gdzie i od kogo.

## Cele

- Jedno miejsce z zdarzeniami bezpieczeństwa ze wszystkich naszych usług (mikroapps i inne serwery).
- Wykrywanie podejrzanych wzorców gotowymi regułami i alarm e-mailem / SMS-em.
- Widok „czy wszystko żyje”: każde źródło zgłasza się regularnie; cisza też jest alarmem.
- Łatwe podłączenie nowej usługi: klucz + paczka albo agent, instrukcja w panelu.
- Ochrona serwerów z SSH przez CrowdSec, którego wykrycia trafiają do centrali.

## Nie-cele

- Produkt dla klientów, podział danych na firmy, kafelek w portalu dla firm.
- Blokowanie ruchu przez centralę (WAF). Blokuje tylko lokalnie CrowdSec na serwerach z SSH.
- Pełne przechowywanie logów aplikacji (to nie jest zbiornik na wszystkie logi, tylko na to, co służy bezpieczeństwu).
- Setki reguł od pierwszego dnia; zaczynamy od kilkunastu, które rozumiemy.

## Anty-cele (porażka, nawet jeśli działa)

- **Lawina fałszywych alarmów.** Jeśli alarmy przychodzą codziennie bez powodu, przestaniemy je czytać. Alarmy są
  grupowane, mają progi i można je wyciszyć z panelu.
- **Monitoring jako nowa dziura.** Wyciek klucza źródła, panel dostępny dla obcych albo przechowywane hasła/tokeny
  byłyby gorsze niż brak narzędzia.
- **Spowolnienie aplikacji.** Wysyłanie zdarzeń nigdy nie blokuje obsługi żądania ani jej nie psuje, gdy centrala nie
  działa.
- **Martwa centrala, której nikt nie zauważa.** Awaria CyberWorks musi być widoczna z zewnątrz.

## Ograniczenia

- Stos jak reszta mikroapps: Next.js (App Router), TypeScript strict, Postgres, Drizzle, Tailwind 4 + shadcn/ui
  w wyglądzie Noc (tokeny z portalu), Vitest, pnpm, Node 22.
- Hosting: Railway, region Amsterdam (dane w UE), własny adres jak inne aplikacje.
- Logowanie przez portal mikroapps (OIDC, `openid-client`), bez własnych haseł.
- Interfejs po polsku, teksty w plikach tłumaczeń; czas w bazie UTC, wyświetlany w Europe/Warsaw.
- Aplikacje na Railway to kontenery bez dostępu do serwera pod spodem: zdarzenia z nich płyną tylko z wnętrza
  aplikacji (paczka), nie z agenta systemowego.
- RODO: adresy IP i identyfikatory użytkowników to dane osobowe. Podstawa: prawnie uzasadniony interes
  (bezpieczeństwo). Ograniczona retencja, brak treści żądań, brak haseł, tokenów, ciasteczek i danych klientów
  w zdarzeniach.

## Podejścia (rozważone)

- **A. Własna centrala + nasze paczki i agent** – wybrane. Widzimy to, czego nie zobaczy żadne gotowe narzędzie
  (logowania przez portal, zmiany ról, podpisy webhooków, eksporty), jeden wygląd i jedno logowanie. Koszt: reguły
  piszemy sami.
- **B. Gotowe narzędzia (Wazuh / Grafana + Loki + alerty, CrowdSec)** – odrzucone jako podstawa: Wazuh jest ciężki
  w utrzymaniu, na Railway agent i tak nie zadziała, a zdarzenia z wnętrza aplikacji trzeba by osobno dopisywać;
  obcy panel i logowanie.
- **C. A + CrowdSec na serwerach z SSH** – przyjęte jako część A (decyzja właściciela): CrowdSec pilnuje SSH
  i nginx, korzysta z publicznych list złych adresów i lokalnie blokuje, a swoje wykrycia przekazuje do centrali.

## Jak to działa

```
 mikroapps (Railway)            inne serwery (SSH)
 ┌──────────────────┐           ┌───────────────────────────┐
 │ aplikacja + paczka│           │ agent CyberWorks           │
 │ app-kit/security  │           │  (logi nginx, auth, app)   │
 └────────┬─────────┘           │ CrowdSec + bouncer         │
          │                     │  └─ wykrycia → agent/API   │
          │  HTTPS, klucz źródła └────────────┬──────────────┘
          ▼                                  ▼
        ┌──────────────────────────────────────────┐
        │ CyberWorks: API przyjmowania → Postgres   │
        │ worker: reguły → alarmy → e-mail / SMS    │
        │ panel (logowanie przez portal)            │
        └──────────────────────────────────────────┘
```

### 1. Źródła i klucze

- **Źródło** = jedna usługa (np. „bookworks-prod”, „radar-incydentow”, „serwer vps-1”). Ma nazwę, rodzaj
  (`app` / `server`), środowisko, oczekiwany odstęp zgłoszeń i klucz.
- Klucz tworzy się w panelu, pokazuje raz, w bazie leży tylko jego skrót. Można go obrócić (stary działa jeszcze
  przez krótki okres) i unieważnić.
- Każde przyjęte zdarzenie ma przypisane źródło z klucza, nie z treści – źródło nie może podszyć się pod inne.

### 2. API przyjmowania

- `POST /api/ingest/events` – paczka 1–500 zdarzeń, `Authorization: Bearer <klucz>`. Każde zdarzenie ma `id` (UUID,
  klucz idempotencji), więc ponowna wysyłka nie dubluje. Odpowiedź mówi, które przyjęto, które były duplikatem,
  a które odrzucono i dlaczego (odrzuconych się nie ponawia).
- `POST /api/ingest/heartbeat` – „żyję”, z wersją paczki/agenta i licznikiem zdarzeń porzuconych po stronie źródła.
- Limit zapytań na klucz; za duże paczki i nieznane pola są odrzucane. Czas zdarzenia nie starszy niż 7 dni i nie
  z przyszłości (z małym marginesem).
- Kontrakt API jest opisany w dokumentacji tak, by każda technologia mogła go użyć wprost (curl, Python, PHP).

### 3. Zdarzenie

Wspólne pola: `id`, `occurredAt` (UTC), `kind`, `severity` (podpowiedź źródła: `info` / `notice` / `warning` /
`critical`), `ip`, `userAgent`, `actor` (`sub` z portalu albo nazwa konta systemowego; nigdy e-mail ani hasło),
`target` (np. ścieżka, nazwa zasobu), `attributes` (mały obiekt JSON, z limitem rozmiaru).
Przy przyjęciu centrala dopisuje kraj i sieć (ASN) z lokalnej bazy GeoIP.

- **Konto bez `sub`** (nieudane logowanie na nieistniejące konto, logowanie w portalu przed uwierzytelnieniem):
  źródło wysyła `actor.key` = HMAC-SHA256 znormalizowanego e-maila (małe litery, bez spacji) z sekretem
  przechowywanym w źródle. Pozwala to liczyć próby na jedno konto bez trzymania e-maili. *(decyzja projektowa)*
- **Rola**: źródło dopisuje `actor.role` = rola w firmie, w której odbywa się logowanie/zdarzenie (`owner` /
  `admin` / `member` lub rola aplikacji). Reguły „administrator/właściciel” patrzą na to pole; CyberWorks nie pyta
  portalu o członków. *(decyzja projektowa)*

Rodzaje na start:

| Rodzaj | Skąd |
|---|---|
| `auth.login.success` / `auth.login.failure` | portal (logowanie), aplikacje (wejście przez OIDC), SSH |
| `auth.token.rejected` | aplikacje: odrzucony token / klucz API |
| `auth.role.changed`, `auth.admin.granted` | portal, aplikacje (np. nadanie dostępu w Bookworks) |
| `webhook.signature.invalid` | aplikacje: webhook ze złym podpisem |
| `data.export` | eksporty danych (CSV, API) z liczbą rekordów |
| `http.summary` | podsumowanie ruchu z ostatniej minuty (poniżej) |
| `http.suspicious_path` | żądanie o znaną pułapkę (`/.env`, `/wp-login.php`, `/.git/` …) |
| `crowdsec.decision` | CrowdSec zablokował adres (scenariusz, czas, adres) |
| `custom.*` | własne zdarzenia usługi |

### 4. Ruch (podsumowania zamiast każdego żądania)

Zwykłych żądań nie wysyłamy pojedynczo. Paczka i agent liczą co minutę: liczbę żądań wg statusu (2xx/3xx/4xx/5xx),
liczbę 401/403/404 i 429 wg adresu IP (tylko najczęstsze adresy, np. 20), średni i maksymalny czas odpowiedzi.
Pojedynczo idą tylko zdarzenia bezpieczeństwa z tabeli wyżej. To trzyma bazę małą przy pełnym obrazie.

### 5. Paczka dla aplikacji mikroapps

- Nowa ścieżka w `@mikroapps/app-kit`: `security/` (bez Next.js w środku, jak reszta app-kit).
- Klient z buforem w pamięci: zdarzenia zbiera, wysyła w tle co kilka sekund albo po zebraniu paczki; gdy centrala
  nie odpowiada, ponawia z odstępem, a po przepełnieniu bufora porzuca najstarsze i liczy porzucone. Nigdy nie
  rzuca wyjątku do kodu aplikacji.
- Pomocniki: `loginSucceeded`, `loginFailed`, `tokenRejected`, `roleChanged`, `webhookSignatureInvalid`,
  `dataExported`, `custom`; liczenie ruchu do `http.summary`; wykrywanie ścieżek-pułapek.
- Adres IP brany tak jak w portalu (`X-Forwarded-For` z ustawioną liczbą zaufanych pośredników).
- Wpięcie paczki w każdą z siedmiu aplikacji to osobne, małe prace per aplikacja (portal i Bookworks najpierw).

### 6. Agent dla serwerów z SSH

- Jeden program instalowany jako usługa systemowa, z prostym plikiem konfiguracyjnym (klucz, adres centrali, które
  logi czytać).
- Czyta: log dostępu nginx (podsumowania ruchu + ścieżki-pułapki), logowania SSH (`auth.log` / journal), opcjonalnie
  wskazane logi aplikacji z prostymi wzorcami.
- Przekazuje decyzje CrowdSec (z lokalnego API CrowdSec) jako `crowdsec.decision`.
- Bufor na dysku, gdy centrala nie odpowiada; zgłoszenie „żyję” co minutę.
- Panel przy dodawaniu źródła typu `server` pokazuje gotową instrukcję instalacji agenta i CrowdSec.

### 7. CrowdSec

- Na każdym serwerze z SSH: CrowdSec z kolekcjami dla SSH i nginx oraz bouncer zapory.
- Pierwszy tydzień tylko obserwacja (decyzje bez blokowania), potem włączamy blokowanie – żeby nie odciąć siebie
  albo klientów przez złą regułę. Na liście dozwolonych: serwer pośredniczący, nasze serwery i zakresy Cloudflare.
- Centrala nie steruje CrowdSec; tylko pokazuje jego decyzje i z nich alarmuje (np. „ten sam adres zablokowany na
  wielu serwerach”).

### 7a. Nasze serwery (stan na 2026-12-13)

- Serwery to głównie aplikacje Laravel za nginx na Ubuntu (22.04+), z PHP-FPM i MariaDB. Wzorzec: wpworks (panel
  hostingu WordPress na jednym serwerze: wiele stron WordPress, każda z własnym użytkownikiem SFTP, część stron
  za proxy Cloudflare).
- **Prawdziwy adres IP za Cloudflare.** Szablon nginx w wpworks nie ma `set_real_ip_from` / `real_ip_header
  CF-Connecting-IP`, więc dla stron za proxy w logach są adresy Cloudflare. Bez poprawki agent liczyłby ruch
  „od Cloudflare”, a CrowdSec zablokowałby Cloudflare, czyli wszystkie strony. Warunek wstępny instalacji
  agenta/CrowdSec: konfiguracja real IP z oficjalną listą zakresów Cloudflare (odświeżaną) oraz Cloudflare
  na liście dozwolonych w CrowdSec.
- **WordPress ma prawdziwe `/wp-login.php` i `/xmlrpc.php`.** Lista ścieżek-pułapek jest więc ustawiana per źródło;
  na serwerach WordPress zamiast pułapek działa reguła „seria POST na `/wp-login.php` / `/xmlrpc.php` z jednego
  adresu” i kolekcja WordPress w CrowdSec.
- **SFTP klientów to nie nasze SSH.** Logowania kont SFTP stron (klienci, zmienne adresy) są osobnym rodzajem
  `ssh.sftp.login.*` z łagodniejszymi progami; reguła „SSH spoza serwera pośredniczącego” dotyczy tylko kont administracyjnych
  (np. grupa `sudo`/`admin`, lista w konfiguracji agenta).
- **Zdarzenia z wnętrza aplikacji Laravel.** Agent widzi logi, ale nie wie, kto się zalogował do panelu. Dlatego
  powstaje mała paczka Composer dla Laravela (`cyberworks/laravel`): nasłuchuje zdarzeń logowania Laravela
  (`Login`, `Failed`, `Lockout`), daje te same pomocniki co paczka dla Node i wysyła przez kolejkę Laravela
  (nie blokuje żądania). Wpięcie: wpworks najpierw.

### 7b. Serwer pośredniczący (wejście administracyjne)

W Polsce adresy są zmienne nawet w biurze, więc lista „znanych adresów” nie zadziała. Zamiast niej (zmiana
2026-12-13: tunel SSH zamiast WireGuard, decyzja właściciela):

- Mały serwer pośredniczący `bastion-fra1` (DigitalOcean, Frankfurt). SSH tylko na porcie **52222**, tylko klucze,
  zapora przepuszcza wyłącznie ten port. Każdy członek zespołu ma własne konto i własny klucz.
- Do serwerów wchodzimy przez niego (`ssh -J`, ProxyJump). Na każdym serwerze zapora wpuszcza SSH dla kont
  administracyjnych tylko z adresu serwera pośredniczącego. SFTP klientów zostaje otwarte jak dziś (osobne konta,
  bez powłoki).
- Na serwerze pośredniczącym działa panel serwerów ServerWorks (osobny projekt, repozytorium `KonradMil/serverworks`:
  `docs/superpowers/specs/2026-12-13-serverworks-design.md`), dostępny tylko przez tunel SSH na `localhost`.
- Reguła: **udane logowanie administracyjne SSH nie z adresu serwera pośredniczącego = krytyczny (SMS)** – przy
  działającej zaporze nie powinno się zdarzyć nigdy, więc nie daje fałszywych alarmów. Ustawienie `tunnelIps` w
  panelu CyberWorks = adres serwera pośredniczącego.
- Serwer pośredniczący sam jest źródłem (agent + CrowdSec): logowania SSH per konto idą jako `ssh.login.*`, a
  polecenia ServerWorks jako zdarzenia `custom.serverworks.*`. Reguła „Błąd zgłoszony przez ServerWorks”
  (`serverworks-reported`): każde takie zdarzenie z wagą ostrzeżenie/krytyczny otwiera alarm grupowany po (rodzaj,
  cel), z wagą zdarzenia.
- Zmiana zapory na serwerach wymaga przejścia: najpierw serwer pośredniczący działa i każdy go używa, potem
  zamykamy SSH dla reszty świata (z drogą awaryjną przez konsolę dostawcy serwera).

### 8. Reguły (startowy zestaw)

Reguły działają w workerze co 30–60 s na oknie ostatnich zdarzeń; progi i włączenie/wyłączenie da się zmienić
w panelu. Każdy alarm ma przyczynę w zwykłych słowach i odnośnik do zdarzeń, które go wywołały.

| Reguła | Domyślnie | Waga |
|---|---|---|
| Seria nieudanych logowań na jedno konto | ≥ 10 w 10 min | ostrzeżenie |
| Seria nieudanych logowań z jednego adresu (wiele kont) | ≥ 20 w 10 min | ostrzeżenie |
| Udane logowanie po serii nieudanych na to samo konto | w 30 min | krytyczny |
| Logowanie administratora / właściciela z nowego kraju | pierwszy raz w 90 dniach | ostrzeżenie |
| Nadanie roli administratora lub nowy administrator | każde | informacja (krytyczny poza godzinami 7–21) |
| Udane logowanie administracyjne SSH nie z adresu serwera pośredniczącego | każde | krytyczny |
| Seria POST na `/wp-login.php` / `/xmlrpc.php` z jednego adresu (serwery WordPress) | ≥ 30 w 5 min | ostrzeżenie |
| Skok błędów 401/403/404 z jednego adresu (skanowanie) | ≥ 100 w 5 min | ostrzeżenie |
| Ścieżki-pułapki | ≥ 5 różnych w 5 min z jednego adresu | ostrzeżenie |
| Skok błędów 5xx w usłudze | > 5% żądań przez 5 min | ostrzeżenie |
| Złe podpisy webhooków | ≥ 3 w 10 min | ostrzeżenie |
| Nietypowo duży eksport danych | > 3× mediana z 30 dni dla tego konta albo > 10 000 rekordów | ostrzeżenie |
| Źródło milczy | brak zgłoszenia przez 3× oczekiwany odstęp | ostrzeżenie |
| Źródło porzuca zdarzenia | licznik porzuconych > 0 | informacja |
| Ten sam adres blokowany przez CrowdSec na ≥ 2 serwerach | w 24 h | informacja |

### 9. Alarmy i powiadomienia

- Alarm ma stan: otwarty → potwierdzony (ktoś się tym zajmuje) → zamknięty, z notatką i autorem.
- Grupowanie: ta sama reguła + ten sam klucz (konto, adres, źródło) dopisuje się do otwartego alarmu zamiast
  tworzyć nowy.
- Wyciszenie reguły dla konkretnego klucza (np. adres naszego testu) na czas albo na stałe, z powodem.
- Kanały: e-mail dla wszystkich alarmów, SMS (SMSAPI) tylko dla krytycznych. Odbiorcy ustawiani w panelu.
  Codzienne podsumowanie e-mailem rano (co się działo, co jest otwarte).

### 10. Panel

Ekrany w wyglądzie Noc (porównywane z makietą portalu „W aplikacji”):

- **Przegląd** – otwarte alarmy, stan każdego źródła (żyje / milczy / porzuca), wykres ruchu i błędów z 24 h,
  najaktywniejsze adresy.
- **Alarmy** – lista z filtrem stanu i wagi; szczegóły: przyczyna, oś czasu zdarzeń, potwierdź / zamknij / wycisz.
- **Zdarzenia** – wyszukiwanie po źródle, rodzaju, adresie IP, koncie, czasie; z adresu IP przejście do „wszystko
  od tego adresu”.
- **Źródła** – dodawanie (klucz pokazany raz + instrukcja), obrót i unieważnienie klucza, ostatnie zgłoszenie,
  wersja paczki/agenta.
- **Reguły** – progi, włącz/wyłącz, wyciszenia.
- **Ustawienia** – odbiorcy powiadomień, adres serwera pośredniczącego, adresy dozwolone (nasze serwery, Cloudflare).

### 11. Dostęp do panelu

- Logowanie przez portal mikroapps (OIDC). Portal wpuszcza do aplikacji tylko w imieniu firmy, która ją ma włączoną,
  więc CyberWorks jest zarejestrowany w portalu (`apps:upsert`) i włączony **tylko** dla jednej wewnętrznej firmy
  naszego zespołu. Aplikacja sprawdza dodatkowo, że `organization_id` z tokenu to ta firma (zmienna środowiskowa).
  *(decyzja projektowa)*
- Wejść może tylko osoba z listy dozwolonych (`sub` z portalu), trzymanej w bazie i uzupełnianej poleceniem z linii
  komend; pierwsza osoba z zmiennej środowiskowej. Lista działa niezależnie od firmy: nawet gdyby ktoś włączył
  aplikację w innej firmie, nie wejdzie.
- Jedna rola: wszyscy z listy mają te same prawa (zespół jest mały).
- Logowania do panelu i zmiany ustawień są zapisywane jako zdarzenia samej centrali (widać je w panelu).

### 12. Pilnowanie samej centrali

- Zewnętrzny monitor dostępności (darmowy serwis typu „dead man's switch”) odpytuje stronę zdrowia centrali;
  sprawdza też, że worker reguł działał w ostatnich minutach. Brak odpowiedzi → e-mail / SMS z zewnątrz.
- Sekrety (klucz SMSAPI, sekrety OIDC) tylko w zmiennych środowiskowych Railway.

### 13. Przechowywanie

- Zdarzenia z adresem IP lub kontem: 90 dni, potem usuwane.
- Liczniki ruchu bez adresów IP: 13 miesięcy (do porównań rok do roku).
- Alarmy z notatkami: 13 miesięcy; zdarzenia, które je wywołały, w alarmie zostają zredukowane do podsumowania po
  90 dniach.

## Kolejność dostarczania (propozycja)

1. Centrala: źródła i klucze, API przyjmowania, zdarzenia, panel Zdarzenia/Źródła, logowanie przez portal.
2. Reguły, alarmy, e-mail i SMS, Przegląd, pilnowanie centrali.
3. Paczka `app-kit/security` i wpięcie w portal oraz Bookworks.
4. Serwer pośredniczący; agent + CrowdSec + poprawka real IP na pierwszym serwerze (wpworks); paczka Laravel
   w wpworks; zamknięcie SSH dla świata.
5. Wpięcie paczki w pozostałe aplikacje mikroapps, kolejne serwery.

## Repozytorium

Nowe repozytorium `cyberworks` z jedną aplikacją, na wzór KanbanWorks/SignWorks, z app-kit dołączonym przez
vendoring jak w pozostałych aplikacjach. *(decyzja projektowa)* Paczka `security/` powstaje w repozytorium
`mikroapps-app-kit`. Wszystkie pięć mikroappek używa app-kit 0.3.0, więc wpięcie paczki to `app-kit sync` + kilka
wywołań w każdej z nich; portal ma własny kod i wpina ją osobno.

## Zakres zmian poza CyberWorks (decyzja właściciela)

Budowa obejmuje też wpięcie zdarzeń w istniejący kod, nie tylko opis do przekazania:

- `mikroapps-app-kit`: nowa ścieżka `security/` i nowa wersja pakietu.
- Portal mikroapps: zdarzenia logowania (udane, nieudane, blokady), zmiany ról i członków, odrzucone tokeny, złe
  podpisy, eksporty; ukrycie CyberWorks w katalogu aplikacji dla firm (aplikacja tylko dla wewnętrznej firmy).
- Pięć mikroappek (Bookworks, KanbanWorks, TableWorks, SignWorks, FormWorks): `app-kit sync` + wywołania paczki
  w miejscach logowania, nadawania dostępu, webhooków i eksportów + podsumowania ruchu.
- wpworks: paczka Laravel, poprawka real IP w szablonie nginx.

Każde repozytorium zmieniamy na osobnej gałęzi, zgodnie z jego zasadami pracy (np. w Bookworks tylko swój katalog,
bez commitów, jeśli tak mówi jego CLAUDE.md).

## Zostawione budowniczemu

- Dokładny schemat tabel, indeksy i sposób usuwania starych danych (np. partycje dzienne).
- Język i sposób dystrybucji agenta (propozycja: jeden plik binarny, łatwy do zainstalowania na każdym serwerze).
- Źródło bazy GeoIP (z licencją pozwalającą na użycie komercyjne) i jej odświeżanie.
- Układ ekranów w ramach Noc, wykresy, teksty.
- Dostawca e-mail (najlepiej ten sam, co w portalu) i dokładna lista ścieżek-pułapek.
- Szczegóły ponawiania, limitów zapytań i rozmiarów paczek.
