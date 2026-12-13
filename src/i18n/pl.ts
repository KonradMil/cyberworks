/**
 * Shared Polish UI strings (app, common, shell, not-found). Feature modules keep their strings in
 * `modules/<module>.ts`; everything is exposed through `t` from `@/i18n` (see `index.ts`).
 */
export const pl = {
  app: {
    name: "CyberWorks",
    tagline: "Monitoring bezpieczeństwa usług mikroapps",
  },
  common: {
    save: "Zapisz",
    cancel: "Anuluj",
    close: "Zamknij",
    loading: "Ładowanie…",
    genericError: "Coś poszło nie tak. Spróbuj ponownie.",
    backHome: "Wróć do przeglądu",
  },
  shell: {
    home: "Przegląd",
  },
  auth: {
    logout: "Wyloguj",
    portalAccount: "Konto w mikroapps",
    backToPortal: "Wróć do mikroapps",
    userMenu: "Menu użytkownika",
    signedOut: {
      title: "Wylogowano",
      description: "Wylogowano z CyberWorks.",
      signIn: "Zaloguj się ponownie",
    },
    signInError: {
      title: "Nie udało się zalogować",
      cancelled: "Logowanie zostało przerwane.",
      app_not_enabled: "CyberWorks nie jest włączony dla żadnej z Twoich firm w mikroapps.",
      no_company: "Nie należysz jeszcze do żadnej firmy w mikroapps.",
      expired: "Sesja logowania wygasła albo została otwarta w innej karcie. Zaloguj się ponownie.",
      no_organization: "mikroapps nie przekazało, w której firmie się logujesz. Zaloguj się ponownie i wybierz firmę.",
      unavailable: "mikroapps jest chwilowo niedostępne. Spróbuj ponownie za chwilę.",
      failed: "Coś poszło nie tak podczas logowania. Spróbuj ponownie.",
      retry: "Zaloguj się ponownie",
      toPortal: "Przejdź do mikroapps",
    },
    /** Deliberately generic: never says which check (company, operator list) failed. */
    noAccess: {
      title: "Brak dostępu",
      description: "To konto nie ma dostępu do panelu CyberWorks.",
      logout: "Wyloguj i użyj innego konta",
    },
  },
  notFound: {
    title: "Nie znaleziono",
    description: "Ta strona nie istnieje.",
  },
} as const;

export type SharedMessages = typeof pl;
