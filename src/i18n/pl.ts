/**
 * Shared Polish UI strings (app, common, shell, not-found). Feature modules keep their strings in
 * `modules/<module>.ts`; everything is exposed through `t` from `@/i18n` (see `index.ts`).
 */
export const pl = {
  app: {
    name: "WatchWorks",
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
  notFound: {
    title: "Nie znaleziono",
    description: "Ta strona nie istnieje.",
  },
} as const;

export type SharedMessages = typeof pl;
