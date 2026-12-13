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
  /** Stand-in for the signed-in operator until sign-in exists (src/components/shell/placeholder-operator.ts). */
  operator: { role: "Operator" },
} as const;
