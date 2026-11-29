import { BGM_FILE_DURATIONS } from 'virtual:bgm-durations';
import {
  BGM,
  BGM_STAGES,
  BGM_TRACKS,
  SKIP_BGM,
  type BgmPlayMode,
  type BgmStageId,
  type BgmStageRule,
  type BgmTrackSettings,
} from '../config';
import {
  serializeEffectiveTrackSettings,
  type EffectiveTrackSettingsShape,
} from './trackFormat';

export type PoolKey = BgmStageId | 'default';

export interface BgmTrackInfo {
  /** Relative track identifier under `src/audio/`, e.g. `stage-14d/theme.wav` or `bgm.wav`. */
  id: string;
  /** Base filename, e.g. `theme.wav`. */
  name: string;
  poolKey: PoolKey;
  url: string;
}

const discoveredTracks = import.meta.glob<string>(
  '../audio/**/*.{wav,WAV,mp3,MP3,ogg,OGG,m4a,flac}',
  {
    eager: true,
    query: '?url',
    import: 'default',
  },
);

function normalizeTrackId(relPath: string): string {
  const norm = relPath.replace(/\\/g, '/');
  const idx = norm.toLowerCase().indexOf('/audio/');
  if (idx >= 0) return norm.slice(idx + '/audio/'.length);
  return norm.replace(/^\.\.\/audio\//i, '');
}

function classifyPool(trackId: string): PoolKey {
  const norm = `/${trackId.toLowerCase()}`;
  if (norm.startsWith('/stage-14d/') || norm.startsWith('/14d/')) return '14d';
  if (norm.startsWith('/stage-7d/') || norm.startsWith('/7d/')) return '7d';
  if (norm.startsWith('/stage-1d/') || norm.startsWith('/1d/')) return '1d';
  if (norm.startsWith('/stage-final/') || norm.startsWith('/final/')) return 'final';
  if (norm.startsWith('/stage-zero/') || norm.startsWith('/zero/')) return 'zero';
  return 'default';
}

function buildPools(): { pools: Record<PoolKey, BgmTrackInfo[]>; all: BgmTrackInfo[] } {
  const buckets: Record<PoolKey, BgmTrackInfo[]> = {
    '14d': [],
    '7d': [],
    '1d': [],
    final: [],
    zero: [],
    default: [],
  };

  for (const [path, url] of Object.entries(discoveredTracks)) {
    const id = normalizeTrackId(path);
    const name = id.split('/').pop() ?? id;
    const poolKey = classifyPool(id);
    buckets[poolKey].push({ id, name, poolKey, url });
  }

  const sortBucket = (arr: BgmTrackInfo[]) =>
    arr.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' }));

  const pools: Record<PoolKey, BgmTrackInfo[]> = {
    '14d': sortBucket(buckets['14d']),
    '7d': sortBucket(buckets['7d']),
    '1d': sortBucket(buckets['1d']),
    final: sortBucket(buckets.final),
    zero: sortBucket(buckets.zero),
    default: sortBucket(buckets.default),
  };

  const all = [
    ...pools['14d'],
    ...pools['7d'],
    ...pools['1d'],
    ...pools.final,
    ...pools.zero,
    ...pools.default,
  ];

  return { pools, all };
}

const { pools: STAGE_POOLS, all: ALL_TRACKS } = buildPools();

/** Determine active BGM stage from remaining milliseconds and zero flag. */
export function resolveBgmStageId(remainingMs: number, zero: boolean): BgmStageId {
  if (zero || remainingMs <= 0) return 'zero';
  const hours = remainingMs / 3_600_000;
  for (const rule of BGM_STAGES) {
    if (rule.id === 'zero') continue;
    if (hours > rule.minHours) return rule.id;
  }
  return 'final';
}

export interface ResolvedPlaylist {
  stageId: BgmStageId;
  poolKey: PoolKey;
  tracks: BgmTrackInfo[];
  stageRule: BgmStageRule;
  volume: number;
  mode: BgmPlayMode;
}

const FALLBACK_ORDER: Record<BgmStageId, PoolKey[]> = {
  '14d': ['14d', 'default', '7d', '1d', 'final', 'zero'],
  '7d': ['7d', 'default', '14d', '1d', 'final', 'zero'],
  '1d': ['1d', 'default', '7d', '14d', 'final', 'zero'],
  final: ['final', 'default', '1d', '7d', '14d', 'zero'],
  zero: ['zero', 'default', 'final', '1d', '7d', '14d'],
};

/**
 * Resolve playlist tracks, volume multiplier, and play mode for a given stage.
 */
export function resolveStagePlaylist(stageId: BgmStageId): ResolvedPlaylist | null {
  if (SKIP_BGM) return null;

  const stageRule = BGM_STAGES.find((r) => r.id === stageId) ?? BGM_STAGES[BGM_STAGES.length - 1];
  const custom = BGM.customUrl.trim();
  if (custom) {
    const name = custom.split('/').pop() ?? 'custom.wav';
    return {
      stageId,
      poolKey: stageId,
      tracks: [{ id: custom, name, poolKey: stageId, url: custom }],
      stageRule,
      volume: stageRule.volume,
      mode: stageRule.mode,
    };
  }

  for (const key of FALLBACK_ORDER[stageId]) {
    const tracks = STAGE_POOLS[key];
    if (tracks.length > 0) {
      const rule = key === 'default' ? null : BGM_STAGES.find((r) => r.id === key);
      return {
        stageId,
        poolKey: key,
        tracks,
        stageRule,
        volume: stageRule.volume,
        mode: rule ? rule.mode : BGM.defaultMode,
      };
    }
  }

  return null;
}

export function listAllBgmTracks(): BgmTrackInfo[] {
  const custom = BGM.customUrl.trim();
  if (custom) {
    const name = custom.split('/').pop() ?? 'custom.wav';
    return [{ id: custom, name, poolKey: 'default', url: custom }];
  }
  return ALL_TRACKS;
}

export function hasAnyBgmTrack(): boolean {
  if (SKIP_BGM) return false;
  if (BGM.customUrl.trim()) return true;
  return ALL_TRACKS.length > 0;
}

export type EffectiveTrackSettings = EffectiveTrackSettingsShape;

export function getTrackKnownDuration(
  trackId: string,
  runtimeDurations?: ReadonlyMap<string, number>,
): number | undefined {
  const fromRuntime = runtimeDurations?.get(trackId);
  if (typeof fromRuntime === 'number' && Number.isFinite(fromRuntime) && fromRuntime > 0.1) {
    return fromRuntime;
  }
  const fromManifest = BGM_FILE_DURATIONS[trackId];
  return typeof fromManifest === 'number' && Number.isFinite(fromManifest) && fromManifest > 0.1
    ? fromManifest
    : undefined;
}

export function resolveTrackBounds(
  duration: number,
  settings: EffectiveTrackSettings,
): { startSec: number; endSec: number; loopStart: number; loopEnd: number } {
  const safeDur = Math.max(0.05, duration);
  const startSec = Math.min(settings.startSec, Math.max(0, safeDur - 0.1));
  const endSec =
    settings.endSec > startSec + 0.05 && settings.endSec <= safeDur ? settings.endSec : safeDur;
  const loopStart = Math.max(0, Math.min(settings.loopStartSec, Math.max(0, endSec - 0.05)));
  const loopEnd =
    settings.loopEndSec > loopStart + 0.05 && settings.loopEndSec <= endSec
      ? settings.loopEndSec
      : endSec;
  return { startSec, endSec, loopStart, loopEnd };
}

/**
 * Resolve true equal-power crossfade overlap duration in real playback seconds.
 * Single-track loops with fadeOutSec <= 0.05 use gapless native looping (0 overlap).
 */
export function resolveCrossfadeDurationSec(
  outFadeOutSec: number,
  singleLoop: boolean,
  maxAvailableRealSec: number,
  fallbackTrackFadeSec = BGM.trackFadeSec,
): number {
  if (singleLoop && outFadeOutSec <= 0.05) return 0;
  const requested = outFadeOutSec > 0.05 ? outFadeOutSec : fallbackTrackFadeSec;
  if (requested <= 0.05) return 0;
  return Math.max(0, Math.min(requested, Math.max(0, maxAvailableRealSec * 0.45)));
}

/**
 * Merge Global BGM -> Stage Rule -> `BGM_TRACKS[id | name]` -> live Studio override.
 */
export function mergeTrackSettings(
  track: BgmTrackInfo,
  stageRule?: BgmStageRule | null,
  studioOverride?: BgmTrackSettings,
): EffectiveTrackSettings {
  const cfg = BGM_TRACKS[track.id] ?? BGM_TRACKS[track.name] ?? {};
  const merged = { ...cfg, ...studioOverride };

  const startSec = Math.max(0, merged.startSec ?? 0);
  const endSec = Math.max(0, merged.endSec ?? 0);
  const loopStartSec = Math.max(
    0,
    merged.loopStartSec ?? (BGM.loopStartSec > 0 ? BGM.loopStartSec : startSec),
  );
  const loopEndSec = Math.max(0, merged.loopEndSec ?? BGM.loopEndSec ?? 0);

  return {
    startSec,
    endSec,
    loopStartSec,
    loopEndSec,
    fadeInSec: Math.max(0, merged.fadeInSec ?? BGM.fadeInSec),
    fadeOutSec: Math.max(0, merged.fadeOutSec ?? 0),
    volume: Math.max(0, Math.min(2, merged.volume ?? 1)),
    playbackRate: Math.max(0.5, Math.min(1.5, merged.playbackRate ?? stageRule?.playbackRate ?? 1)),
    reverb: Math.max(0, Math.min(1, merged.reverb ?? stageRule?.reverb ?? 0)),
    highpassHz: Math.max(20, Math.min(2000, merged.highpassHz ?? stageRule?.highpassHz ?? 20)),
    lowpassHz: Math.max(300, Math.min(20000, merged.lowpassHz ?? stageRule?.lowpassHz ?? 20000)),
  };
}

/** Collect every configured/edited track across all folders + `BGM_TRACKS` + Studio overrides. */
export function collectExportableBgmTracks(
  studioOverrides: ReadonlyMap<string, BgmTrackSettings>,
): Record<string, BgmTrackSettings> {
  const out: Record<string, BgmTrackSettings> = {};
  const consumedKeys = new Set<string>();

  for (const track of ALL_TRACKS) {
    const hasOverride = studioOverrides.has(track.id) || studioOverrides.has(track.name);
    const hasConfig = Boolean(BGM_TRACKS[track.id] ?? BGM_TRACKS[track.name]);
    if (!hasOverride && !hasConfig) continue;

    consumedKeys.add(track.id);
    if (BGM_TRACKS[track.name] || studioOverrides.has(track.name)) {
      consumedKeys.add(track.name);
    }

    const stageRule =
      track.poolKey === 'default'
        ? null
        : BGM_STAGES.find((r) => r.id === track.poolKey) ?? null;
    const override = studioOverrides.get(track.id) ?? studioOverrides.get(track.name);
    const eff = mergeTrackSettings(track, stageRule, override);
    const serialized = serializeEffectiveTrackSettings(
      eff,
      BGM.fadeInSec,
      override?.fadeInSec !== undefined,
    );
    if (Object.keys(serialized).length > 0 || hasOverride) {
      out[track.id] = serialized;
    }
  }

  // Also preserve any custom/off-disk keys already in BGM_TRACKS or studioOverrides
  const extraKeys = new Set<string>([...Object.keys(BGM_TRACKS), ...studioOverrides.keys()]);
  for (const key of extraKeys) {
    if (consumedKeys.has(key)) continue;
    const fakeTrack: BgmTrackInfo = {
      id: key,
      name: key.split('/').pop() ?? key,
      poolKey: classifyPool(key),
      url: '',
    };
    const stageRule =
      fakeTrack.poolKey === 'default'
        ? null
        : BGM_STAGES.find((r) => r.id === fakeTrack.poolKey) ?? null;
    const override = studioOverrides.get(key);
    const eff = mergeTrackSettings(fakeTrack, stageRule, override);
    const serialized = serializeEffectiveTrackSettings(
      eff,
      BGM.fadeInSec,
      override?.fadeInSec !== undefined,
    );
    if (Object.keys(serialized).length > 0 || studioOverrides.has(key)) {
      out[key] = serialized;
    }
  }

  return out;
}
