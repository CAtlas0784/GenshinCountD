import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { sfx } from '../../lib/sfx';
import { Flare, Rune } from './runes';
import { Streaks } from './Streaks';

const EASE: [number, number, number, number] = [0.22, 1, 0.36, 1];
// Opening single star ends cleanly at stage 1 before the constellation appears in stage 2
const STAGES = [0, 850, 1900, 2950, 4200, 5050, 5220, 6050];

const CONSTELLATION: { x: number; y: number; rune: number; s: number }[] = [
  { x: 0, y: -31, rune: 3, s: 1 },
  { x: -14, y: -10, rune: 0, s: 0.9 },
  { x: 14, y: -10, rune: 1, s: 0.9 },
  { x: -2, y: -2, rune: 2, s: 0.8 },
  { x: -9, y: 12, rune: 4, s: 0.86 },
  { x: 11, y: 16, rune: 5, s: 0.86 },
  { x: 0, y: 20, rune: 6, s: 0.95 },
];

export function IntroGate({ reduced, onDone }: { reduced: boolean; onDone: () => void }) {
  const [stage, setStage] = useState(0);
  const [unit, setUnit] = useState(() => Math.min(window.innerWidth, window.innerHeight) / 100);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    const updateUnit = () => setUnit(Math.min(window.innerWidth, window.innerHeight) / 100);
    window.addEventListener('resize', updateUnit);
    document.addEventListener('fullscreenchange', updateUnit);
    return () => {
      window.removeEventListener('resize', updateUnit);
      document.removeEventListener('fullscreenchange', updateUnit);
    };
  }, []);

  useEffect(() => {
    if (reduced) {
      doneRef.current();
      return;
    }
    const timers = STAGES.map((at, i) =>
      window.setTimeout(() => {
        setStage(i);
        if (i === 2) {
          CONSTELLATION.forEach((_, idx) => {
            window.setTimeout(() => sfx.playIntroNode(idx), idx * 105);
          });
        } else if (i === 4) {
          sfx.playIntroSwell();
        }
      }, at),
    );
    timers.push(window.setTimeout(() => doneRef.current(), STAGES[STAGES.length - 1] + 350));
    return () => timers.forEach((timer) => clearTimeout(timer));
  }, [reduced]);

  const skip = () => {
    sfx.unlock();
    doneRef.current();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Escape') {
        event.preventDefault();
        skip();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const isImpact = stage === 5;
  const isWhiteout = stage >= 6;

  return (
    <div className="intro" onClick={skip} role="presentation">
      <div className="absolute inset-0 bg-black" />
      <div
        className="absolute inset-0"
        style={{
          opacity: stage >= 2 ? 1 : 0,
          transition: 'opacity 1400ms ease',
          background:
            'radial-gradient(120% 70% at 50% 120%, rgba(140,162,255,0.44), transparent 62%), linear-gradient(180deg, #090f1f 0%, #141d42 56%, #283062 100%)',
        }}
      />
      <div className="intro-stars" />
      <Streaks stage={stage} reduced={reduced} />
      <div
        className="absolute inset-0"
        style={{
          opacity: stage >= 4 ? 0 : 1,
          transition: 'opacity 900ms',
          background: 'radial-gradient(ellipse at center, transparent 30%, rgba(0,0,0,0.82) 100%)',
        }}
      />

      {stage <= 1 && (
        <motion.div
          className="absolute left-1/2 w-px -translate-x-1/2"
          style={{
            top: `calc(50% - ${unit * 2}px)`,
            height: unit * 26,
            background: 'repeating-linear-gradient(180deg, rgba(235,244,255,0.9) 0 5px, transparent 5px 15px)',
            transformOrigin: 'bottom center',
          }}
          initial={{ scaleY: 0, opacity: 0 }}
          animate={{ scaleY: 1, opacity: 0.85 }}
          transition={{ duration: 0.9, ease: EASE }}
        />
      )}

      {/* Stage 0-1 opening flare exits before stage 2 constellation appears (no giant lingering star behind runes) */}
      <AnimatePresence>
        {stage <= 1 && (
          <motion.div
            className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
            initial={{ scale: 0.04, opacity: 0 }}
            animate={{ scale: stage === 0 ? 0.34 : 0.9, opacity: 1 }}
            exit={{ opacity: 0, scale: 0.25, y: -unit * 31, transition: { duration: 0.26, ease: EASE } }}
            transition={{ duration: 0.95, ease: EASE }}
          >
            <Flare size={unit * 28} className="relative" tailScale={1.4} />
            {stage === 1 && (
              <motion.div
                className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
                initial={{ opacity: 0, scale: 0.5 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.7, ease: EASE }}
              >
                <Rune index={3} size={unit * 6.5} />
              </motion.div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {stage >= 2 && stage <= 4 && (
          <motion.div
            className="absolute top-1/2 left-1/2"
            exit={{ opacity: 0, scale: 1.65, transition: { duration: 0.65, ease: EASE } }}
          >
            {CONSTELLATION.map((s, i) => (
              <motion.div
                key={i}
                className="absolute"
                style={{ left: s.x * unit, top: s.y * unit }}
                initial={{ opacity: 0, scale: 0.2 }}
                animate={{ opacity: 1, scale: s.s }}
                transition={{ delay: 0.09 * i, duration: 0.8, ease: EASE }}
              >
                <div className="relative -translate-x-1/2 -translate-y-1/2">
                  <Flare
                    size={unit * 12}
                    tailScale={1.9}
                    className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-[34%] opacity-85"
                  />
                  <Rune index={s.rune} size={unit * 4.5} className="relative" />
                </div>
              </motion.div>
            ))}

            <motion.div
              className="absolute w-px"
              style={{
                left: 0,
                top: -unit * 48,
                height: unit * 96,
                background:
                  'linear-gradient(180deg, transparent, rgba(255,255,255,0.78) 20%, rgba(255,255,255,0.78) 80%, transparent)',
              }}
              initial={{ scaleY: 0, opacity: 0 }}
              animate={{ scaleY: 1, opacity: 0.85 }}
              transition={{ delay: 0.4, duration: 1.0, ease: EASE }}
            />

            {stage >= 3 && (
              <svg className="absolute overflow-visible" style={{ left: 0, top: 0 }} width="1" height="1" aria-hidden>
                {(
                  [
                    [0, -16 * unit],
                    [-11 * unit, 3 * unit],
                    [11 * unit, 3 * unit],
                  ] as [number, number][]
                ).map(([cx, cy], i) => (
                  <motion.circle
                    key={i}
                    cx={cx}
                    cy={cy}
                    r={unit * 15}
                    fill="none"
                    stroke="rgba(235,242,255,0.75)"
                    strokeWidth={1.3}
                    initial={{ pathLength: 0, opacity: 0 }}
                    animate={{ pathLength: 1, opacity: 0.72 }}
                    transition={{ delay: i * 0.14, duration: 1.05, ease: EASE }}
                    style={{ filter: 'drop-shadow(0 0 6px rgba(200,220,255,0.9))' }}
                  />
                ))}
              </svg>
            )}

            {stage >= 3 && (
              <motion.div
                className="absolute -translate-x-1/2 -translate-y-1/2"
                style={{ left: 0, top: -unit * 4 }}
                initial={{ scale: 0, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ delay: 0.35, duration: 0.8, ease: EASE }}
              >
                <Flare size={unit * 16} tailScale={1.35} />
              </motion.div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {stage >= 4 && stage <= 6 && (
          <motion.div
            className="absolute top-[46%] left-1/2 -translate-x-1/2 -translate-y-1/2"
            initial={{ scale: 0.35, rotate: -14, opacity: 0 }}
            animate={{ scale: stage >= 6 ? 5.2 : 1.35, rotate: stage >= 6 ? 22 : 4, opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: stage >= 6 ? 0.9 : 1.35, ease: EASE }}
          >
            <div
              className="absolute top-1/2 left-1/2 h-[92vmin] w-[92vmin] -translate-x-1/2 -translate-y-1/2 rounded-full blur-2xl"
              style={{
                background:
                  'conic-gradient(from 0deg, rgba(255,180,200,0), rgba(160,220,255,0.42), rgba(255,236,155,0.36), rgba(255,175,215,0.38), rgba(160,220,255,0))',
              }}
            />
            <Flare size={unit * 76} className="relative" needle={false} />
            <svg
              viewBox="-100 -100 200 200"
              className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
              width={unit * 48}
              height={unit * 48}
              aria-hidden
            >
              <circle r="62" fill="none" stroke="rgba(255,255,255,0.62)" strokeWidth="0.9" />
            </svg>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Brief inverted black-on-white starburst impact frame with radial ink shatter lines */}
      {isImpact && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-[#f4f7fc]">
          <svg
            viewBox="-200 -200 400 400"
            className="h-[88vmin] w-[88vmin]"
            aria-hidden
          >
            <path
              d="M0 -185 L 7 -7 L 185 0 L 7 7 L 0 185 L -7 7 L -185 0 L -7 -7 Z"
              fill="#0a0c14"
            />
            <path
              d="M0 -132 L 3 -3 L 132 0 L 3 3 L 0 132 L -3 3 L -132 0 L -3 -3 Z"
              fill="#f4f7fc"
            />
            {Array.from({ length: 24 }, (_, idx) => {
              const ang = (idx / 24) * Math.PI * 2 + (idx % 3) * 0.08;
              const r0 = 48 + (idx % 5) * 14;
              const r1 = 128 + (idx % 4) * 26;
              return (
                <line
                  key={idx}
                  x1={Math.cos(ang) * r0}
                  y1={Math.sin(ang) * r0}
                  x2={Math.cos(ang) * r1}
                  y2={Math.sin(ang) * r1}
                  stroke="#0a0c14"
                  strokeWidth={idx % 3 === 0 ? 2.6 : 1.3}
                />
              );
            })}
          </svg>
        </div>
      )}

      {/* Golden-lavender prismatic bloom before revealing the countdown stage */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          opacity: isWhiteout ? 1 : 0,
          transition: 'opacity 750ms cubic-bezier(.22,1,.36,1)',
          background:
            'radial-gradient(circle at 50% 46%, #ffffff 0%, #fff6e0 30%, #ffe4b8 54%, #ffd9f2 76%, #e6f2ff 100%)',
        }}
      />

      <button
        type="button"
        className="intro-skip"
        onClick={(event) => {
          event.stopPropagation();
          skip();
        }}
      >
        SKIP
      </button>
    </div>
  );
}
