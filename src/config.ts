/**
 * Central configuration. Everything is overridable from the URL so the page can be
 * previewed at any point on the timeline:
 *
 *   ?at=2026-12-16T11:00:00%2B08:00   target date/time
 *   ?remaining=6h                     target = now + 6h (accepts 90s, 3d, 1h30m)
 *   ?demo=1                           compress the last 42 days into ~36s
 *   ?fx=0.8                           force the dissolve intensity (0..1)
 *   ?glitch=off|low|high              scale the random glitch frequency
 *   ?intro=off                        skip the opening sequence
 *   ?bgm=off                          disable background music
 */

const DEFAULT_TARGET = Date.parse('2026-12-16T11:00:00+08:00');

const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);

export function parseDuration(input: string): number | null {
  const value = input.trim().toLowerCase();
  if (!value) return null;
  if (/^\d+$/.test(value)) return Number(value);
  const match = value.match(
    /^(?:(\d+(?:\.\d+)?)d)?(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/,
  );
  if (!match) return null;
  const [, d, h, m, s] = match;
  if (!d && !h && !m && !s) return null;
  return (
    (Number(d ?? 0) * 86_400 +
      Number(h ?? 0) * 3_600 +
      Number(m ?? 0) * 60 +
      Number(s ?? 0)) *
    1_000
  );
}

const startedAt = Date.now();

const demoParam = params.get('demo');
const demoSeconds = demoParam ? Math.max(5, Number(demoParam) || 36) : 0;
/** Virtual-time multiplier: only used by demo mode. */
export const TIME_SCALE = demoSeconds > 0 ? (42 * 86_400_000) / (demoSeconds * 1_000) : 1;

function resolveTarget(): number {
  const at = params.get('at');
  if (at) {
    const parsed = Date.parse(at);
    if (Number.isFinite(parsed)) return parsed;
  }
  const remaining = params.get('remaining');
  if (remaining) {
    const ms = parseDuration(remaining);
    if (ms !== null) return startedAt + ms;
  }
  if (demoSeconds > 0) return startedAt + 42 * 86_400_000;
  return DEFAULT_TARGET;
}

export const TARGET_MS = resolveTarget();

/** Current time on the countdown's own clock (accelerated in demo mode). */
export function nowVirtual(): number {
  if (TIME_SCALE === 1) return Date.now();
  return startedAt + (Date.now() - startedAt) * TIME_SCALE;
}

export function remainingMs(): number {
  return TARGET_MS - nowVirtual();
}

const fxParam = params.get('fx');
export const FORCED_DISSOLVE = fxParam === null ? null : Math.min(1, Math.max(0, Number(fxParam) || 0));

const glitchParam = params.get('glitch');
export const GLITCH_SCALE = glitchParam === 'off' ? 0 : glitchParam === 'low' ? 0.55 : glitchParam === 'high' ? 1.6 : 1;

export const SKIP_INTRO = params.get('intro') === 'off';
export const SKIP_BGM = params.get('bgm') === 'off';
export const IS_DEMO = demoSeconds > 0;

/**
 * Background Music (BGM) & master mix settings — adjust levels right here:
 * Drop your `.wav` file into `src/audio/` (e.g. `src/audio/bgm.wav`) to play & loop automatically.
 */
export const BGM = {
  /** Music loudness (0.0 = silent, 1.0 = full, supports up to 2.0 for quiet WAV masters). */
  volume: 0.42,
  /** SFX loudness alongside music (0.0 .. 1.0) to balance clock ticks, glitches & bass drops. */
  sfxVolume: 0.66,
  /** Loop seamlessly from end back to `loopStartSec`. */
  loop: true,
  /** Loop start point in seconds inside the WAV file (0 = from beginning). */
  loopStartSec: 0,
  /** Optional loop end point in seconds (0 = loop at end of track). */
  loopEndSec: 0,
  /** Smooth fade-in duration (seconds) when music begins. */
  fadeInSec: 1.6,
  /** Set `true` to wait until the loading intro finishes before starting BGM. */
  startAfterIntro: false,
  /** Optional explicit URL (e.g. '/audio/bgm.wav'). Leave '' to auto-load any file in `src/audio/`. */
  customUrl: '',
};

/**
 * Periodic expanding ring sweep settings (`0` disables periodic sweeps).
 */
export const SWEEP = {
  /** Seconds between periodic ring sweeps during normal countdown. */
  intervalSec: 10,
  /** Faster interval (seconds) as countdown nears 0 or during Crimson Overdrive. */
  zeroIntervalSec: 4.8,
  /** Duration of each sweep animation (seconds). */
  durationSec: 1.15,
  /** Visual strength of periodic sweeps (0.0 .. 1.0). */
  intensity: 0.72,
};

export const VERSION = '7.3';
export const VERSION_LABEL = 'VERSION 7.3';
export const RELEASE_LABEL = 'DEC 16 2026 · 11:00 (UTC+8)';
export const TARGET_LABEL = 'DEC 16, 2026';
