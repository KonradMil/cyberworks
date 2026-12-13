/** The overview screen „Przegląd” (`t.overview.…`). Counts are written as „label: N” so plural forms never go wrong. */
export const overview = {
  title: "Przegląd",
  lead: "Otwarte alarmy, stan źródeł i ruch z ostatnich 24 godzin.",
  openAlerts: "Otwarte alarmy",
  openAlertsLink: "Wszystkie alarmy",
  noOpenAlerts: "Brak otwartych alarmów.",
  sources: "Źródła",
  sourcesLink: "Zarządzaj źródłami",
  noSources: "Nie ma jeszcze żadnego źródła. Dodaj pierwsze w zakładce Źródła.",
  lastSeen: (when: string) => `ostatnio: ${when}`,
  /** Banner when notification is not working (same conditions as `notify` in /api/health). */
  notifyProblem: {
    title: "Powiadomienia nie docierają",
    stale: (count: number) =>
      `Alarmy czekające na powiadomienie dłużej niż 15 minut: ${count}. Sprawdź, czy działa worker i ustawienia SMTP / SMSAPI.`,
    staleLink: "Pokaż alarmy",
    noEmailRecipient: "Żaden odbiorca nie dostaje alarmów e-mailem. Dodaj odbiorcę z adresem e-mail i zaznacz „E-mail o każdym alarmie”.",
    noEmailRecipientLink: "Odbiorcy w ustawieniach",
  },
  traffic: {
    title: "Ruch i błędy – 24 h",
    description: "Żądania HTTP ze wszystkich źródeł na godzinę (czas polski).",
    chartTitle: "Żądania HTTP na godzinę w ostatnich 24 godzinach",
    chartDesc: (total: number, client: number, server: number) =>
      `Łącznie żądań: ${total}, w tym błędów 4xx: ${client}, błędów 5xx: ${server}.`,
    ok: "2xx/3xx",
    client4xx: "4xx",
    server5xx: "5xx",
    hour: "Godzina",
    requests: "Żądania",
    empty: "Brak ruchu w ostatnich 24 godzinach.",
    tableToggle: "Pokaż dane w tabeli",
    yAxis: "żądania / h",
  },
  topIps: {
    title: "Najaktywniejsze adresy – 24 h",
    ip: "Adres",
    requests: "Żądania",
    errors4xx: "Błędy 4xx",
    events: "Zdarzenia",
    empty: "Brak adresów w ostatnich 24 godzinach.",
    filterBy: (ip: string) => `Pokaż zdarzenia z adresu ${ip}`,
  },
} as const;
