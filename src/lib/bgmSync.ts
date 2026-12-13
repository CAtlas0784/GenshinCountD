import { BGM, BGM_STAGES, BGM_TRANSITION, type BgmStageId } from '../config';
import {
  getTrackKnownDuration,
  mergeTrackSettings,
  resolveCrossfadeDurationSec,
  resolveTrackBounds,
  type BgmTrackInfo,
  type ResolvedPlaylist,
} from './bgm';

export const COUNTDOWN_HOUR_MS = 3_600_000;

/**
 * Monotonically increasing countdown-aligned hour bucket index.
 * Increments by +1 at every exact hour rollover (`DD:HH:00:00 -> DD:(HH-1):59:59`,
 * and every elapsed hour after zero).
 */
export function getCountdownHourIndex(nowMs: number, targetMs: number): number {
  return -Math.floor((targetMs - nowMs) / COUNTDOWN_HOUR_MS) || 0;
}

/** True when a single-loop track has an inner A-B loop distinct from `[startSec, endSec]`. */
export function hasInnerLoopBounds(bounds: {
  startSec: number;
  endSec: number;
  loopStart: number;
  loopEnd: number;
}): boolean {
  return bounds.loopStart > bounds.startSec + 0.05 || bounds.loopEnd < bounds.endSec - 0.05;
}

export interface SyncedBgmTarget {
  inBridgeDelayMs: number;
  track: BgmTrackInfo;
  trackIndex: number;
  trackOrder: BgmTrackInfo[];
  offsetSec: number;
  isPass1: boolean;
  cycleHourIndex: number;
  exitingLoop: boolean;
}

function hashSeed(input: string, extra = 0): number {
  let h = 2166136261 ^ extra;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967296;
}

function seededShuffle(tracks: BgmTrackInfo[], cycleIdx: number, stageId: string): BgmTrackInfo[] {
  const arr = [...tracks];
  for (let i = arr.length - 1; i > 0; i--) {
    const r = hashSeed(`${stageId}:${cycleIdx}:${i}`, i * 97);
    const j = Math.floor(r * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Resolve exact wall-clock UTC entry timestamp for each timeline stage,
 * accounting for Slow+Reverb stage transition bridges.
 */
export function getStageAnchorMs(stageId: BgmStageId, targetMs: number): number {
  if (stageId === 'zero') {
    const zeroBridgeMs = BGM_TRANSITION.enabled
      ? Math.round(BGM_TRANSITION.zeroDurationSec * 1000)
      : 0;
    return targetMs + zeroBridgeMs;
  }
  const idx = BGM_STAGES.findIndex((r) => r.id === stageId);
  if (idx <= 0) {
    // First stage ('14d') covers >14 days: anchor deterministically 42 days prior to target.
    return targetMs - 42 * 86_400_000;
  }
  const prevRule = BGM_STAGES[idx - 1];
  const boundaryMs = targetMs - prevRule.minHours * 3_600_000;
  const bridgeMs = BGM_TRANSITION.enabled ? Math.round(BGM_TRANSITION.durationSec * 1000) : 0;
  return boundaryMs + bridgeMs;
}

/**
 * Pure deterministic solver mapping global synced wall-clock time -> exact active track & playhead offset.
 * Returns `null` if any required track duration is unknown (caller falls back until decoded).
 */
export function resolveSyncedBgmTarget(
  playlist: ResolvedPlaylist,
  nowMs: number,
  targetMs: number,
  runtimeDurations?: ReadonlyMap<string, number>,
): SyncedBgmTarget | null {
  const { tracks, stageRule, mode, stageId } = playlist;
  if (tracks.length === 0) return null;

  const anchorMs = getStageAnchorMs(stageId, targetMs);
  const elapsedSec = (nowMs - anchorMs) / 1000;
  const singleLoop = tracks.length <= 1 || mode === 'random-loop';

  if (singleLoop) {
    const pickIdx =
      tracks.length <= 1 ? 0 : Math.floor(hashSeed(`single:${stageId}`) * tracks.length);
    const track = tracks[pickIdx];
    const order = [track];
    const settings = mergeTrackSettings(track, stageRule);
    const rawDur = getTrackKnownDuration(track.id, runtimeDurations);
    if (!rawDur) return null;

    const bounds = resolveTrackBounds(rawDur, settings);
    if (elapsedSec < 0) {
      return {
        inBridgeDelayMs: Math.ceil(-elapsedSec * 1000),
        track,
        trackIndex: 0,
        trackOrder: order,
        offsetSec: bounds.startSec,
        isPass1: true,
        cycleHourIndex: getCountdownHourIndex(anchorMs, targetMs),
        exitingLoop: false,
      };
    }

    if (BGM.loop && BGM.hourlyLoopExit && hasInnerLoopBounds(bounds)) {
      const rate = settings.playbackRate;
      const rawPass1LoopReal = Math.max(0.1, (bounds.loopEnd - bounds.startSec) / rate);
      const rawLoopReal = Math.max(0.1, (bounds.loopEnd - bounds.loopStart) / rate);
      const rawFullSongReal = Math.max(0.1, (bounds.endSec - bounds.startSec) / rate);
      const rawLoopToEndReal = Math.max(0.1, (bounds.endSec - bounds.loopStart) / rate);

      const loopXfadeSec = resolveCrossfadeDurationSec(
        settings.fadeOutSec,
        true,
        Math.min(rawPass1LoopReal, rawLoopReal),
      );
      const pass1LoopStepMs = Math.max(100, (rawPass1LoopReal - loopXfadeSec) * 1000);
      const loopStepMs = Math.max(100, (rawLoopReal - loopXfadeSec) * 1000);

      const exitFromPass1XfadeSec = resolveCrossfadeDurationSec(
        settings.fadeOutSec,
        true,
        rawFullSongReal,
      );
      const exitFromPass1StepMs = Math.max(100, (rawFullSongReal - exitFromPass1XfadeSec) * 1000);

      const exitFromLoopXfadeSec = resolveCrossfadeDurationSec(
        settings.fadeOutSec,
        true,
        Math.min(rawLoopToEndReal, rawFullSongReal),
      );
      const exitFromLoopStepMs = Math.max(100, (rawLoopToEndReal - exitFromLoopXfadeSec) * 1000);

      const YEAR_HOURS = 8760;
      const hoursSinceAnchor = Math.floor((nowMs - anchorMs) / COUNTDOWN_HOUR_MS);
      let cycleStartMs =
        hoursSinceAnchor >= YEAR_HOURS
          ? anchorMs + Math.floor(hoursSinceAnchor / YEAR_HOURS) * YEAR_HOURS * COUNTDOWN_HOUR_MS
          : anchorMs;

      for (let iter = 0; iter < YEAR_HOURS + 4; iter++) {
        const cycleHour = getCountdownHourIndex(cycleStartMs, targetMs);
        const nextHourMs = targetMs + cycleHour * COUNTDOWN_HOUR_MS;
        const pass1LoopTriggerMs = cycleStartMs + pass1LoopStepMs;

        if (pass1LoopTriggerMs > nextHourMs) {
          const exitPassEndMs = cycleStartMs + exitFromPass1StepMs;
          if (nowMs < exitPassEndMs) {
            return {
              inBridgeDelayMs: 0,
              track,
              trackIndex: 0,
              trackOrder: order,
              offsetSec: Math.min(
                bounds.endSec - 0.03,
                bounds.startSec + ((nowMs - cycleStartMs) / 1000) * rate,
              ),
              isPass1: true,
              cycleHourIndex: cycleHour,
              exitingLoop: nowMs > nextHourMs,
            };
          }
          cycleStartMs = exitPassEndMs;
          continue;
        }

        if (nowMs < pass1LoopTriggerMs) {
          return {
            inBridgeDelayMs: 0,
            track,
            trackIndex: 0,
            trackOrder: order,
            offsetSec: Math.min(
              bounds.loopEnd - 0.03,
              bounds.startSec + ((nowMs - cycleStartMs) / 1000) * rate,
            ),
            isPass1: true,
            cycleHourIndex: cycleHour,
            exitingLoop: false,
          };
        }

        const loopOriginMs = pass1LoopTriggerMs;
        const kExit = Math.max(0, Math.floor((nextHourMs - loopOriginMs) / loopStepMs));
        const exitPassStartMs = loopOriginMs + kExit * loopStepMs;

        if (nowMs < exitPassStartMs) {
          const intoLoopMs = (nowMs - loopOriginMs) % loopStepMs;
          return {
            inBridgeDelayMs: 0,
            track,
            trackIndex: 0,
            trackOrder: order,
            offsetSec: Math.min(
              bounds.loopEnd - 0.03,
              bounds.loopStart + (intoLoopMs / 1000) * rate,
            ),
            isPass1: false,
            cycleHourIndex: cycleHour,
            exitingLoop: false,
          };
        }

        const exitPassEndMs = exitPassStartMs + exitFromLoopStepMs;
        if (nowMs < exitPassEndMs) {
          return {
            inBridgeDelayMs: 0,
            track,
            trackIndex: 0,
            trackOrder: order,
            offsetSec: Math.min(
              bounds.endSec - 0.03,
              bounds.loopStart + ((nowMs - exitPassStartMs) / 1000) * rate,
            ),
            isPass1: false,
            cycleHourIndex: cycleHour,
            exitingLoop: nowMs > nextHourMs,
          };
        }

        cycleStartMs = exitPassEndMs;
      }

      return {
        inBridgeDelayMs: 0,
        track,
        trackIndex: 0,
        trackOrder: order,
        offsetSec: bounds.startSec,
        isPass1: true,
        cycleHourIndex: getCountdownHourIndex(nowMs, targetMs),
        exitingLoop: false,
      };
    }

    const boundary = bounds.loopEnd;
    const rawPass1Real = Math.max(0.1, (boundary - bounds.startSec) / settings.playbackRate);
    const rawLoopReal = Math.max(0.1, (boundary - bounds.loopStart) / settings.playbackRate);
    const xfadeSec = BGM.loop
      ? resolveCrossfadeDurationSec(settings.fadeOutSec, true, Math.min(rawPass1Real, rawLoopReal))
      : 0;
    const pass1Step = Math.max(0.1, rawPass1Real - xfadeSec);
    const loopStep = Math.max(0.1, rawLoopReal - xfadeSec);

    if (elapsedSec < pass1Step) {
      return {
        inBridgeDelayMs: 0,
        track,
        trackIndex: 0,
        trackOrder: order,
        offsetSec: Math.min(boundary - 0.03, bounds.startSec + elapsedSec * settings.playbackRate),
        isPass1: true,
        cycleHourIndex: getCountdownHourIndex(anchorMs, targetMs),
        exitingLoop: false,
      };
    }

    const intoLoop = (elapsedSec - pass1Step) % loopStep;
    return {
      inBridgeDelayMs: 0,
      track,
      trackIndex: 0,
      trackOrder: order,
      offsetSec: Math.min(boundary - 0.03, bounds.loopStart + intoLoop * settings.playbackRate),
      isPass1: false,
      cycleHourIndex: getCountdownHourIndex(anchorMs, targetMs),
      exitingLoop: false,
    };
  }

  // Multi-track stage ('sequence' or deterministic per-cycle 'shuffle')
  const metaMap = new Map<
    string,
    { settings: ReturnType<typeof mergeTrackSettings>; bounds: ReturnType<typeof resolveTrackBounds>; stepReal: number }
  >();
  let totalCycleSec = 0;

  for (const t of tracks) {
    const rawDur = getTrackKnownDuration(t.id, runtimeDurations);
    if (!rawDur) return null;
    const settings = mergeTrackSettings(t, stageRule);
    const bounds = resolveTrackBounds(rawDur, settings);
    const rawSpan = Math.max(0.1, (bounds.endSec - bounds.startSec) / settings.playbackRate);
    const xfadeSec = BGM.loop ? resolveCrossfadeDurationSec(settings.fadeOutSec, false, rawSpan) : 0;
    const stepReal = Math.max(0.1, rawSpan - xfadeSec);
    metaMap.set(t.id, { settings, bounds, stepReal });
    totalCycleSec += stepReal;
  }

  if (totalCycleSec <= 0.05) return null;

  if (elapsedSec < 0) {
    const firstOrder = mode === 'shuffle' ? seededShuffle(tracks, 0, stageId) : [...tracks];
    const first = firstOrder[0];
    const firstMeta = metaMap.get(first.id)!;
    return {
      inBridgeDelayMs: Math.ceil(-elapsedSec * 1000),
      track: first,
      trackIndex: 0,
      trackOrder: firstOrder,
      offsetSec: firstMeta.bounds.startSec,
      isPass1: true,
      cycleHourIndex: getCountdownHourIndex(nowMs, targetMs),
      exitingLoop: false,
    };
  }

  const cycleIdx = Math.floor(elapsedSec / totalCycleSec);
  const trackOrder = mode === 'shuffle' ? seededShuffle(tracks, cycleIdx, stageId) : [...tracks];
  let posInCycle = elapsedSec - cycleIdx * totalCycleSec;
  if (posInCycle >= totalCycleSec) posInCycle %= totalCycleSec;

  for (let i = 0; i < trackOrder.length; i++) {
    const track = trackOrder[i];
    const meta = metaMap.get(track.id)!;
    if (posInCycle < meta.stepReal || i === trackOrder.length - 1) {
      const clampedReal = Math.max(0, Math.min(posInCycle, meta.stepReal - 0.03));
      const offsetSec = Math.min(
        meta.bounds.endSec - 0.03,
        meta.bounds.startSec + clampedReal * meta.settings.playbackRate,
      );
      return {
        inBridgeDelayMs: 0,
        track,
        trackIndex: i,
        trackOrder,
        offsetSec,
        isPass1: true,
        cycleHourIndex: getCountdownHourIndex(nowMs, targetMs),
        exitingLoop: false,
      };
    }
    posInCycle -= meta.stepReal;
  }

  const fallback = trackOrder[0];
  const fbMeta = metaMap.get(fallback.id)!;
  return {
    inBridgeDelayMs: 0,
    track: fallback,
    trackIndex: 0,
    trackOrder,
    offsetSec: fbMeta.bounds.startSec,
    isPass1: true,
    cycleHourIndex: getCountdownHourIndex(nowMs, targetMs),
    exitingLoop: false,
  };
}
