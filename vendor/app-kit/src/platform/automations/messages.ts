/**
 * Polish texts of the automation server side (run log, run errors, issue messages, built-in steps, summaries) –
 * Bookworks' wording, overridable per app (`mergeAutomationTexts`). `{app}` names are filled with the host's
 * display name.
 */
import type { FieldInfo, RuleEnv, RuleIssue, StepRecord } from "../../automations";
import { appOfAction } from "../../automations";

export function automationTextsPl(appName: string) {
  return {
    limitReached: (max: number) => `Firma może mieć najwyżej ${max} reguł. Usuń regułę, której już nie potrzebujesz.`,
    autoDisabled: (n: number, error: string) => `Wyłączona automatycznie po ${n} kolejnych nieudanych uruchomieniach. Ostatni błąd: ${error}`,
    notFound: "Nie znaleziono reguły.",
    stepLabel: (n: number) => `Krok ${n}`,
    conditionLabel: (n: number) => `Warunek ${n}`,
    filterLabel: (n: number) => `Filtr ${n}`,
    actionOf: (app: string, title: string) => `${app}: ${title}`,
    issues: {
      invalid: (message: string) => `Nieprawidłowa wartość (${message}).`,
      unknownTrigger: "To zdarzenie nie jest już dostępne.",
      unknownTriggerNamed: (event: string) => `Zdarzenie „${event}” nie istnieje (albo nie jest już dostępne).`,
      availableEvents: (list: string) => `Dostępne zdarzenia: ${list}.`,
      didYouMean: (list: string) => `Może chodziło o: ${list}?`,
      availableSteps: (list: string) => `Wcześniejsze kroki: ${list}.`,
      mixedResources: "Jedna reguła może reagować tylko na zdarzenia jednego rodzaju obiektu.",
      unknownField: (field: string) => `Pole „${field}” nie istnieje (może zostało usunięte lub zarchiwizowane).`,
      unknownOption: (field: string) => `Wybrana wartość pola „${field}” nie istnieje (np. usunięta opcja listy).`,
      chooseValue: "Wybierz wartość.",
      operatorType: "Ten warunek działa tylko dla liczb i dat.",
      valueType: (expected: string) =>
        expected === "number" ? "Wpisz liczbę." : expected === "date" ? "Wpisz datę (RRRR-MM-DD) albo datę względną: today, today+1, today-1…" : "Wybierz Tak albo Nie.",
      unsupportedTrigger: (kind: string) => `Ten rodzaj wyzwalacza („${kind}”) nie jest obsługiwany.`,
      unknownResource: (resource: string) => `Rodzaj obiektów „${resource}” nie jest tu dostępny.`,
      unknownRole: (role: string) => `Rola „${role}” nie istnieje.`,
      available: (list: string) => `Dostępne: ${list}.`,
      unknownAction: (action: string) => `Akcja „${action}” nie jest dostępna – aplikacja nie jest włączona dla firmy albo nie ma już tej akcji.`,
      appNotEnabled: (action: string) => `Akcja „${action}” nie jest dostępna: aplikacja nie jest włączona dla firmy.`,
      scopeNotRequired: (action: string) => `${appName} nie ma uprawnienia do akcji „${action}”.`,
      irreversible: "Potwierdź, że reguła może wykonywać tę nieodwracalną akcję.",
      template: {
        unclosed: "Niedomknięte {{ – każda wartość kończy się }}.",
        bad_path: (near: string) => `Nieznana wartość ${near}.`,
        unknown_formatter: (near: string) => `Nieznany format „${near}”. Dostępne: date, time, datetime, money, upper, lower, trim, default.`,
        formatter_arg: (near: string) => (near === "default" ? 'Format default wymaga tekstu, np. | default:"brak".' : `Format „${near}” nie przyjmuje parametru.`),
      } as Record<string, string | ((near: string) => string)>,
      unknownValue: (value: string) => `Wartość {{${value}}} nie istnieje.`,
      unknownStep: (step: string) => `Krok „${step}” nie istnieje albo jest wykonywany później – można używać wyników tylko wcześniejszych kroków.`,
      input: {
        required: "To pole jest wymagane.",
        unknown_property: "Ta akcja nie przyjmuje tego pola.",
        type: "Nieprawidłowy typ wartości.",
        enum: "Wybierz jedną z dostępnych wartości.",
        const: "Wybierz jedną z dostępnych wartości.",
        too_short: "Za krótka wartość.",
        too_long: "Za długa wartość.",
        pattern: "Nieprawidłowy format.",
        format: (format: string) =>
          format === "uuid"
            ? "Wpisz identyfikator (UUID) albo wstaw wartość {{…}}."
            : format === "date-time"
              ? "Wpisz datę i godzinę w UTC (np. 2026-12-07T08:00:00Z) albo wstaw wartość {{…}}."
              : "Nieprawidłowy format.",
        too_small: "Za mała wartość.",
        too_big: "Za duża wartość.",
      } as Record<string, string | ((format: string) => string)>,
    },
    reasons: {
      conditions_not_met: (n: number) => `Warunek ${n} niespełniony`,
      loop_guard: "Zatrzymana: łańcuch automatyzacji jest za długi (ochrona przed zapętleniem)",
      rate_limited: (max: number) => `Pominięta: przekroczono limit ${max} uruchomień na godzinę`,
      rule_disabled: "Pominięta: reguła była wyłączona",
      rule_invalid: "Reguła wymaga poprawy",
      tenant_unavailable: "Pominięta: firma jest zawieszona",
      expired: "Przerwana: nie udało się jej wykonać w ciągu doby",
      retries_exhausted: "Nie powiodła się mimo ponownych prób",
      manual_retry: "Ponowiona ręcznie – czeka na wykonanie",
      schedule_missed: `Pominięte zaplanowane uruchomienia (${appName} nie działał o tej porze)`,
      schedule_late: "Pominięta: za późno na zaległe uruchomienie",
      selection_empty: "Żaden obiekt nie pasował – nic do zrobienia",
      selection_capped: "Za dużo pasujących obiektów",
      nothing_found: (n: number) => `Pominięta: krok ${n} nie znalazł powiązanego obiektu`,
      script_rate_limited: (n: number) => `Pominięta: krok ${n} – przekroczono godzinny limit uruchomień skryptów firmy`,
    } as Record<string, string | ((n: number) => string)>,
    log: {
      missedDetail: (count: number, first: string, last: string) =>
        count === 1 ? `Pominięto uruchomienie z ${first}.` : `Pominięto ${count} uruchomień (od ${first} do ${last}).`,
      lateDetail: (when: string, hours: number) => `Zaplanowane na ${when} – zaległe uruchomienie odbywa się najwyżej ${hours} godz. po czasie.`,
      cappedDetail: (matched: number, max: number) => `Pasowało ${matched} obiektów, uruchomiono dla pierwszych ${max}.`,
      scanCappedDetail: (scanned: number) => `Przejrzano pierwsze ${scanned} obiektów – zawęź filtry, by objąć wszystkie.`,
    },
    runErrors: {
      ruleInvalid: (problems: string) => `Reguła wymaga poprawy: ${problems}`,
      catalogUnavailable: "Nie udało się pobrać listy aplikacji z mikroapps – ponowimy próbę.",
      notConfigured: "Połączenie z innymi aplikacjami nie jest skonfigurowane (administrator).",
      tokenRefused: (app: string) => `mikroapps nie wydało dostępu do aplikacji ${app} – sprawdź, czy jest włączona dla firmy.`,
      transport: (app: string) => `Aplikacja ${app} nie odpowiada – ponowimy próbę.`,
      loop: "Łańcuch automatyzacji jest za długi (ochrona przed zapętleniem).",
      inputInvalid: "Dane kroku po wstawieniu wartości są nieprawidłowe",
      otherApp: (step: number, app: string) => `Krok ${step} nie powiódł się w aplikacji ${app}. Jej komunikat (w oryginale):`,
      otherAppUser: (step: number, app: string, message: string) => `Krok ${step} nie powiódł się w aplikacji ${app}: ${message}`,
      ownUser: (step: number, message: string) => `Krok ${step}: ${message}`,
      status: (status: number | null, error: string, message: string) => `${status ?? ""} ${error}${message ? `: ${message}` : ""}`.trim(),
      unexpected: "Nieoczekiwany błąd – ponowimy próbę.",
      scriptBusy: "Za dużo skryptów firmy działa jednocześnie – ponowimy próbę.",
      scriptsOwnerOnly: "Kod skryptów może dodawać i zmieniać tylko właściciel firmy.",
      appNotEnabled: (action: string) => `Akcja „${action}” nie jest dostępna: aplikacja nie jest włączona dla firmy.`,
      nothingFound: (step: string, path: string) =>
        `krok „${step}” nie znalazł powiązanego obiektu, więc nie ma wartości {{${path}}}. Zaznacz w nim „Pomiń resztę reguły, gdy nic nie znaleziono”, jeśli tak ma być.`,
    },
    builtin: {
      appName: "mikroapps",
      find: {
        title: "Znajdź powiązany obiekt",
        description:
          "Szuka obiektów innych aplikacji powiązanych z obiektem reguły (sekcja „Powiązania”). Kolejne kroki mogą użyć pierwszego znalezionego: {{steps.<nazwa>.first.id}}, liczby znalezionych: {{steps.<nazwa>.count}}.",
        ref: "Obiekt",
        refHint: "Adres obiektu (ref), którego powiązań szukamy, np. {{object.ref}} – obiekt, który uruchomił regułę.",
        type: "Rodzaj obiektu",
        typeHint: "Szukaj tylko obiektów tego rodzaju (np. kanbanworks.card). Puste = dowolny.",
        skipIfNone: "Pomiń resztę reguły, gdy nic nie znaleziono",
        skipIfNoneHint: "Bez tej opcji krok kończy się sukcesem z liczbą 0, a kroki, które potrzebują znalezionego obiektu, zgłoszą błąd.",
        count: "Liczba znalezionych",
        firstId: "Pierwszy znaleziony – identyfikator",
        firstRef: "Pierwszy znaleziony – adres (ref)",
        firstType: "Pierwszy znaleziony – rodzaj",
        items: "Wszystkie znalezione",
      },
      link: {
        title: "Powiąż obiekty",
        description: "Dodaje powiązanie (jak w sekcji „Powiązania”) między obiektem, który uruchomił regułę, a obiektem, który zwrócił wcześniejszy krok.",
        from: "Pierwszy obiekt",
        fromHint: "Adres obiektu (ref), np. {{object.ref}} – obiekt, który uruchomił regułę.",
        to: "Drugi obiekt",
        toHint: "Adres obiektu (ref), np. {{steps.karta.ref}} – wynik wcześniejszego kroku.",
      },
    },
    summary: {
      daily: "Codziennie",
      workdays: "W dni robocze",
      weekly: { mon: "W każdy poniedziałek", tue: "W każdy wtorek", wed: "W każdą środę", thu: "W każdy czwartek", fri: "W każdy piątek", sat: "W każdą sobotę", sun: "W każdą niedzielę" } as Record<string, string>,
      weekdays: (list: string) => `W dni: ${list}`,
      weekdaysShort: { mon: "pon.", tue: "wt.", wed: "śr.", thu: "czw.", fri: "pt.", sat: "sob.", sun: "niedz." } as Record<string, string>,
      monthFirst: "Pierwszego dnia miesiąca",
      monthLast: "Ostatniego dnia miesiąca",
      monthDay: (n: number) => `Co miesiąc ${n}. dnia`,
      at: (time: string) => `o ${time}`,
      day: (n: number) => (n === 0 ? "na dziś" : n === 1 ? "na jutro" : n === -1 ? "z wczoraj" : n > 0 ? `za ${n} dni` : `sprzed ${-n} dni`),
      button: (label: string, where: string) => `Przycisk „${label}” ${where}`,
      or: " lub ",
      /** Resource type → plural noun ("rezerwacje"); app-specific. */
      resources: {} as Record<string, string>,
      /** Resource type → where a button sits ("przy rezerwacji"); app-specific. */
      buttonWhere: {} as Record<string, string>,
    },
    /** Field path → label in issue messages; app-specific. */
    fields: {} as Record<string, string>,
  };
}

export type AutomationTexts = ReturnType<typeof automationTextsPl>;

type DeepPartial<T> = { [K in keyof T]?: T[K] extends (...a: never[]) => unknown ? T[K] : T[K] extends object ? DeepPartial<T[K]> : T[K] };
export type AutomationTextsOverride = DeepPartial<AutomationTexts>;

function merge<T>(base: T, over: unknown): T {
  if (!over || typeof over !== "object") return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(over as Record<string, unknown>)) {
    const b = out[k];
    out[k] = v && typeof v === "object" && !Array.isArray(v) && b && typeof b === "object" ? merge(b, v) : v;
  }
  return out as T;
}

export const mergeAutomationTexts = (appName: string, override?: AutomationTextsOverride): AutomationTexts => merge(automationTextsPl(appName), override);

// ---------------------------------------------------------------------------
// Issues → Polish messages
// ---------------------------------------------------------------------------

export interface IssueMessage {
  /** JSON Pointer into the definition (`/steps/0/input/title`). */
  path: string;
  message: string;
  allowed?: string[];
}

function fieldLabel(texts: AutomationTexts, env: RuleEnv | null, path: string): string {
  const all: FieldInfo[] = env ? [...env.triggers.flatMap((t) => t.fields), ...(env.selectable ?? []).flatMap((x) => x.fields)] : [];
  return all.find((f) => f.path === path)?.label ?? texts.fields[path] ?? path;
}

const call = (v: string | ((x: string) => string) | undefined, arg: string, fallback: string) => (typeof v === "function" ? v(arg) : (v ?? fallback));

export function issueMessage(texts: AutomationTexts, issue: RuleIssue, env: RuleEnv | null = null): IssueMessage {
  const t = texts.issues;
  const msg = (): string => {
    switch (issue.code) {
      case "invalid":
        return t.invalid(issue.message);
      case "unknown_trigger":
        return issue.event && issue.event !== "event" ? t.unknownTriggerNamed(issue.event) : t.unknownTrigger;
      case "mixed_resources":
        return t.mixedResources;
      case "unsupported_trigger":
        return t.unsupportedTrigger(issue.kind);
      case "unknown_resource":
        return t.unknownResource(issue.resource);
      case "unknown_role":
        return t.unknownRole(issue.role);
      case "unknown_field":
        return t.unknownField(fieldLabel(texts, env, issue.field));
      case "unknown_option":
        return issue.value === "" ? t.chooseValue : t.unknownOption(fieldLabel(texts, env, issue.field));
      case "operator_type":
        return t.operatorType;
      case "value_type":
        return t.valueType(issue.expected);
      case "unknown_action":
        return t.unknownAction(issue.action);
      case "action_unavailable":
        return issue.reason === "app_not_enabled" ? t.appNotEnabled(issue.action) : t.scopeNotRequired(issue.action);
      case "irreversible_not_acknowledged":
        return t.irreversible;
      case "input": {
        const c = issue.issue.code;
        if (c === "enum" && Array.isArray(issue.issue.params?.allowed)) return `${String(t.input.enum)} ${t.available((issue.issue.params!.allowed as unknown[]).join(", "))}`;
        return call(t.input[c], String(issue.issue.params?.format ?? ""), t.invalid(c));
      }
      case "template":
        return call(t.template[issue.error.code], issue.error.near ?? "", t.invalid(issue.error.code));
      case "unknown_value":
        return t.unknownValue(issue.value);
      case "unknown_step":
        return t.unknownStep(issue.step);
      default:
        return t.invalid((issue as { code: string }).code);
    }
  };
  const allowed = issue.allowed && issue.allowed.length > 0 ? issue.allowed : undefined;
  if (!allowed) return { path: issue.path, message: msg() };
  const list = allowed.join(", ");
  const suffix =
    issue.code === "unknown_trigger"
      ? t.availableEvents(list)
      : issue.code === "unsupported_trigger" || issue.code === "unknown_resource" || issue.code === "unknown_role"
        ? t.available(list)
        : issue.code === "unknown_step"
          ? t.availableSteps(list)
          : issue.code === "template"
            ? ""
            : t.didYouMean(issue.code === "unknown_value" ? allowed.map((a) => `{{${a}}}`).join(", ") : list);
  return { path: issue.path, message: suffix ? `${msg()} ${suffix}` : msg(), allowed };
}

export const issueMessages = (texts: AutomationTexts, issues: readonly RuleIssue[], env: RuleEnv | null = null) => issues.map((i) => issueMessage(texts, i, env));

/** One line for the run log: "Krok 1 (tytuł): …; Warunek 2: …" (at most 5 issues). */
export function issuesSummary(texts: AutomationTexts, issues: readonly RuleIssue[], env: RuleEnv | null = null): string {
  return issueMessages(texts, issues, env)
    .slice(0, 5)
    .map((i) => {
      const s = /^\/steps\/(\d+)(?:\/input(\/.*))?/.exec(i.path);
      const c = /^\/conditions\/(\d+)/.exec(i.path);
      const f = /^\/trigger\/forEach\/where\/(\d+)/.exec(i.path);
      const where = s
        ? `${texts.stepLabel(Number(s[1]) + 1)}${s[2] ? ` (${s[2].slice(1)})` : ""}`
        : c
          ? texts.conditionLabel(Number(c[1]) + 1)
          : f
            ? texts.filterLabel(Number(f[1]) + 1)
            : "";
      return where ? `${where}: ${i.message}` : i.message;
    })
    .join("; ");
}

/** One Polish line for a run's outcome (why skipped / failed); null for a success. */
export function runReasonText(texts: AutomationTexts, run: { reason: string | null; error: string | null }, limits: { runsPerHour: number }): string | null {
  const r = run.reason ?? "";
  const reasons = texts.reasons;
  const cond = /^conditions_not_met:(\d+)$/.exec(r);
  if (cond) return (reasons.conditions_not_met as (n: number) => string)(Number(cond[1]));
  const found = /^nothing_found:(\d+)$/.exec(r);
  if (found) return (reasons.nothing_found as (n: number) => string)(Number(found[1]));
  const capped = /^script_rate_limited:(\d+)$/.exec(r);
  if (capped) return (reasons.script_rate_limited as (n: number) => string)(Number(capped[1]));
  if (r === "rate_limited") return (reasons.rate_limited as (n: number) => string)(limits.runsPerHour);
  const fixed = reasons[r];
  if (typeof fixed === "string") return run.error && r !== "loop_guard" && r !== "rule_disabled" ? `${fixed}. ${run.error}` : fixed;
  return run.error;
}

/**
 * The run's error line. A target's `userMessage` (§3.6) is shown as it is behind "Krok N nie powiódł się w aplikacji
 * X:"; another app's own text (status, code, message – maybe English) is kept verbatim behind a Polish sentence.
 */
export function failedStepError(texts: AutomationTexts, ownApp: string, steps: readonly StepRecord[], appNameOf: (action: string) => string | undefined = () => undefined): string {
  const m = texts.runErrors;
  const s = steps.find((x) => x.status === "failed");
  if (!s) return "";
  const details = (s.details ?? []).map((d) => `${d.path || "/"} ${d.message}`).join(", ");
  const original = `${m.status(s.httpStatus ?? null, s.error ?? "", s.message ?? "")}${details ? ` (${details})` : ""}`;
  const app = appOfAction(s.action);
  const appName = appNameOf(s.action) ?? app;
  if (s.userMessage) return app !== ownApp ? m.otherAppUser(s.index + 1, appName, s.userMessage) : m.ownUser(s.index + 1, s.userMessage);
  if (s.error !== "input_invalid" && typeof s.httpStatus === "number" && app !== ownApp) return `${m.otherApp(s.index + 1, appName)} ${original}`;
  const emptyFind = s.error === "input_invalid" ? (s.missing ?? []).find((p) => /^steps\.[a-z][a-z0-9_]*\.first(\.|$)/.test(p)) : undefined;
  if (emptyFind) return `${texts.stepLabel(s.index + 1)}: ${m.nothingFound(emptyFind.split(".")[1]!, emptyFind)}`;
  const head = s.error === "input_invalid" ? m.inputInvalid : m.status(s.httpStatus ?? null, s.error ?? "", s.message ?? "");
  return `${texts.stepLabel(s.index + 1)}: ${head}${details ? ` (${details})` : ""}`;
}
