/**
 * Central configuration. Everything is overridable from the URL so the page can be
 * previewed at any point on the timeline:
 *
 *   ?at=2026-12-16T10:00:00%2B08:00   target date/time
 *   ?remaining=6h                     target = now + 6h (accepts 90s, 3d, 1h30m)
 *   ?demo=1                           compress the last 42 days into ~36s
 *   ?fx=0.8                           force the dissolve intensity (0..1)
 *   ?glitch=off|low|high              scale the random glitch frequency
 *   ?intro=off                        skip the opening sequence
 *   ?bgm=off                          disable background music
 */

import { getEffectiveTargetMs, syncedNowMs } from './lib/clockSync.js';

export const TARGET_ISO = '2026-12-16T10:00:00+08:00';
export const DEFAULT_TARGET_MS = Date.parse(TARGET_ISO);
const DEFAULT_TARGET = DEFAULT_TARGET_MS;

const params = new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search);
export const HAS_CUSTOM_TIME = Boolean(params.get('at') || params.get('remaining'));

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

/** Current time on the countdown's own clock (uses calibrated server time when live). */
export function nowVirtual(): number {
  if (TIME_SCALE === 1) return HAS_CUSTOM_TIME ? Date.now() : syncedNowMs();
  return startedAt + (Date.now() - startedAt) * TIME_SCALE;
}

export function remainingMs(): number {
  return getEffectiveTargetMs(TARGET_MS) - nowVirtual();
}

const fxParam = params.get('fx');
export const FORCED_DISSOLVE = fxParam === null ? null : Math.min(1, Math.max(0, Number(fxParam) || 0));

const glitchParam = params.get('glitch');
export const GLITCH_SCALE = glitchParam === 'off' ? 0 : glitchParam === 'low' ? 0.55 : glitchParam === 'high' ? 1.6 : 1;

export const SKIP_INTRO = params.get('intro') === 'off';
export const SKIP_BGM = params.get('bgm') === 'off';
const isDev = typeof import.meta !== 'undefined' && Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
export const SHOW_STUDIO = isDev && (params.get('studio') === '1' || params.get('studio') === 'true');
export const IS_DEMO = demoSeconds > 0;

/** Playlist playback mode when a folder contains 2+ songs (1 song always loops seamlessly). */
export type BgmPlayMode = 'sequence' | 'shuffle' | 'random-loop';

export type BgmStageId = '14d' | '7d' | '1d' | 'final' | 'zero';

/** Fine-grained DAW-style per-track playback, cut, A-B loop & DSP overrides. */
export interface BgmTrackSettings {
  /** Skip the beginning of the file (seconds, e.g. 12.5 skips quiet intro). */
  startSec?: number;
  /** End/cut point in seconds (0 or undefined = natural end of track). */
  endSec?: number;
  /** A-B loop start point in seconds (defaults to startSec when omitted). */
  loopStartSec?: number;
  /** A-B loop end point in seconds (defaults to endSec or track end). */
  loopEndSec?: number;
  /** Fade-in duration in seconds on entry. */
  fadeInSec?: number;
  /** Fade-out duration in seconds when leaving/ending (non-loop or endSec cut). */
  fadeOutSec?: number;
  /** Per-track gain trim multiplier (0.0 .. 2.0, default 1.0). */
  volume?: number;
  /** Speed & pitch multiplier (0.5 .. 1.5, default 1.0; e.g. 0.85 for slowed mood). */
  playbackRate?: number;
  /** Continuous lush reverb wet mix on this track (0.0 .. 1.0, default 0). */
  reverb?: number;
  /** High-pass EQ cutoff in Hz (20 .. 2000, default 20 = off). */
  highpassHz?: number;
  /** Low-pass EQ cutoff in Hz (300 .. 20000, default 20000 = open). */
  lowpassHz?: number;
}

export interface BgmStageRule {
  /** Matches folder `src/audio/stage-<id>/`. */
  id: BgmStageId;
  /** Active when `remainingMs > minHours * 3600_000` (use -1 for zero overdrive). */
  minHours: number;
  /** Loudness multiplier for this stage (e.g. 1.0 normal, 1.15 louder at 0). */
  volume: number;
  /** Playback behavior when 2+ songs exist in this stage folder. */
  mode: BgmPlayMode;
  /** Optional stage-wide default speed/pitch, reverb, or EQ applied unless overridden per track. */
  playbackRate?: number;
  reverb?: number;
  highpassHz?: number;
  lowpassHz?: number;
}

/**
 * Background Music (BGM) & master mix settings:
 * Drop `.wav` files into `src/audio/stage-14d/`, `stage-7d/`, `stage-1d/`, `stage-final/`,
 * `stage-zero/` (or `src/audio/` root as fallback).
 */
export const BGM = {
  /** Master music loudness (0.0 = silent, 1.0 = full, supports up to 2.0 for quiet WAV masters). */
  volume: 0.42,
  /** SFX loudness alongside music (0.0 .. 1.0) to balance clock ticks, glitches & bass drops. */
  sfxVolume: 0.66,
  /** Sync music position across all visitors using calibrated global clock (`true` = radio sync). */
  syncToClock: true,
  /** Loop single-track stages or wrap playlists seamlessly. */
  loop: true,
  /** On each countdown hour rollover, let single-track A-B loops exit past loopEnd through the outro (`endSec`) and restart from `startSec`. */
  hourlyLoopExit: true,
  /** Playback mode for fallback tracks placed directly in `src/audio/` root. */
  defaultMode: 'sequence' as BgmPlayMode,
  /** Loop start point in seconds inside single-track mode (0 = whole track). */
  loopStartSec: 0,
  /** Optional loop end point in seconds (0 = loop at end of track). */
  loopEndSec: 0,
  /** Smooth fade-in duration (seconds) when the first song starts. */
  fadeInSec: 1.4,
  /** Default equal-power crossfade overlap (seconds) between consecutive tracks & Studio switches when per-track fadeOutSec is 0. */
  trackFadeSec: 1.5,
  /** Seconds before a multi-track song ends to start preloading & decoding the next track in the stage playlist. */
  prewarmTrackLeadSec: 45,
  /** Seconds before a stage boundary to start preloading & decoding the next stage's entry track. */
  prewarmStageLeadSec: 90,
  /** Set `true` to wait until the loading intro finishes before starting BGM. */
  startAfterIntro: false,
  /** Optional explicit URL (e.g. '/audio/bgm.wav'). Leave '' to auto-load folders in `src/audio/`. */
  customUrl: '',
};

/** 5 timeline music stages (evaluated top to bottom). Adjust thresholds, volume & mode here! */
export const BGM_STAGES: BgmStageRule[] = [
  { id: '14d', minHours: 14 * 24, volume: 1.0, mode: 'sequence' },
  { id: '7d', minHours: 7 * 24, volume: 1.0, mode: 'sequence' },
  { id: '1d', minHours: 1 * 24, volume: 1.0, mode: 'sequence' },
  { id: 'final', minHours: 0, volume: 1.06, mode: 'sequence' },
  { id: 'zero', minHours: -1, volume: 1.15, mode: 'sequence' },
];

/**
 * Per-track precision studio overrides (key = filename like 'theme.wav' or 'stage-zero/boss.wav').
 * Tip: Open `?studio=1` (or press Shift+M) on the page to visually scrub, mark A-B loops,
 * preview EQ/Reverb/Speed, and click "Copy Config" to paste values right here!
 */
export const BGM_TRACKS: Record<string, BgmTrackSettings> = {
  "stage-1d/54. 她所眷爱的世界 The World She Loves.flac": { startSec: 3, endSec: 307, loopStartSec: 224.67, loopEndSec: 304.66, fadeInSec: 1.1, fadeOutSec: 1.3, reverb: 0.42, lowpassHz: 11000 },
  "stage-1d/Phase Shift.flac": { startSec: 1.11, endSec: 102.5, loopStartSec: 14.49, loopEndSec: 93, fadeInSec: 1, fadeOutSec: 1, reverb: 0.25, lowpassHz: 1500 },
  "stage-7d/Buffer Zone.flac": { startSec: 34.4, endSec: 82.85, loopStartSec: 34.4, fadeOutSec: 1.35, playbackRate: 0.86, reverb: 0.42, highpassHz: 40, lowpassHz: 11000 },
  "stage-7d/Passing the Torch.flac": { endSec: 121.95, fadeInSec: 1, fadeOutSec: 1, playbackRate: 0.8, reverb: 1, lowpassHz: 5000 },
  "stage-14d/1.Mythical Axiom.flac": { endSec: 187.09, reverb: 0.25, highpassHz: 60, lowpassHz: 1200 },
  "stage-14d/2.Buffer Zone.flac": { startSec: 28.1, endSec: 82.95, loopStartSec: 35.7, loopEndSec: 82.5, fadeInSec: 3.85, fadeOutSec: 1.65, playbackRate: 0.85, reverb: 0.3 },
  "stage-final/1.619632319.wav": { startSec: 2.5, endSec: 263.85, loopStartSec: 2.1, volume: 2, reverb: 1, lowpassHz: 5000 },
  "stage-final/1.903431135_2.wav": { startSec: 2, endSec: 261.55, loopStartSec: 2, volume: 2, reverb: 0.42, lowpassHz: 2000 },
  "stage-final/2.34803959_2.wav": { endSec: 232.08, reverb: 1, lowpassHz: 1500 },
  "stage-zero/1.Virus.flac": { startSec: 0.8, loopStartSec: 18.31, loopEndSec: 101.44, fadeInSec: 1, fadeOutSec: 1, playbackRate: 0.8, reverb: 1, highpassHz: 40, lowpassHz: 11000 },
};

/** Tape-Stop Slow+Reverb + Clock Echoes + Phase Bass seam settings when switching between BGM stages. */
export const BGM_TRANSITION = {
  enabled: true,
  /** Total choreographed bridge duration (Slow+Reverb -> Phase Bass Drop -> crisp seam entry) before next stage track starts. */
  durationSec: 2.2,
  /** Bridge duration when entering stage zero (starts right after 0.43s vacuum + 3.65s rainbow bass drop, without waiting for post-bass glitches). */
  zeroDurationSec: 4.08,
  /** Target tape-stop playback rate (0.22 = deep slow pitch drop). */
  minPlaybackRate: 0.22,
  /** Amount of lush dark reverb send during slowdown (0..1). */
  reverbSend: 0.95,
  /** Low-pass warmth cutoff at peak slowdown (Hz). */
  lowpassEndHz: 680,
  /** Number of echoing slowing-down clock hits before the Phase Bass drop lands. */
  clockHits: 3,
};

/**
 * Periodic expanding ring sweep settings (`0` disables periodic sweeps).
 */
export const SWEEP = {
  /** Seconds between periodic ring sweeps during normal countdown (`0` disables periodic sweeps). */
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
export const RELEASE_LABEL = 'DEC 16 2026 · 10:00 (UTC+8)';
export const TARGET_LABEL = 'DEC 16, 2026';

/** Deployment URLs used for Open Graph social banner tags (`og:image` / `og:url`). */
export const DEPLOY = {
  /**
   * Live Vercel origin so GitHub Pages link previews & clock sync also fetch `/api/og` and `/api/time`.
   */
  vercelOrigin: 'https://genshincountday.vercel.app',
  /** Public GitHub Pages origin used for static fallback banner tags. */
  githubPagesOrigin: 'https://catlas0784.github.io/GenshinCountD',
};
