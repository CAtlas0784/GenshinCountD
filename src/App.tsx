import { useCallback, useEffect, useRef, useState } from 'react';
import { BGM, SKIP_INTRO } from './config';
import { resolveBgmUrl } from './lib/bgm';
import { sfx } from './lib/sfx';
import { IntroGate } from './components/intro/IntroGate';
import { CountdownStage } from './components/stage/CountdownStage';
import { useReducedMotion } from './hooks/useReducedMotion';

export function App() {
  const reduced = useReducedMotion();
  const [introDone, setIntroDone] = useState(() => SKIP_INTRO || reduced);
  const [flash, setFlash] = useState(false);
  const [, setAudioTick] = useState(0);
  const flashTimer = useRef<number | null>(null);

  const bgmUrl = resolveBgmUrl();

  useEffect(() => sfx.subscribe(() => setAudioTick((n) => n + 1)), []);

  useEffect(() => {
    sfx.configureBgm(bgmUrl, introDone);
  }, [bgmUrl, introDone, BGM.volume, BGM.sfxVolume, BGM.loop, BGM.loopStartSec, BGM.loopEndSec]);

  useEffect(() => {
    if (reduced) setIntroDone(true);
  }, [reduced]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'm' || e.key === 'M') {
        sfx.toggleMute();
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
  const hasBgm = bgmUrl !== null;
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
