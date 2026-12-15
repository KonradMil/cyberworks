// Shared Noc building block – copied from the portal (microapps src/lib/app-accents.ts); change there first.
/**
 * Each app's signal colour in the shared mikroapps world (the `--mikroapps-accent` its own theme sets), keyed by the
 * app key (`apps.key` = OIDC client_id). The portal shows it only as a small fill under ink (the app mark on a tile,
 * in the app list on /firma and on app sign-in pages) – never as text or a large field.
 *
 * Kept in code next to the icon map rather than in the `apps` table: a column would need a migration, and the value
 * belongs to the app's design, not to its registration. Unknown keys (e.g. the dev example app) get no colour and
 * fall back to a white mark on ink.
 */
export const APP_ACCENTS: Readonly<Record<string, string>> = {
  kanbanworks: "#FFB000",
  bookworks: "#FF8466",
  signworks: "#5CCBFF",
  salesworks: "#4BE38A",
  formworks: "#FF8AD8",
  tableworks: "#B9A2FF",
  flowworks: "#2FE0C8",
  chatworks: "#7F9CFF",
  calendarworks: "#6EA8FF",
  ocrworks: "#FFE14D",
  smsworks: "#D98CFF",
  emailworks: "#FF7A9C",
  invoiceworks: "#FF9D5C",
  payworks: "#A4EB6C",
  offerworks: "#FFD36A",
  cyberworks: "#FF5C5C",
  serverworks: "#8E8BFF",
  importworks: "#E0B88F",
  imageworks: "#4FE0F0",
  linkedworks: "#4FC3C7",
};

/** Ink drawn on every app accent (all of them keep ≥ 4.5:1 under it). */
export const APP_ON_ACCENT = "#0F1115";

export function appAccent(key: string): string | null {
  return Object.hasOwn(APP_ACCENTS, key) ? APP_ACCENTS[key]! : null;
}

/** Accent pairs for the gradient discs of people and companies (Noc avatars), picked by a stable hash of the name. */
const GRADIENT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ["formworks", "kanbanworks"],
  ["signworks", "chatworks"],
  ["salesworks", "flowworks"],
  ["offerworks", "invoiceworks"],
  ["tableworks", "formworks"],
  ["calendarworks", "imageworks"],
  ["chatworks", "flowworks"],
];

/** `linear-gradient(135deg, a, b)` for a person or company, stable for the same seed (id or name). */
export function seedGradient(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const [a, b] = GRADIENT_PAIRS[h % GRADIENT_PAIRS.length]!;
  return `linear-gradient(135deg, ${APP_ACCENTS[a]}, ${APP_ACCENTS[b]})`;
}
