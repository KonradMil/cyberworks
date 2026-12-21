/**
 * Polish texts of the script step: failure messages for the person (`userMessage`), static-screen hints and the
 * titles / descriptions of the step's input schema. Apps may override them (`scriptTexts` is a plain object; pass
 * a replacement through `ScriptsConfig.texts` where offered) once more languages arrive.
 */
import type { ScriptLimits } from "./limits";

const kib = (b: number) => `${Math.round(b / 1024)} KiB`;
const mib = (b: number) => `${Math.round(b / (1024 * 1024))} MB`;

export type ScriptErrorCode =
  | "disabled"
  | "not_acknowledged"
  | "template_in_source"
  | "source_limit"
  | "forbidden"
  | "syntax_error"
  | "no_default"
  | "input_limit"
  | "input_invalid"
  | "time_limit"
  | "memory_limit"
  | "stack_limit"
  | "output_limit"
  | "output_invalid"
  | "no_result"
  | "script_error"
  | "timezone_invalid"
  | "busy"
  | "internal";

export const scriptTexts = {
  appName: "mikroapps",
  step: {
    title: "Uruchom skrypt",
    description:
      "Własny kod JavaScript liczący wartość z danych reguły (np. cenę z cennika zależnego od pojazdu). Skrypt nie ma dostępu do sieci, plików ani innych aplikacji – dane przekazujesz w polu „Dane wejściowe”, a wynik trafia do kolejnych kroków jako {{steps.<id>.…}}.",
    source: "Kod skryptu",
    sourceHint:
      "Treść funkcji `async (input, ctx) => { … }` albo moduł `export default async function (input, ctx) { … }`. Zwróć wartość JSON. Bez {{…}} w kodzie – dane przekazuj przez „Dane wejściowe”.",
    input: "Dane wejściowe",
    inputHint: "Dowolna wartość JSON; tu można używać {{…}} (np. {{object}} albo { \"pojazd\": \"{{object.customFields.pojazd}}\" }). W skrypcie dostępna jako `input`.",
    acknowledged: "Rozumiem, że to własny kod",
    acknowledgedHint: "Skrypty to funkcja dla zaawansowanych: kod uruchamia się przy każdym wyzwoleniu reguły, także ponownie przy powtórce.",
  },
  failure: {
    disabled: () => "Skrypty są wyłączone w tej aplikacji.",
    not_acknowledged: () => "Krok skryptu wymaga potwierdzenia „Rozumiem, że to własny kod” (acknowledgedScript: true).",
    template_in_source: () =>
      "Kod skryptu nie może zawierać {{…}} – dane z reguły przekaż w polu „Dane wejściowe” i czytaj je z `input` (tekst „{{” zapisz jako \"{\" + \"{\").",
    source_limit: (l: ScriptLimits) => `Kod skryptu przekracza limit rozmiaru (${kib(l.sourceBytes)}).`,
    forbidden: (what: string) => `Skrypt używa niedozwolonej konstrukcji: ${what}`,
    syntax_error: (detail: string) => `Błąd składni w skrypcie: ${detail}`,
    no_default: () => "Moduł skryptu musi eksportować domyślną funkcję: export default async function (input, ctx) { … }.",
    input_limit: (l: ScriptLimits, what: "size" | "depth") =>
      what === "size"
        ? `Dane wejściowe skryptu przekraczają limit rozmiaru (${kib(l.inputBytes)}).`
        : `Dane wejściowe skryptu są zbyt głęboko zagnieżdżone (limit ${l.depth} poziomów).`,
    input_invalid: (detail: string) => `Dane wejściowe skryptu nie są poprawną wartością JSON: ${detail}`,
    time_limit: (l: ScriptLimits) => `Skrypt przekroczył limit czasu (${l.timeMs} ms) i został przerwany.`,
    memory_limit: (l: ScriptLimits) => `Skrypt przekroczył limit pamięci (${mib(l.memoryBytes)}) i został przerwany.`,
    stack_limit: () => "Skrypt przekroczył limit głębokości wywołań (zbyt głęboka rekurencja) i został przerwany.",
    output_limit: (l: ScriptLimits, what: "size" | "depth") =>
      what === "size"
        ? `Wynik skryptu przekracza limit rozmiaru (${kib(l.outputBytes)}).`
        : `Wynik skryptu jest zbyt głęboko zagnieżdżony (limit ${l.depth} poziomów).`,
    output_invalid: (detail: string) => `Wynik skryptu nie jest poprawną wartością JSON: ${detail}`,
    no_result: () =>
      "Skrypt nie zakończył działania: zwrócona obietnica (Promise) nigdy się nie rozstrzyga. W skryptach nie ma zegarów ani sieci, na które można czekać.",
    script_error: (detail: string) => `Skrypt zgłosił błąd: ${detail}`,
    timezone_invalid: (tz: string) => `Nieznana strefa czasowa firmy: ${tz}.`,
    busy: () => "Zbyt wiele skryptów działa jednocześnie – krok zostanie powtórzony.",
    internal: () => "Wewnętrzny błąd środowiska skryptów – krok zostanie powtórzony.",
  },
  /** Static screen: the construct and why it cannot work (shown at save time). */
  screen: {
    import: "import / import() – skrypt nie może ładować modułów; cały kod musi być w jednym skrypcie.",
    require: "require() – skrypt nie może ładować modułów; cały kod musi być w jednym skrypcie.",
    process: "process – skrypt nie ma dostępu do procesu serwera ani zmiennych środowiskowych.",
    network: "fetch / XMLHttpRequest / WebSocket – skrypt nie ma dostępu do sieci. Dane z innych aplikacji pobierz wcześniejszym krokiem reguły i przekaż w „Danych wejściowych”.",
    timers: "setTimeout / setInterval / setImmediate – w skrypcie nie ma zegarów; skrypt ma tylko policzyć wynik.",
    eval: "eval / Function() – generowanie kodu w trakcie działania jest niedozwolone.",
    constructorChain: ".constructor.constructor – próba wyjścia poza piaskownicę jest niedozwolona.",
    exportOther: "eksport inny niż `export default` – moduł skryptu eksportuje tylko domyślną funkcję.",
    callApps: "wywoływanie akcji innych aplikacji ze skryptu nie jest dostępne – użyj zwykłego kroku reguły przed albo po skrypcie.",
  },
  log: {
    truncated: (n: number) => `… (pominięto ${n} wpisów dziennika – przekroczony limit)`,
  },
} as const;
