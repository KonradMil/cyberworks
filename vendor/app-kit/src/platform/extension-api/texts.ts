/**
 * Polish defaults of the view / panel APIs (titles and descriptions published in the manifest, `userMessage`s and 422
 * messages). App-neutral; every app overrides what names its own lists ("lista rezerwacji").
 */

const doc = (title: string, description: string) => ({ title, description });

export const VIEW_TEXTS_PL = {
  resourceTitle: "Zapisany widok",
  shared: "wspólny",
  private: "prywatny",
  filterTarget: (targets: string) => `Lista, której dotyczy widok: ${targets}.`,
  filterVisibility: "Tylko wspólne (shared) albo tylko prywatne (private).",
  props: {
    viewId: doc("Widok", "Identyfikator zapisanego widoku."),
    viewName: doc("Nazwa widoku", "1–60 znaków."),
    target: doc("Lista", "Lista, której dotyczy widok (typ zasobu tej aplikacji)."),
    shared: doc("Wspólny", "true – widok wspólny, widzą go wszyscy z dostępem do listy; false – prywatny, widzi go tylko osoba wywołująca. Klucz API firmy: tylko true."),
    definition: doc(
      "Definicja widoku (format w wersji 1)",
      "Filtry (łączone przez AND), kolumny i sortowanie. Dozwolone nazwy i wartości: akcja <app>.view.options. Pola własne: cf.<key>. Daty: RRRR-MM-DD albo today, today+N, today-N. columns: null = domyślne kolumny listy.",
    ),
    optionsTarget: doc("Lista", "Tylko ta lista; pominięte = wszystkie."),
  },
  actions: {
    create: doc("Utwórz zapisany widok", "Zapisuje widok listy w panelu: filtry, kolumny i sortowanie (format widoku w wersji 1). Widok niczego nie ukrywa ani nie odsłania – każdy widzi w nim tylko dane, do których ma dostęp."),
    update: doc("Zmień zapisany widok", "Zmienia nazwę i/lub definicję widoku (definicja zastępuje poprzednią w całości)."),
    setShared: doc("Udostępnij widok zespołowi lub cofnij udostępnienie", "shared: true – widok staje się wspólny; shared: false – wspólny widok staje się prywatnym widokiem osoby wywołującej."),
    delete: doc("Usuń zapisany widok", "Usuwa widok na stałe (dane na liście się nie zmieniają)."),
    options: doc("Co może zawierać zapisany widok", "Tylko odczyt – wywołaj PRZED utworzeniem lub zmianą widoku: dozwolone filtry z wartościami, kolumny, sortowania, pola własne i limity każdej listy."),
  },
  options: {
    date: "Data: RRRR-MM-DD (dzień w strefie firmy) albo względnie today, today+N, today-N.",
    text: "Szukany tekst.",
    enum: "Jedna z wartości z values.",
    ref: "Identyfikator obiektu z values.",
  },
  issues: {
    filterUnavailable: (field: string) => `Filtr ${field} nie jest dostępny dla tej osoby.`,
    unknownFilter: (field: string) => `Nieznany filtr ${field} (albo pole własne nie istnieje lub jest zarchiwizowane).`,
    invalidFilterValue: (field: string) => `Nieprawidłowa wartość filtra ${field}. Poprawne wartości: akcja <app>.view.options.`,
    allowed: (list: string) => `Dostępne: ${list}.`,
    tooManyCustomFieldFilters: (max: number) => `Najwyżej ${max} filtrów z polami własnymi.`,
    unknownColumn: (column: string) => `Nieznana kolumna ${column} (albo pole własne nie istnieje lub jest zarchiwizowane).`,
    tooManyCustomFieldColumns: (max: number) => `Najwyżej ${max} kolumn z polami własnymi.`,
    invalidSort: (field: string) => `Tej listy nie można sortować według ${field}.`,
    unknownTarget: "Nie ma takiej listy.",
    personalViewForKey: "Klucz API firmy tworzy tylko widoki wspólne (shared: true) – prywatny widok należy do osoby.",
  },
  errors: {
    forbidden: "Tego widoku nie możesz zmienić. Wspólne widoki zmieniają uprawnione osoby, prywatny – tylko jego autor.",
    limit: "Osiągnięto limit widoków na tej liście. Usuń widok, którego już nie potrzebujesz.",
    privateNeedsSignIn: "Prywatny widok można zapisać dopiero po pierwszym zalogowaniu do aplikacji. Zaloguj się albo utwórz widok wspólny.",
  },
};

export type ViewTexts = typeof VIEW_TEXTS_PL;
export type ViewTextsOverride = {
  [K in keyof ViewTexts]?: ViewTexts[K] extends (...a: never[]) => unknown ? ViewTexts[K] : ViewTexts[K] extends object ? Partial<ViewTexts[K]> : ViewTexts[K];
};

export const PANEL_TEXTS_PL = {
  resourceTitle: "Panel",
  filterPlacement: (placements: string) => `Miejsce panelu: ${placements}.`,
  props: {
    panelId: doc("Panel", "Identyfikator panelu."),
    direction: doc("Kierunek", "up – wyżej, down – niżej (w obrębie tego samego miejsca)."),
    definition: doc(
      "Definicja panelu (format w wersji 1)",
      "Lista obiektów innej aplikacji powiązanych z oglądanym obiektem: placement, title, source (app, type, scope), columns (ścieżki w obiekcie tamtej aplikacji), sort, limit, actions (link, create).",
    ),
  },
  actions: {
    create: doc("Dodaj panel", "Dodaje panel z listą obiektów innej aplikacji powiązanych z oglądanym obiektem. Każdy widzi w panelu tylko to, do czego ma dostęp w tamtej aplikacji. Panel jest sprawdzany względem włączonych aplikacji firmy."),
    update: doc("Zmień panel", "Zastępuje definicję panelu w całości. Zmiana miejsca przenosi panel na koniec listy w nowym miejscu."),
    move: doc("Przesuń panel", "Zamienia panel miejscami z sąsiednim w tym samym miejscu: up – wyżej, down – niżej."),
    delete: doc("Usuń panel", "Usuwa panel na stałe. Dane w drugiej aplikacji i powiązania zostają."),
  },
  issues: {
    placement: (allowed: string) => `Nie ma takiego miejsca na panele – dozwolone: ${allowed}.`,
    ownApp: "Panel pokazuje obiekty innej aplikacji.",
    appDisabled: (app: string) => `Aplikacja ${app} nie jest włączona dla firmy.`,
    sourceUnreadable: (type: string) => `Nie można czytać obiektów ${type} (aplikacja ich nie udostępnia albo brak zakresu).`,
    scopeUnreadable: (type: string) => `Nie można czytać miejsc typu ${type}.`,
    createUnavailable: (action: string) => `Akcja ${action} nie istnieje w aplikacji źródła, nie tworzy obiektów typu source.type albo nie można jej wywołać.`,
    linkUnsupported: (type: string) => `Obiektów ${type} nie da się wyszukać – ustaw link: false.`,
    allowed: (list: string) => `Dostępne: ${list}.`,
  },
  errors: {
    forbidden: "Panele zmienia tylko właściciel firmy.",
    limit: (max: number) => `W tym miejscu jest już ${max} paneli – najwięcej, ile można. Usuń panel, którego już nie potrzebujesz.`,
  },
};

export type PanelTexts = typeof PANEL_TEXTS_PL;
export type PanelTextsOverride = {
  [K in keyof PanelTexts]?: PanelTexts[K] extends (...a: never[]) => unknown ? PanelTexts[K] : PanelTexts[K] extends object ? Partial<PanelTexts[K]> : PanelTexts[K];
};

function merge<T extends Record<string, unknown>>(base: T, o: Record<string, unknown> = {}): T {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(o)) {
    const b = base[k];
    out[k] = b && typeof b === "object" && !Array.isArray(b) && v && typeof v === "object" ? { ...(b as object), ...(v as object) } : v;
  }
  return out as T;
}

export const mergeViewTexts = (o?: ViewTextsOverride): ViewTexts => merge(VIEW_TEXTS_PL, o as Record<string, unknown>);
export const mergePanelTexts = (o?: PanelTextsOverride): PanelTexts => merge(PANEL_TEXTS_PL, o as Record<string, unknown>);

/** Replaces `<app>` with the app key in every text (strings and the strings functions return). */
export function withAppKey<T>(texts: T, app: string): T {
  const fix = (v: unknown): unknown => {
    if (typeof v === "string") return v.replaceAll("<app>", app);
    if (typeof v === "function") return (...a: unknown[]) => fix((v as (...x: unknown[]) => unknown)(...a));
    if (v && typeof v === "object" && !Array.isArray(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)]));
    return v;
  };
  return fix(texts) as T;
}
