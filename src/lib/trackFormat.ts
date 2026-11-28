import type { BgmTrackSettings } from '../config';

export interface EffectiveTrackSettingsShape {
  startSec: number;
  endSec: number;
  loopStartSec: number;
  loopEndSec: number;
  fadeInSec: number;
  fadeOutSec: number;
  volume: number;
  playbackRate: number;
  reverb: number;
  highpassHz: number;
  lowpassHz: number;
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
const round2 = (v: number) => Number(v.toFixed(2));

/** Validate and clamp an untrusted per-track settings object (used by Studio and dev save endpoint). */
export function sanitizeTrackPatch(raw: unknown): BgmTrackSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const out: BgmTrackSettings = {};

  if (typeof r.startSec === 'number' && Number.isFinite(r.startSec) && r.startSec > 0.01) {
    out.startSec = round2(Math.max(0, r.startSec));
  }
  if (typeof r.endSec === 'number' && Number.isFinite(r.endSec) && r.endSec > 0.01) {
    out.endSec = round2(Math.max(0, r.endSec));
  }
  if (typeof r.loopStartSec === 'number' && Number.isFinite(r.loopStartSec) && r.loopStartSec > 0.01) {
    out.loopStartSec = round2(Math.max(0, r.loopStartSec));
  }
  if (typeof r.loopEndSec === 'number' && Number.isFinite(r.loopEndSec) && r.loopEndSec > 0.01) {
    out.loopEndSec = round2(Math.max(0, r.loopEndSec));
  }
  if (typeof r.fadeInSec === 'number' && Number.isFinite(r.fadeInSec)) {
    out.fadeInSec = round2(clamp(r.fadeInSec, 0, 12));
  }
  if (typeof r.fadeOutSec === 'number' && Number.isFinite(r.fadeOutSec) && r.fadeOutSec > 0.01) {
    out.fadeOutSec = round2(clamp(r.fadeOutSec, 0, 12));
  }
  if (typeof r.volume === 'number' && Number.isFinite(r.volume) && Math.abs(r.volume - 1) > 0.01) {
    out.volume = round2(clamp(r.volume, 0, 2));
  }
  if (
    typeof r.playbackRate === 'number' &&
    Number.isFinite(r.playbackRate) &&
    Math.abs(r.playbackRate - 1) > 0.005
  ) {
    out.playbackRate = round2(clamp(r.playbackRate, 0.5, 1.5));
  }
  if (typeof r.reverb === 'number' && Number.isFinite(r.reverb) && r.reverb > 0.005) {
    out.reverb = round2(clamp(r.reverb, 0, 1));
  }
  if (typeof r.highpassHz === 'number' && Number.isFinite(r.highpassHz) && r.highpassHz > 25) {
    out.highpassHz = Math.round(clamp(r.highpassHz, 20, 2000));
  }
  if (typeof r.lowpassHz === 'number' && Number.isFinite(r.lowpassHz) && r.lowpassHz < 19800) {
    out.lowpassHz = Math.round(clamp(r.lowpassHz, 300, 20000));
  }
  return out;
}

/** Extract minimal non-default `BgmTrackSettings` fields from resolved track settings. */
export function serializeEffectiveTrackSettings(
  s: EffectiveTrackSettingsShape,
  defaultFadeInSec: number,
  includeExplicitDefault = false,
): BgmTrackSettings {
  const out: BgmTrackSettings = {};
  if (s.startSec > 0.01) out.startSec = round2(s.startSec);
  if (s.endSec > 0.01) out.endSec = round2(s.endSec);
  if (Math.abs(s.loopStartSec - s.startSec) > 0.05 || s.loopStartSec > 0.01) {
    out.loopStartSec = round2(s.loopStartSec);
  }
  if (s.loopEndSec > 0.01) out.loopEndSec = round2(s.loopEndSec);
  if (Math.abs(s.fadeInSec - defaultFadeInSec) > 0.05 || (includeExplicitDefault && s.fadeInSec <= 0.01)) {
    out.fadeInSec = round2(s.fadeInSec);
  }
  if (s.fadeOutSec > 0.01) out.fadeOutSec = round2(s.fadeOutSec);
  if (Math.abs(s.volume - 1) > 0.01) out.volume = round2(s.volume);
  if (Math.abs(s.playbackRate - 1) > 0.005) out.playbackRate = round2(s.playbackRate);
  if (s.reverb > 0.005) out.reverb = round2(s.reverb);
  if (s.highpassHz > 25) out.highpassHz = Math.round(s.highpassHz);
  if (s.lowpassHz < 19800) out.lowpassHz = Math.round(s.lowpassHz);
  return out;
}

const ORDERED_FIELDS: Array<keyof BgmTrackSettings> = [
  'startSec',
  'endSec',
  'loopStartSec',
  'loopEndSec',
  'fadeInSec',
  'fadeOutSec',
  'volume',
  'playbackRate',
  'reverb',
  'highpassHz',
  'lowpassHz',
];

function formatTrackEntryLine(id: string, cfg: BgmTrackSettings): string {
  const fields: string[] = [];
  for (const key of ORDERED_FIELDS) {
    const val = cfg[key];
    if (typeof val === 'number' && Number.isFinite(val)) {
      fields.push(`${key}: ${val}`);
    }
  }
  return `  ${JSON.stringify(id)}: { ${fields.join(', ')} },`;
}

/** Format a complete valid TypeScript `export const BGM_TRACKS = { ... };` block. */
export function formatBgmTracksTsBlock(tracks: Record<string, BgmTrackSettings>): string {
  const keys = Object.keys(tracks).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }),
  );
  if (keys.length === 0) {
    return `export const BGM_TRACKS: Record<string, BgmTrackSettings> = {};`;
  }
  const lines = keys.map((k) => formatTrackEntryLine(k, tracks[k]));
  return `export const BGM_TRACKS: Record<string, BgmTrackSettings> = {\n${lines.join('\n')}\n};`;
}
