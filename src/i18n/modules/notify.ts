/**
 * Notifications (`t.notify.…`): alert e-mails, alert SMS and the morning digest. Plain text; the HTML version is
 * derived from it. Counts are written as „label: N” so Polish plural forms never go wrong. SMS text is transliterated
 * to GSM-7 by the sender (no diacritics in the final message).
 */
export const notify = {
  severity: {
    info: "informacja",
    notice: "uwaga",
    warning: "ostrzeżenie",
    critical: "krytyczny",
  },
  state: {
    open: "otwarty",
    acknowledged: "przyjęty",
    closed: "zamknięty",
  },
  alertEmail: {
    subject: (v: { severity: string; title: string }) => `[WatchWorks] ${v.severity}: ${v.title}`,
    body: (v: {
      title: string;
      severity: string;
      state: string;
      reason: string;
      firstSeen: string;
      lastSeen: string;
      eventCount: number;
      url: string;
    }) =>
      [
        `Alarm WatchWorks: ${v.title}`,
        "",
        `Ważność: ${v.severity}`,
        `Stan: ${v.state}`,
        `Powód: ${v.reason}`,
        `Pierwsze wystąpienie: ${v.firstSeen}`,
        `Ostatnie wystąpienie: ${v.lastSeen}`,
        `Liczba zdarzeń: ${v.eventCount}`,
        "",
        `Szczegóły w panelu: ${v.url}`,
        "",
        "Wiadomość wysłana automatycznie przez WatchWorks. Odbiorców powiadomień ustawia się w panelu (Ustawienia).",
      ].join("\n"),
  },
  /** Before GSM-7 transliteration and title truncation (the URL is never cut). */
  sms: {
    prefix: "WatchWorks: ",
    separator: ". ",
  },
  digest: {
    subject: (v: { date: string }) => `[WatchWorks] Podsumowanie z ${v.date}`,
    intro: (v: { from: string; to: string }) => `Podsumowanie WatchWorks za okres ${v.from} – ${v.to} (czas polski).`,
    openHeading: (v: { count: number }) => `Otwarte alarmy (liczba: ${v.count}):`,
    newHeading: (v: { count: number }) => `Nowe alarmy w tym okresie (liczba: ${v.count}):`,
    silentHeading: (v: { count: number }) => `Milczące źródła (liczba: ${v.count}):`,
    topIpsHeading: "Adresy IP z największą liczbą błędów 4xx w tym okresie:",
    none: "– brak",
    alertLine: (v: { severity: string; state: string; title: string; since: string; eventCount: number; url: string }) =>
      `- [${v.severity}, ${v.state}] ${v.title} – od ${v.since}, zdarzeń: ${v.eventCount}\n  ${v.url}`,
    silentLine: (v: { source: string; lastSeen: string }) => `- ${v.source} – ostatni kontakt: ${v.lastSeen}`,
    ipLine: (v: { ip: string; errors: number; requests: number }) =>
      `- ${v.ip} – błędy 4xx: ${v.errors}, żądania: ${v.requests}`,
    more: (v: { count: number }) => `- … i kolejne (liczba: ${v.count}) – pełna lista w panelu`,
    panel: (v: { url: string }) => `Panel: ${v.url}`,
    footer: "Wiadomość wysłana automatycznie przez WatchWorks. Odbiorców podsumowania ustawia się w panelu (Ustawienia).",
  },
} as const;
