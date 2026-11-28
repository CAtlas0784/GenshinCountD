let offsetMs = 0;
let calibrated = false;
let initPromise: Promise<number> | null = null;
let devTargetOverrideMs: number | null = null;
const listeners = new Set<() => void>();

function notifyClockListeners() {
  for (const fn of listeners) fn();
}

const isDevMode = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);

export function getEffectiveTargetMs(defaultTargetMs: number): number {
  return isDevMode && devTargetOverrideMs !== null ? devTargetOverrideMs : defaultTargetMs;
}

export function getDevTargetOverrideMs(): number | null {
  return isDevMode ? devTargetOverrideMs : null;
}

export function setDevTargetOverrideMs(nextTargetMs: number | null) {
  if (!isDevMode) return;
  devTargetOverrideMs = nextTargetMs;
  notifyClockListeners();
}

export type ParsedCustomTime =
  | { kind: 'real' }
  | { kind: 'target'; targetMs: number; label: string };

/**
 * Parse flexible dev time-travel inputs:
 * - 'real' / 'reset' / 'live'
 * - Clock format: 'MM:SS', 'HH:MM:SS', 'DD:HH:MM:SS' (e.g. '14:00:00:10')
 * - Duration: '45', '15s', '2m30s', '1h30m', '7d', '14d10s'
 * - Date string: '2026-12-02 10:59:50'
 */
export function parseCustomSyncTimeInput(raw: string, nowMs: number): ParsedCustomTime | null {
  if (!isDevMode) return null;
  const s = raw.trim();
  if (!s) return null;
  const lower = s.toLowerCase();
  if (lower === 'real' || lower === 'reset' || lower === 'live') {
    return { kind: 'real' };
  }

  if (/^\d+(?::\d{1,2}){1,3}$/.test(s)) {
    const parts = s.split(':').map(Number);
    const multipliers = [1, 60, 3_600, 86_400];
    let totalSec = 0;
    for (let i = 0; i < parts.length; i++) {
      const val = parts[parts.length - 1 - i];
      if (!Number.isFinite(val)) return null;
      totalSec += val * multipliers[i];
    }
    return { kind: 'target', targetMs: nowMs + totalSec * 1_000, label: s };
  }

  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const sec = Number(s);
    if (!Number.isFinite(sec)) return null;
    return { kind: 'target', targetMs: nowMs + sec * 1_000, label: `${s}s` };
  }

  const compact = lower.replace(/\s+/g, '');
  const durMatch = compact.match(
    /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/,
  );
  if (durMatch && (durMatch[1] || durMatch[2] || durMatch[3] || durMatch[4])) {
    const ms =
      (Number(durMatch[1] ?? 0) * 86_400 +
        Number(durMatch[2] ?? 0) * 3_600 +
        Number(durMatch[3] ?? 0) * 60 +
        Number(durMatch[4] ?? 0)) *
      1_000;
    if (Number.isFinite(ms)) {
      return { kind: 'target', targetMs: nowMs + ms, label: compact };
    }
  }

  if (/[-/T]/.test(s) || /[a-z]{3}/i.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      return { kind: 'target', targetMs: parsed, label: s };
    }
  }

  return null;
}

export function subscribeClockSync(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function syncedNowMs(): number {
  return Date.now() + offsetMs;
}

export function getClockOffsetMs(): number {
  return offsetMs;
}

export function isClockCalibrated(): boolean {
  return calibrated;
}

function buildTimeEndpoints(remoteVercelOrigin?: string): string[] {
  if (typeof window === 'undefined') return [];
  const host = window.location.hostname.toLowerCase();
  const cleanRemote = (remoteVercelOrigin ?? '').trim().replace(/\/+$/, '');
  const urls: string[] = [];

  if (!host.endsWith('.github.io')) {
    urls.push('/api/time');
  }
  if (cleanRemote && !cleanRemote.includes(host)) {
    urls.push(`${cleanRemote}/api/time`);
  }
  return urls;
}

async function sampleEndpointOffset(url: string): Promise<{ offset: number; rtt: number } | null> {
  try {
    const t0 = performance.now();
    const res = await fetch(url, { cache: 'no-store' });
    const t1 = performance.now();
    const localAfterMs = Date.now();
    if (!res.ok) return null;
    const data = (await res.json()) as { nowMs?: unknown };
    if (typeof data?.nowMs !== 'number' || !Number.isFinite(data.nowMs)) return null;
    const rtt = Math.max(0, t1 - t0);
    if (rtt > 2500) return null;
    return {
      offset: Math.round(data.nowMs + rtt / 2 - localAfterMs),
      rtt,
    };
  } catch {
    return null;
  }
}

/**
 * Calibrate client wall-clock offset against `/api/time` with RTT/2 compensation.
 * Safe and silent fallback to local UTC clock (`offsetMs = 0`) when offline or static-only.
 */
export function initClockSync(remoteVercelOrigin?: string): Promise<number> {
  if (initPromise || typeof window === 'undefined') {
    return initPromise ?? Promise.resolve(0);
  }

  initPromise = (async () => {
    const endpoints = buildTimeEndpoints(remoteVercelOrigin);
    let best: { offset: number; rtt: number } | null = null;

    for (const ep of endpoints) {
      for (let i = 0; i < 2; i++) {
        const sample = await sampleEndpointOffset(ep);
        if (sample && (!best || sample.rtt < best.rtt)) {
          best = sample;
        }
      }
      if (best) break;
    }

    if (best) {
      offsetMs = best.offset;
      calibrated = true;
      notifyClockListeners();
    }
    return offsetMs;
  })();

  return initPromise;
}
