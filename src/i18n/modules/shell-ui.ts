/** App shell around every panel page: rail, navigation, confirmations (`t.shellUi.…`). */
export const shellUi = {
  confirm: "Potwierdź",
  working: "Chwileczkę…",
  typeToConfirm: (text: string) => `Aby potwierdzić, wpisz: ${text}`,
  rail: {
    label: "Nawigacja aplikacji",
    open: "Otwórz menu",
    menu: "Menu",
    skip: "Przejdź do treści",
    /** The panel's screens (spec §10), in rail order. */
    nav: { overview: "Przegląd", alerts: "Alarmy", events: "Zdarzenia", sources: "Źródła", rules: "Reguły", settings: "Ustawienia" },
  },
  /**
   * DB-IP Lite attribution (CC BY 4.0) at the rail's foot: the licensor's wording is kept as the link text, with a
   * Polish lead-in and the licence.
   */
  geoAttribution: {
    lead: "Geolokalizacja adresów:",
    link: "IP Geolocation by DB-IP",
    href: "https://db-ip.com",
    license: "(CC BY 4.0)",
  },
  /** The signed-in operator at the rail's foot (one role: every operator has the same rights). */
  operator: { role: "Operator" },
} as const;
