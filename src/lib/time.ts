export interface TimerParts {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function splitDuration(ms: number): TimerParts {
  const total = Math.max(0, Math.floor(ms / 1000));
  return {
    days: Math.floor(total / 86_400),
    hours: Math.floor((total % 86_400) / 3_600),
    minutes: Math.floor((total % 3_600) / 60),
    seconds: total % 60,
  };
}

const pad = (n: number, size = 2) => String(Math.max(0, n)).padStart(size, '0');

export function formatParts(parts: TimerParts): string {
  return `${pad(parts.days)}:${pad(parts.hours)}:${pad(parts.minutes)}:${pad(parts.seconds)}`;
}

export function formatTimer(ms: number): string {
  return formatParts(splitDuration(ms));
}

/** Human readable, used for the screen-reader line. */
export function spoken(ms: number): string {
  const p = splitDuration(ms);
  const chunks: string[] = [];
  if (p.days) chunks.push(`${p.days} day${p.days === 1 ? '' : 's'}`);
  if (p.hours) chunks.push(`${p.hours} hour${p.hours === 1 ? '' : 's'}`);
  if (p.minutes) chunks.push(`${p.minutes} minute${p.minutes === 1 ? '' : 's'}`);
  if (p.seconds || chunks.length === 0) chunks.push(`${p.seconds} second${p.seconds === 1 ? '' : 's'}`);
  return chunks.join(', ');
}

const DAY = 86_400_000;
const HOUR = 3_600_000;
const MINUTE = 60_000;

/** Dissolve intensity anchors: [remaining ms, intensity]. Richly visible at 17-42d, intense near 0. */
const DISSOLVE_ANCHORS: [number, number][] = [
  [42 * DAY, 0.28],
  [30 * DAY, 0.34],
  [14 * DAY, 0.42],
  [7 * DAY, 0.5],
  [3 * DAY, 0.58],
  [1 * DAY, 0.68],
  [6 * HOUR, 0.76],
  [1 * HOUR, 0.83],
  [10 * MINUTE, 0.89],
  [1 * MINUTE, 0.94],
  [0, 0.98],
];

/**
 * How strongly the digits disintegrate upward. Kept subtle when weeks remain
 * and stays legible even in the final minute.
 */
export function dissolveLevel(ms: number): number {
  if (ms <= 0) return DISSOLVE_ANCHORS[DISSOLVE_ANCHORS.length - 1][1];
  if (ms >= DISSOLVE_ANCHORS[0][0]) return DISSOLVE_ANCHORS[0][1];
  for (let i = 0; i < DISSOLVE_ANCHORS.length - 1; i++) {
    const [hiMs, hiValue] = DISSOLVE_ANCHORS[i];
    const [loMs, loValue] = DISSOLVE_ANCHORS[i + 1];
    if (ms <= hiMs && ms >= loMs) {
      const t = loMs <= 0 ? ms / hiMs : Math.log(ms / loMs) / Math.log(hiMs / loMs);
      return loValue + (hiValue - loValue) * t;
    }
  }
  return DISSOLVE_ANCHORS[DISSOLVE_ANCHORS.length - 1][1];
}

/**
 * 0 near the start of the campaign, ~0.04 at 18 days, ramping steeply in the final days -> 1 at zero.
 */
export function tensionLevel(ms: number): number {
  if (ms <= 0) return 1;
  if (ms >= 30 * DAY) return 0;
  const t = 1 - ms / (30 * DAY);
  return Math.pow(t, 3.4);
}
