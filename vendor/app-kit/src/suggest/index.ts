/**
 * "Did you mean": the closest valid names for a wrong one – for validation messages read by people and AI
 * assistants (`details[].allowed`). Pure, app-independent.
 */

/** Levenshtein distance (small strings only). */
export function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const up = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = up;
    }
  }
  return prev[b.length]!;
}

/**
 * Up to `max` distinct candidates, closest first (ties in name order). Case-insensitive distance (KanbanWorks):
 * `Status` finds `status` first.
 */
export function closest(wanted: string, candidates: Iterable<string>, max = 8): string[] {
  const w = wanted.toLowerCase();
  return [...new Set(candidates)]
    .map((c) => ({ c, d: editDistance(w, c.toLowerCase()) }))
    .sort((x, y) => x.d - y.d || x.c.localeCompare(y.c))
    .slice(0, max)
    .map((x) => x.c);
}

/**
 * For a dotted path (`object.customer.name`): valid paths under the deepest existing parent of `wanted`
 * (`object.customer.*`), closest first; climbs to shorter prefixes when nothing shares the parent.
 */
export function closestPaths(wanted: string, candidates: readonly string[], max = 8): string[] {
  const parts = wanted.split(".");
  for (let n = parts.length - 1; n >= 1; n--) {
    const prefix = `${parts.slice(0, n).join(".")}.`;
    const under = candidates.filter((c) => c.startsWith(prefix));
    if (under.length > 0) return closest(wanted, under, max);
  }
  return closest(wanted, candidates, max);
}
