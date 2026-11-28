import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { BGM, BGM_STAGES, BGM_TRANSITION, SHOW_STUDIO, SKIP_INTRO } from './config';
import { hasAnyBgmTrack, resolveBgmStageId } from './lib/bgm';
import { sfx } from './lib/sfx';
import { IntroGate } from './components/intro/IntroGate';
import { CountdownStage } from './components/stage/CountdownStage';
import { useCountdown } from './hooks/useCountdown';
import { useReducedMotion } from './hooks/useReducedMotion';

const AudioStudio = lazy(() =>
  import('./components/studio/AudioStudio').then((m) => ({ default: m.AudioStudio })),
);

export function App() {
  const reduced = useReducedMotion();
  const { ms, zero } = useCountdown();
  const [introDone, setIntroDone] = useState(() => SKIP_INTRO || reduced);
  const [studioOpen, setStudioOpen] = useState(() => SHOW_STUDIO);
  const [flash, setFlash] = useState(false);
  const [, setAudioTick] = useState(0);
  const flashTimer = useRef<number | null>(null);

  const bgmStageId = resolveBgmStageId(ms, zero);
  const prevBgmStageRef = useRef(bgmStageId);
  const hasBgm = hasAnyBgmTrack();

  useEffect(() => sfx.subscribe(() => setAudioTick((n) => n + 1)), []);

  useEffect(() => {
    const justCrossedZero =
      prevBgmStageRef.current !== 'zero' && bgmStageId === 'zero' && !reduced;
    prevBgmStageRef.current = bgmStageId;
    sfx.setMusicStage(bgmStageId, introDone, justCrossedZero);
  }, [
    bgmStageId,
    introDone,
    reduced,
    BGM.volume,
    BGM.sfxVolume,
    BGM.loop,
    BGM.defaultMode,
    BGM.loopStartSec,
    BGM.loopEndSec,
    BGM.fadeInSec,
    BGM.trackFadeSec,
    BGM.customUrl,
    BGM_STAGES,
    BGM_TRANSITION.enabled,
  ]);

  useEffect(() => {
    if (reduced) setIntroDone(true);
  }, [reduced]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'm' || e.key === 'M') {
        if (e.shiftKey) {
          setStudioOpen((open) => !open);
        } else {
          sfx.toggleMute();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    },
    [],
  );

  const finishIntro = useCallback(() => {
    setIntroDone(true);
    setFlash(true);
    if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(false), 950);
  }, []);

  const muted = sfx.isMuted();
  const ready = sfx.isReady();
  const soundLabel = muted ? (hasBgm ? 'AUDIO OFF' : 'SFX OFF') : hasBgm ? 'AUDIO ON' : 'SFX ON';

  return (
    <main className="relative h-dvh w-full overflow-hidden bg-[#05060a]">
      <div
        className={`absolute inset-0 transition-opacity duration-300 ease-out ${
          introDone ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <CountdownStage reduced={reduced} revealed={introDone} />
      </div>

      {!introDone && <IntroGate reduced={reduced} onDone={finishIntro} />}
      {flash && <div className="intro-flash" aria-hidden />}

      {studioOpen && (
        <Suspense fallback={null}>
          <AudioStudio onClose={() => setStudioOpen(false)} />
        </Suspense>
      )}

      <button
        type="button"
        className="sfx-toggle"
        data-active={!muted ? 'true' : 'false'}
        title={
          muted
            ? `${hasBgm ? 'Audio (BGM + SFX)' : 'SFX'} muted — click or press M to enable`
            : ready
              ? `${hasBgm ? 'Audio (BGM + SFX)' : 'SFX'} on — click or press M to mute`
              : `${hasBgm ? 'Audio (BGM + SFX)' : 'SFX'} enabled (click anywhere if browser awaits interaction) · M to mute`
        }
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (muted) {
            sfx.setMuted(false);
          } else {
            sfx.setMuted(true);
          }
        }}
      >
        {soundLabel}
      </button>
    </main>
  );
}
