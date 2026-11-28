import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { Analytics } from '@vercel/analytics/react';
import { BGM, BGM_STAGES, BGM_TRANSITION, SHOW_STUDIO, SKIP_INTRO } from './config';
import { hasAnyBgmTrack, resolveBgmStageId } from './lib/bgm';
import { getDevTargetOverrideMs, subscribeClockSync } from './lib/clockSync';
import { sfx } from './lib/sfx';
import { IntroGate } from './components/intro/IntroGate';
import { CountdownStage } from './components/stage/CountdownStage';
import { useCountdown } from './hooks/useCountdown';
import { useReducedMotion } from './hooks/useReducedMotion';

const AudioStudio = import.meta.env.DEV
  ? lazy(() =>
      import('./components/studio/AudioStudio').then((m) => ({ default: m.AudioStudio })),
    )
  : null;

export function App() {
  const reduced = useReducedMotion();
  const { ms, zero } = useCountdown();
  const [introDone, setIntroDone] = useState(() => SKIP_INTRO || reduced);
  const [studioOpen, setStudioOpen] = useState(() => import.meta.env.DEV && SHOW_STUDIO);
  const [flash, setFlash] = useState(false);
  const [devTimeBanner, setDevTimeBanner] = useState<string | null>(null);
  const [devTimePromptOpen, setDevTimePromptOpen] = useState(false);
  const [devTimeDraft, setDevTimeDraft] = useState('');
  const [devTimeError, setDevTimeError] = useState(false);
  const [, setAudioTick] = useState(0);
  const flashTimer = useRef<number | null>(null);
  const devBannerTimer = useRef<number | null>(null);
  const devInputRef = useRef<HTMLInputElement>(null);

  const bgmStageId = resolveBgmStageId(ms, zero);
  const prevBgmStageRef = useRef(bgmStageId);
  const hasBgm = hasAnyBgmTrack();

  useEffect(() => sfx.subscribe(() => setAudioTick((n) => n + 1)), []);
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    return subscribeClockSync(() => setAudioTick((n) => n + 1));
  }, []);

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
      const isTextTyping =
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') ||
          (target.tagName === 'SELECT' && !e.shiftKey));
      if (isTextTyping) {
        return;
      }
      if (e.code === 'KeyM') {
        if (import.meta.env.DEV && e.shiftKey) {
          setStudioOpen((open) => !open);
        } else {
          sfx.toggleMute();
        }
        return;
      }

      if (import.meta.env.DEV && e.shiftKey) {
        const showBanner = (label: string) => {
          setDevTimeBanner(label);
          if (devBannerTimer.current !== null) window.clearTimeout(devBannerTimer.current);
          devBannerTimer.current = window.setTimeout(() => setDevTimeBanner(null), 2600);
        };
        const DAY = 86_400_000;
        const HOUR = 3_600_000;
        switch (e.code) {
          case 'Digit1':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(15 * DAY);
            showBanner('SYNC TIME · 15D (STAGE 14D)');
            break;
          case 'Digit2':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(10 * DAY);
            showBanner('SYNC TIME · 10D (STAGE 7D)');
            break;
          case 'Digit3':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(3 * DAY);
            showBanner('SYNC TIME · 3D (STAGE 1D)');
            break;
          case 'Digit4':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(2 * HOUR);
            showBanner('SYNC TIME · 2H (STAGE FINAL)');
            break;
          case 'Digit5':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(12_000);
            showBanner('SYNC TIME · 12s -> ZERO CLIMAX');
            break;
          case 'Digit6':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(0);
            showBanner('SYNC TIME · 0s (CRIMSON ZERO)');
            break;
          case 'Digit0':
            e.preventDefault();
            sfx.setSyncedDevRemainingMs(null);
            showBanner('SYNC TIME · REAL RELEASE');
            break;
          case 'ArrowLeft':
            e.preventDefault();
            sfx.adjustSyncedDevRemainingMs(-10_000);
            showBanner('SYNC TIME · -10s');
            break;
          case 'ArrowRight':
            e.preventDefault();
            sfx.adjustSyncedDevRemainingMs(10_000);
            showBanner('SYNC TIME · +10s');
            break;
          case 'KeyT':
            e.preventDefault();
            setDevTimeError(false);
            setDevTimePromptOpen((open) => !open);
            window.setTimeout(() => devInputRef.current?.focus(), 20);
            break;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(
    () => () => {
      if (flashTimer.current !== null) window.clearTimeout(flashTimer.current);
      if (devBannerTimer.current !== null) window.clearTimeout(devBannerTimer.current);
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
  const awaitingGesture = !muted && !ready;
  const soundLabel = muted
    ? hasBgm
      ? 'AUDIO OFF'
      : 'SFX OFF'
    : ready
      ? hasBgm
        ? 'AUDIO ON'
        : 'SFX ON'
      : hasBgm
        ? 'CLICK FOR AUDIO'
        : 'CLICK FOR SFX';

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

      {import.meta.env.DEV && (devTimeBanner || getDevTargetOverrideMs() !== null) && (
        <button
          type="button"
          onClick={() => sfx.setSyncedDevRemainingMs(null)}
          title="Dev synced mock time active — click or press Shift+0 to restore real countdown"
          className="fixed top-3 right-4 z-[90] rounded border border-sky-300/35 bg-[#080d1a]/85 px-2.5 py-1 text-[9px] tracking-[0.22em] text-sky-200 backdrop-blur-md hover:border-rose-300/50 hover:text-white"
        >
          {devTimeBanner ?? 'DEV TIME SYNC · RESET (Shift+0)'}
        </button>
      )}

      {import.meta.env.DEV && devTimePromptOpen && (
        <form
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            const res = sfx.applyCustomDevTimeInput(devTimeDraft);
            if (res.ok) {
              setDevTimeError(false);
              setDevTimePromptOpen(false);
              setDevTimeBanner(`SYNC TIME · ${res.label}`);
              if (devBannerTimer.current !== null) window.clearTimeout(devBannerTimer.current);
              devBannerTimer.current = window.setTimeout(() => setDevTimeBanner(null), 2600);
            } else {
              setDevTimeError(true);
            }
          }}
          className="fixed top-12 right-4 z-[92] flex items-center gap-1.5 rounded border border-sky-300/35 bg-[#070b15]/92 p-2 text-[10px] shadow-xl backdrop-blur-xl"
        >
          <input
            ref={devInputRef}
            type="text"
            value={devTimeDraft}
            onChange={(e) => {
              setDevTimeDraft(e.target.value);
              if (devTimeError) setDevTimeError(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setDevTimePromptOpen(false);
              }
            }}
            placeholder="เช่น 45s, 2h, 14:00:00:10, real"
            className={`w-48 rounded border bg-[#04060c] px-2 py-1 text-[10px] text-sky-100 placeholder:text-slate-500 focus:outline-none ${
              devTimeError ? 'border-rose-400/80' : 'border-slate-200/20 focus:border-sky-300/60'
            }`}
          />
          <button
            type="submit"
            className="rounded border border-sky-300/45 bg-sky-500/20 px-2 py-1 text-[9px] tracking-wider text-sky-100 hover:bg-sky-500/35"
          >
            SYNC GO
          </button>
          <button
            type="button"
            onClick={() => setDevTimePromptOpen(false)}
            className="rounded border border-slate-200/15 px-1.5 py-1 text-[9px] text-slate-400 hover:text-white"
          >
            ESC
          </button>
        </form>
      )}

      {import.meta.env.DEV && studioOpen && AudioStudio && (
        <Suspense fallback={null}>
          <AudioStudio onClose={() => setStudioOpen(false)} />
        </Suspense>
      )}

      <button
        type="button"
        className="sfx-toggle"
        data-active={!muted ? 'true' : 'false'}
        data-awaiting={awaitingGesture ? 'true' : 'false'}
        title={
          muted
            ? `${hasBgm ? 'Audio (BGM + SFX)' : 'SFX'} muted — click or press M to enable`
            : ready
              ? `${hasBgm ? 'Audio (BGM + SFX)' : 'SFX'} on — click or press M to mute`
              : `Browser paused autoplay — click anywhere or here to start synced ${hasBgm ? 'audio' : 'SFX'}`
        }
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          if (muted) {
            sfx.setMuted(false);
          } else if (!ready) {
            sfx.unlock();
          } else {
            sfx.setMuted(true);
          }
        }}
      >
        {soundLabel}
      </button>
      <Analytics />
    </main>
  );
}
