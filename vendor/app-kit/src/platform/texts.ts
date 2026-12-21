/**
 * User-facing default texts of the platform modules (Polish – contract §3.6: `userMessage` and validation `details`
 * are shown to the person as they are). Every function that produces one takes an optional `texts` override, so an
 * app keeps its wording in its own translation files:
 *
 *   createPlatformApi({ …, texts: mergeTexts({ validation: { required: t.platform.required } }) })
 *
 * Developer-facing `message`s stay English and are not configurable.
 */

/** Building tools (§3.9) – defaults of `createExtensionRights` and of the action pipeline's `configuration` check. */
export const EXTENSION_TEXTS = {
  appForbidden: "Inne aplikacje mogą odczytywać konfigurację, ale nie mogą jej zmieniać – zmienia ją osoba z firmy albo klucz API firmy.",
  roleForbidden: "Twoja rola nie pozwala zmieniać tej konfiguracji.",
  readForbidden: "Twoja rola nie pozwala oglądać tej konfiguracji.",
  personRequired: "Ten obiekt należy do osoby – klucz API firmy może tworzyć tylko obiekty wspólne.",
};

export type ExtensionTexts = typeof EXTENSION_TEXTS;

export interface PlatformTexts {
  /** Optional for compatibility with hand-built 0.2.0 texts objects; missing keys fall back to `EXTENSION_TEXTS`. */
  extensions?: Partial<ExtensionTexts>;
  errors: {
    idempotencyConflict: string;
    idempotencyInProgress: string;
    /** 403 `forbidden` of an action's declarative `roles` check. */
    roleForbidden: string;
  };
  validation: {
    required: string;
    unknownProperty: string;
    type: (expected: string) => string;
    types: Record<string, string>;
    tooShort: (min: number) => string;
    tooLong: (max: number) => string;
    tooFew: (min: number) => string;
    tooMany: (max: number) => string;
    tooSmall: (min: number) => string;
    tooBig: (max: number) => string;
    format: Record<string, string>;
    oneOf: (values: string) => string;
    invalid: string;
    /** Custom (refinement) messages of shared schemas, keyed by their English text. */
    custom: Record<string, string>;
  };
}

export const PL_TEXTS: PlatformTexts = {
  extensions: EXTENSION_TEXTS,
  errors: {
    idempotencyConflict: "Ta operacja została już wysłana z innymi danymi. Wyślij ją ponownie jako nową operację.",
    idempotencyInProgress: "Ta operacja jeszcze trwa. Spróbuj ponownie za chwilę.",
    roleForbidden: "Twoja rola w tej aplikacji nie pozwala na tę operację.",
  },
  validation: {
    required: "To pole jest wymagane.",
    unknownProperty: "Ta akcja nie przyjmuje tego pola – usuń je.",
    type: (expected) => `Nieprawidłowy typ wartości – oczekiwano: ${expected}.`,
    types: {
      string: "tekst",
      number: "liczba",
      int: "liczba całkowita",
      boolean: "true albo false",
      object: "obiekt",
      array: "lista",
      null: "null",
      record: "obiekt",
    },
    tooShort: (min) => (min <= 1 ? "Wartość nie może być pusta." : `Wartość musi mieć co najmniej ${min} znaków.`),
    tooLong: (max) => `Wartość może mieć najwyżej ${max} znaków.`,
    tooFew: (min) => `Lista musi mieć co najmniej ${min} ${min === 1 ? "element" : "elementy"}.`,
    tooMany: (max) => `Lista może mieć najwyżej ${max} elementów.`,
    tooSmall: (min) => `Wartość musi być co najmniej ${min}.`,
    tooBig: (max) => `Wartość może być najwyżej ${max}.`,
    format: {
      uuid: "Podaj identyfikator obiektu (UUID).",
      datetime: "Podaj chwilę w UTC w formacie ISO 8601, np. 2026-12-07T08:00:00Z.",
      date: "Podaj datę w formacie RRRR-MM-DD.",
      email: "Podaj poprawny adres e-mail.",
      url: "Podaj poprawny adres URL.",
      regex: "Nieprawidłowy format wartości.",
    },
    oneOf: (values) => `Dozwolone wartości: ${values}.`,
    invalid: "Nieprawidłowa wartość.",
    custom: {
      // Messages of the kit's own shared schemas (automations, views, panels, custom fields).
      "exactly one of event and events is required": "Podaj dokładnie jedno: event (jedno zdarzenie) albo events (2–8 zdarzeń).",
      "event types must be unique": "Zdarzenia nie mogą się powtarzać.",
      "conditions read the event and its object only": "Warunki mogą czytać tylko zdarzenie (event.…) i jego obiekt (object.…), nie wyniki kroków.",
      "this operator takes no value": "Ten warunek (empty / filled) nie przyjmuje wartości – usuń value.",
      "value is required": "Podaj wartość warunku (value).",
      "expected a list of values": "Warunek in wymaga listy wartości.",
      "expected one value": "Ten warunek przyjmuje jedną wartość, nie listę.",
      "step ids must be unique": "Nazwy kroków (id) nie mogą się powtarzać.",
      "each filter field may appear once": "Każde pole może wystąpić w filtrach tylko raz.",
      "duplicate column": "Kolumny nie mogą się powtarzać.",
      "option ids must be unique": "Każda opcja może wystąpić tylko raz.",
    },
  },
};

export type PlatformTextsOverride = {
  extensions?: Partial<ExtensionTexts>;
  errors?: Partial<PlatformTexts["errors"]>;
  validation?: Partial<Omit<PlatformTexts["validation"], "custom" | "types" | "format">> & {
    custom?: Record<string, string>;
    types?: Record<string, string>;
    format?: Record<string, string>;
  };
};

/** The defaults with an app's overrides (record-valued groups are merged key by key). */
export function mergeTexts(override: PlatformTextsOverride = {}, base: PlatformTexts = PL_TEXTS): PlatformTexts {
  const v = override.validation ?? {};
  return {
    extensions: { ...EXTENSION_TEXTS, ...base.extensions, ...override.extensions },
    errors: { ...base.errors, ...override.errors },
    validation: {
      ...base.validation,
      ...v,
      custom: { ...base.validation.custom, ...v.custom },
      types: { ...base.validation.types, ...v.types },
      format: { ...base.validation.format, ...v.format },
    },
  };
}
