/**
 * Detection rules (`t.rules.…`): display names and the alert title/reason templates filled by each rule
 * (src/server/rules/defs/*). Titles stay ≤ 80 chars; reasons are one plain sentence saying what happened and why it
 * is suspicious. Counts are written as „label: N” so Polish plural forms never go wrong.
 */
export const rules = {
  unknownAccount: "nieznane",
  defs: {
    "login-failures-account": {
      name: "Seria nieudanych logowań na jedno konto",
      title: (v: { count: number }) => `Nieudane logowania na jedno konto: ${v.count}`,
      reason: (v: { count: number; minutes: number; threshold: number }) =>
        `W ciągu ostatnich ${v.minutes} min liczba nieudanych prób logowania na to samo konto wyniosła ${v.count} ` +
        `(próg: ${v.threshold}), co wskazuje na zgadywanie hasła.`,
    },
    "login-failures-ip": {
      name: "Seria nieudanych logowań z jednego adresu (wiele kont)",
      title: (v: { ip: string; count: number }) => `Nieudane logowania z adresu ${v.ip}: ${v.count}`,
      reason: (v: { ip: string; count: number; accounts: number; minutes: number; threshold: number }) =>
        `Z adresu ${v.ip} w ciągu ostatnich ${v.minutes} min liczba nieudanych prób logowania wyniosła ${v.count} ` +
        `(próg: ${v.threshold}), a liczba różnych kont: ${v.accounts}, co wskazuje na atak na wiele kont naraz.`,
    },
    "login-success-after-failures": {
      name: "Udane logowanie po serii nieudanych",
      title: () => "Udane logowanie po serii nieudanych prób",
      reason: (v: { failures: number; minutes: number; threshold: number }) =>
        `Konto zalogowało się poprawnie, choć w ciągu ${v.minutes} min wcześniej liczba nieudanych prób na nie ` +
        `wyniosła ${v.failures} (próg: ${v.threshold}), więc hasło mogło zostać odgadnięte.`,
    },
    "admin-new-country": {
      name: "Logowanie administratora / właściciela z nowego kraju",
      title: (v: { country: string }) => `Logowanie administratora z nowego kraju: ${v.country}`,
      reason: (v: { country: string; role: string; days: number }) =>
        `Konto z rolą ${v.role} zalogowało się z kraju ${v.country}, z którego nie logowało się w ciągu ostatnich ` +
        `${v.days} dni, co może oznaczać przejęcie konta.`,
    },
    "admin-granted": {
      name: "Nadanie roli administratora",
      title: () => "Nadano uprawnienia administratora",
      titleOffHours: () => "Nadano uprawnienia administratora poza godzinami pracy",
      reason: (v: { time: string }) =>
        `Konto otrzymało uprawnienia administratora (o ${v.time} czasu polskiego), a każde takie nadanie warto ` +
        `potwierdzić, bo daje pełny dostęp.`,
      reasonOffHours: (v: { time: string; from: string; to: string }) =>
        `Konto otrzymało uprawnienia administratora o ${v.time} czasu polskiego, poza godzinami ${v.from}–${v.to}, ` +
        `kiedy nikt z zespołu zwykle tego nie robi, co może oznaczać przejęte konto.`,
    },
    "ssh-admin-outside-tunnel": {
      name: "Logowanie administracyjne SSH spoza serwera pośredniczącego",
      title: (v: { ip: string }) => `SSH spoza serwera pośredniczącego: ${v.ip}`,
      reason: (v: { ip: string; account: string }) =>
        `Konto administracyjne ${v.account} zalogowało się przez SSH z adresu ${v.ip}, który nie jest adresem ` +
        `serwera pośredniczącego, a zapora powinna takie połączenie zablokować.`,
    },
    "http-scan-ip": {
      name: "Skok błędów 401/403/404 z jednego adresu (skanowanie)",
      title: (v: { ip: string; count: number }) => `Skanowanie z adresu ${v.ip} (błędy 4xx: ${v.count})`,
      reason: (v: { ip: string; count: number; minutes: number; threshold: number }) =>
        `Z adresu ${v.ip} w ciągu ostatnich ${v.minutes} min liczba odpowiedzi 401/403/404 wyniosła ${v.count} ` +
        `(próg: ${v.threshold}), co wygląda na skanowanie w poszukiwaniu słabych punktów.`,
    },
    "trap-paths": {
      name: "Ścieżki-pułapki",
      title: (v: { ip: string; count: number }) => `Ścieżki-pułapki z adresu ${v.ip}: ${v.count}`,
      reason: (v: { ip: string; count: number; minutes: number; threshold: number; examples: string }) =>
        `Adres ${v.ip} w ciągu ostatnich ${v.minutes} min odpytał różne ścieżki-pułapki (liczba: ${v.count}, ` +
        `próg: ${v.threshold}, np. ${v.examples}), których zwykły użytkownik nigdy nie otwiera.`,
    },
    "wp-login-burst": {
      name: "Seria POST na /wp-login.php / /xmlrpc.php z jednego adresu",
      title: (v: { ip: string }) => `Seria POST na wp-login z adresu ${v.ip}`,
      reason: (v: { ip: string; count: number; minutes: number; threshold: number }) =>
        `Z adresu ${v.ip} w ciągu ostatnich ${v.minutes} min liczba żądań POST na /wp-login.php lub /xmlrpc.php ` +
        `wyniosła ${v.count} (próg: ${v.threshold}), co wskazuje na zgadywanie haseł WordPress.`,
    },
    "errors-5xx": {
      name: "Skok błędów 5xx w usłudze",
      title: (v: { source: string; percent: string }) => `Błędy 5xx w ${v.source}: ${v.percent}%`,
      reason: (v: { source: string; percent: string; errors: number; total: number; minutes: number; threshold: number }) =>
        `W ostatnich ${v.minutes} min ${v.percent}% żądań do ${v.source} zakończyło się błędem 5xx ` +
        `(${v.errors} z ${v.total}, próg: ${v.threshold}%), co może oznaczać awarię albo atak przeciążeniowy.`,
    },
    "webhook-signatures": {
      name: "Złe podpisy webhooków",
      title: (v: { source: string; count: number }) => `Złe podpisy webhooków w ${v.source}: ${v.count}`,
      reason: (v: { source: string; count: number; minutes: number; threshold: number }) =>
        `W ciągu ostatnich ${v.minutes} min ${v.source} odrzucił webhooki ze złym podpisem (liczba: ${v.count}, ` +
        `próg: ${v.threshold}), co może oznaczać próbę podszycia się pod nadawcę albo zły sekret.`,
    },
    "large-export": {
      name: "Nietypowo duży eksport danych",
      title: (v: { records: number }) => `Duży eksport danych (rekordów: ${v.records})`,
      reasonOverLimit: (v: { records: number; limit: number }) =>
        `Jeden eksport objął rekordów: ${v.records}, czyli więcej niż limit ${v.limit}, co może oznaczać ` +
        `wynoszenie danych.`,
      reasonOverMedian: (v: { records: number; multiplier: number; median: number; days: number }) =>
        `Jeden eksport objął rekordów: ${v.records}, ponad ${v.multiplier}× więcej niż mediana tego konta ` +
        `z ${v.days} dni (${v.median}), co może oznaczać wynoszenie danych.`,
    },
    "source-silent": {
      name: "Źródło milczy",
      title: (v: { source: string }) => `Źródło ${v.source} milczy`,
      reason: (v: { source: string; minutes: number; interval: number }) =>
        `Źródło ${v.source} nie odezwało się od ${v.minutes} min, choć powinno co ${v.interval} s, więc agent ` +
        `albo aplikacja mogły przestać działać lub ktoś je wyłączył.`,
    },
    "source-dropping": {
      name: "Źródło porzuca zdarzenia",
      title: (v: { source: string }) => `Źródło ${v.source} porzuca zdarzenia`,
      reason: (v: { source: string; count: number; minutes: number }) =>
        `Źródło ${v.source} zgłosiło w ciągu ostatnich ${v.minutes} min porzucone zdarzenia (liczba: ${v.count}), ` +
        `więc obraz bezpieczeństwa tej usługi jest niepełny.`,
    },
    "crowdsec-multi-server": {
      name: "Ten sam adres blokowany przez CrowdSec na wielu serwerach",
      title: (v: { ip: string; count: number }) => `Adres ${v.ip} blokowany na serwerach: ${v.count}`,
      reason: (v: { ip: string; count: number; hours: number; threshold: number }) =>
        `CrowdSec zablokował adres ${v.ip} na wielu serwerach (liczba: ${v.count}, próg: ${v.threshold}) ` +
        `w ciągu ostatnich ${v.hours} godz., co oznacza atak na całą infrastrukturę, a nie na jedną usługę.`,
    },
    "serverworks-reported": {
      name: "Błąd zgłoszony przez ServerWorks",
      title: (v: { event: string; target: string }) => `ServerWorks: ${v.event} (${v.target})`,
      reason: (v: { event: string; target: string; severity: string; count: number; minutes: number }) =>
        `ServerWorks zgłosił zdarzenie ${v.event} dla ${v.target} z wagą „${v.severity}” (zgłoszeń w ciągu ` +
        `ostatnich ${v.minutes} min: ${v.count}), czyli operacja na serwerach się nie udała albo coś przestało ` +
        `działać – szczegóły są w historii ServerWorks.`,
      noTarget: "nieznany cel",
    },
  },
  panel: {
    title: "Reguły",
    lead: "Progi wykrywania, włączanie reguł i wyciszenia.",
    enabled: "Włączona",
    disabledBadge: "wyłączona",
    save: "Zapisz",
    saved: "Reguła zapisana.",
    defaultValue: (v: string) => `domyślnie: ${v}`,
    storedInvalid: "Zapisane progi były błędne – działają wartości domyślne.",
    stringsHint: "Jedna wartość w wierszu.",
    mutes: "Wyciszenia",
    mutesEmpty: "Brak aktywnych wyciszeń.",
    muteColumns: { rule: "Reguła", key: "Klucz", until: "Do", reason: "Powód", by: "Kto" },
    muteForever: "na stałe",
    muteDelete: "Usuń",
    muteDeleteTitle: "Usunąć wyciszenie?",
    muteDeleteDescription: "Kolejne wykrycia znów utworzą alarm.",
    muteDeleted: "Wyciszenie usunięte.",
  },
  params: {
    threshold: "Próg (liczba)",
    windowMinutes: "Okno (minuty)",
    minAccounts: "Najmniej kont",
    roles: "Role administracyjne",
    lookbackDays: "Okres porównania (dni)",
    fromHour: "Godziny pracy od (czas polski)",
    toHour: "Godziny pracy do (czas polski)",
    thresholdPercent: "Próg (%)",
    minRequests: "Najmniej żądań w oknie",
    multiplier: "Krotność mediany",
    minRecords: "Najmniej rekordów, by zgłosić",
    maxRecords: "Limit rekordów",
    intervalMultiplier: "Krotność oczekiwanego odstępu",
    minSources: "Najmniej serwerów",
    origins: "Pochodzenie decyzji",
  },
} as const;
