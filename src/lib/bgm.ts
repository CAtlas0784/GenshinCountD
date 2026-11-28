import { BGM, SKIP_BGM } from '../config';

const discoveredTracks = import.meta.glob<string>(
  '../audio/*.{wav,WAV,mp3,MP3,ogg,OGG,m4a,flac}',
  {
    eager: true,
    query: '?url',
    import: 'default',
  },
);

/**
 * Resolve the background music URL:
 * 1. Returns null when `?bgm=off` is set.
 * 2. Uses `BGM.customUrl` when explicitly set in `src/config.ts`.
 * 3. Otherwise auto-picks `bgm.*` or the first audio file dropped into `src/audio/`.
 */
export function resolveBgmUrl(): string | null {
  if (SKIP_BGM) return null;
  const custom = BGM.customUrl.trim();
  if (custom) return custom;

  const entries = Object.entries(discoveredTracks).sort(([a], [b]) => {
    const aIsBgm = /\/bgm\.[^/]+$/i.test(a) ? 0 : 1;
    const bIsBgm = /\/bgm\.[^/]+$/i.test(b) ? 0 : 1;
    return aIsBgm - bIsBgm || a.localeCompare(b);
  });
  return entries[0]?.[1] ?? null;
}
