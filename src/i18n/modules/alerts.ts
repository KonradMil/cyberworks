/**
 * Alerts (`t.alerts.…`): texts the alerts service and the rules job write themselves (not tied to one rule def).
 * Counts are written as „label: N” so Polish plural forms never go wrong.
 */
export const alerts = {
  engineTruncated: {
    name: "Za dużo zdarzeń do pełnej analizy",
    title: (v: { kind: string }) => `Za dużo zdarzeń do pełnej analizy: ${v.kind}`,
    reason: (v: { kind: string; limit: number }) =>
      `Liczba zdarzeń rodzaju ${v.kind} w oknie reguł przekroczyła limit wczytywania (limit: ${v.limit}), ` +
      `więc reguły widzą tylko najnowsze z nich – to zwykle oznacza zalew zdarzeń z jednego źródła.`,
  },
} as const;
