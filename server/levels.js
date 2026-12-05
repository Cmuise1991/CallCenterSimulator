// Anger levels and the verdict rule. The level names mirror prompts/customer.md.

export const LEVELS = [
  { level: 1, name: 'Calm' },
  { level: 2, name: 'Irritated' },
  { level: 3, name: 'Frustrated' },
  { level: 4, name: 'Angry' },
  { level: 5, name: 'Hostile' },
  { level: 6, name: 'Abusive' },
];

export const MIN_LEVEL = 1;
export const MAX_LEVEL = 6;

export function clampLevel(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return null;
  return Math.min(MAX_LEVEL, Math.max(MIN_LEVEL, v));
}

export function levelName(n) {
  return LEVELS.find((l) => l.level === n)?.name ?? 'Unknown';
}

// The headline is computed here, never chosen by a model.
export function computeVerdict(startLevel, finalLevel) {
  const start = clampLevel(startLevel);
  const final = clampLevel(finalLevel);
  if (start === null || final === null) return { verdict: 'unknown', change: 0 };
  const change = final - start;
  if (change < 0) return { verdict: 'calmed', change };
  if (change > 0) return { verdict: 'escalated', change };
  return { verdict: 'held', change: 0 };
}
