import { useEffect, useRef } from 'react';
import { FORCED_DISSOLVE, GLITCH_SCALE, SWEEP, TIME_SCALE, remainingMs } from '../../config';
import { resolveBgmStageId } from '../../lib/bgm';
import { LOW_POWER, startGyro, tilt } from '../../lib/motion';
import { sfx } from '../../lib/sfx';
import { dissolveLevel, formatTimer, tensionLevel } from '../../lib/time';
import {
  type AmbientPillar,
  type ClimaxState,
  type RevealState,
  type ScreenGlitch,
  type SlotTransition,
  type ZoomPunchStyle,
  buildDotMatrixPattern,
  buildHalftoneMask,
  clamp,
  drawBarcodeCurtain,
  drawBarcodeTearReveal,
  drawPrismaticBurst,
  drawScanTear,
  drawWhiteTearFlash,
  fillPolygon,
  hash,
  nextGlitchIntervals,
  starPath,
} from './glitchEngine';
import {
  ALL_SEGMENTS,
  CELL,
  COLON_DOTS,
  COLON_MATRIX,
  GLYPH_H,
  SEGMENT_CORE,
  SEGMENT_GROOVE,
  SEGMENT_POLYGONS,
  litSegments,
} from './segmentFont';

interface Layout {
  digitCount: number;
  dh: number;
  dw: number;
  colonW: number;
  gap: number;
  pad: number;
  totalW: number;
  rulerW: number;
  cx: number;
  cy: number;
  originX: number;
  originY: number;
  slots: { x: number; w: number; isColon: boolean }[];
}

function computeLayout(w: number, h: number, text: string, dpr = 1): Layout {
  // digits sit on whole device pixels: cached glyphs, dissolve holes and streaks line up exactly
  const snap = (v: number) => Math.round(v * dpr) / dpr;
  const digitCount = text.replace(/:/g, '').length || 8;
  const dh = clamp(Math.min(w * 0.052, h * 0.12, (w * 0.37) / 5.86), 38, 112);
  const dw = dh * CELL.digit;
  const colonW = dh * CELL.colon;
  const gap = dh * CELL.gap;
  const colonCount = (text.match(/:/g) ?? []).length || 3;
  const totalW = digitCount * dw + colonCount * colonW + (digitCount + colonCount - 1) * gap;
  const pad = Math.max(20, dh * 0.65);
  const cx = w / 2;
  const cy = h * 0.5;
  const startX = cx - totalW / 2;

  const slots: { x: number; w: number; isColon: boolean }[] = [];
  let cursor = startX;
  for (const ch of text) {
    const isColon = ch === ':';
    const sw = isColon ? colonW : dw;
    slots.push({ x: snap(cursor), w: sw, isColon });
    cursor += sw + gap;
  }

  return {
    digitCount,
    dh,
    dw,
    colonW,
    gap,
    pad,
    totalW,
    rulerW: Math.min(w * 0.92, Math.max(totalW * 2.55, w * 0.74)),
    cx,
    cy,
    originX: startX,
    originY: snap(cy - dh / 2),
    slots,
  };
}

export function StageCanvas({
  reduced,
  revealed = true,
  className = '',
}: {
  reduced: boolean;
  revealed?: boolean;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const revealedRef = useRef(revealed);
  revealedRef.current = revealed;

  const revealRef = useRef<RevealState>({
    active: false,
    elapsed: 0,
    duration: 0.85,
    intensity: 1,
  });
  const prevRevealedRef = useRef(false);

  useEffect(() => {
    if (revealed && !prevRevealedRef.current && !reducedRef.current) {
      revealRef.current = { active: true, elapsed: 0, duration: 0.85, intensity: 1 };
      sfx.playIntroFlash();
    }
    prevRevealedRef.current = revealed;
  }, [revealed]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    let w = 0;
    let h = 0;
    let dpr = 1;
    let layout = computeLayout(1, 1, '00:00:00:00');

    const snapshot = document.createElement('canvas');
    const snapCtx = snapshot.getContext('2d');
    const glyphCanvas = document.createElement('canvas');
    const glyphCtx = glyphCanvas.getContext('2d');
    const smearCanvas = document.createElement('canvas');
    const smearCtx = smearCanvas.getContext('2d');
    // Bright-only copy of the lit digits (no dark groove / halo) used as the smear source,
    // so stretched columns never drag dark pixels upward.
    const brightCanvas = document.createElement('canvas');
    const brightCtx = brightCanvas.getContext('2d');
    const dotPatternSrc = buildDotMatrixPattern();
    const halftoneMask = buildHalftoneMask(256);

    let pillars: AmbientPillar[] = [];
    let transitions: (SlotTransition | null)[] = [];

    let prevText = '';
    let lastSecond = -1;
    let wasRevealed = revealedRef.current;
    let demoParity = false;
    let nextDemoTickAt = 0;
    let colonPulse = 0;
    let wasPositive = remainingMs() > 0;
    let lastDayStageId = resolveBgmStageId(remainingMs(), !wasPositive);

    let screenGlitch: ScreenGlitch | null = null;
    const climax: ClimaxState = { active: false, elapsed: 0, done: false, sfxPhase: 0 };
    let lastChaosStep = -1;

    let nextLightAt = 0;
    let nextHeavyAt = 0;
    let nextSweepAt = 0;
    let nextDaySfxAt = 0;
    let nextHourSfxAt = 0;
    let nextSliceSfxAt = 0;
    /** Parent of the stage layers; receives --px / --py for the CSS depth layers. */
    const stageEl = canvas.closest('.stage')?.parentElement ?? null;
    let pointerX = 0;
    let pointerY = 0;
    let camX = 0;
    let camY = 0;
    const stopGyro = reducedRef.current ? () => {} : startGyro();
    let shownX = 0;
    let shownY = 0;
    const onPointer = (e: PointerEvent) => {
      pointerX = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      pointerY = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    };
    window.addEventListener('pointermove', onPointer, { passive: true });

    const sweepIntervalMs = (tension: number, zero: boolean) => {
      if (SWEEP.intervalSec <= 0) return Number.POSITIVE_INFINITY;
      const zeroSec = Math.max(1.5, Math.min(SWEEP.intervalSec, SWEEP.zeroIntervalSec));
      const sec = zero ? zeroSec : SWEEP.intervalSec - (SWEEP.intervalSec - zeroSec) * tension;
      return sec * 1000;
    };

    const seedPillars = () => {
      pillars = Array.from({ length: 36 }, (_, i) => {
        const roll = hash(i * 11.7 + 1.3);
        const kind: AmbientPillar['kind'] =
          roll < 0.54 ? 'hairline' : roll < 0.82 ? 'bar' : 'diamonds';
        let x = Math.random();
        if (kind !== 'hairline' && x > 0.28 && x < 0.72) {
          x = Math.random() < 0.5 ? Math.random() * 0.25 : 0.75 + Math.random() * 0.25;
        }
        return {
          x,
          y: Math.random(),
          len:
            kind === 'hairline'
              ? 0.22 + Math.random() * 0.52
              : 0.1 + Math.random() * 0.24,
          width:
            kind === 'hairline'
              ? 0.75 + Math.random() * 0.65
              : kind === 'bar'
                ? 2 + Math.random() * 2.8
                : 3 + Math.random() * 2,
          speed: kind === 'hairline' ? 0.012 + Math.random() * 0.025 : 0.022 + Math.random() * 0.036,
          alpha:
            kind === 'hairline'
              ? 0.045 + Math.random() * 0.12
              : kind === 'bar'
                ? 0.22 + Math.random() * 0.36
                : 0.28 + Math.random() * 0.35,
          kind,
          phase: Math.random() * 12,
        };
      });
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const nextW = Math.max(1, Math.round(rect.width || window.innerWidth));
      const nextH = Math.max(1, Math.round(rect.height || window.innerHeight));
      w = nextW;
      h = nextH;
      // phones (touch pointer) render at 1x: far fewer pixels and dissolve columns per frame
      dpr = LOW_POWER ? 1 : Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      snapshot.width = canvas.width;
      snapshot.height = canvas.height;
      glyphCanvas.width = canvas.width;
      glyphCanvas.height = canvas.height;
      smearCanvas.width = canvas.width;
      smearCanvas.height = canvas.height;
      brightCanvas.width = canvas.width;
      brightCanvas.height = canvas.height;

      const activeText = prevText || '00:00:00:00';
      layout = computeLayout(w, h, activeText, dpr);

      if (pillars.length === 0) seedPillars();
    };

    /* -------------------------------------------------------- glyph drawing */

    /* ------------------------------------------------------- cached shading */

    // shadowBlur and gradients are the costly part of every frame, so each shaded shape is
    // painted once into a small canvas and blitted from then on
    const sprites = new Map<string, HTMLCanvasElement>();
    let spriteSize = '';

    const makeSprite = (
      key: string,
      width: number,
      height: number,
      paint: (g: CanvasRenderingContext2D) => void,
    ) => {
      let cv = sprites.get(key);
      if (!cv) {
        cv = document.createElement('canvas');
        cv.width = Math.max(1, Math.ceil(width));
        cv.height = Math.max(1, Math.ceil(height));
        const g = cv.getContext('2d');
        if (g) paint(g);
        sprites.set(key, cv);
      }
      return cv;
    };

    /** Blits a glyph (with its glow) from cache; `paint` draws it at the given CSS-px origin. */
    const blitGlyph = (
      target: CanvasRenderingContext2D,
      key: string,
      x: number,
      y: number,
      dh: number,
      width: number,
      redMode: boolean,
      alpha: number,
      paint: (g: CanvasRenderingContext2D, ox: number, oy: number) => void,
    ) => {
      // only one size and one colour are ever kept, which bounds the cache
      const size = `${dh}@${dpr}${redMode ? 'r' : 'w'}`;
      if (size !== spriteSize) {
        for (const k of sprites.keys()) if (k.startsWith('g:')) sprites.delete(k);
        spriteSize = size;
      }
      // generous padding: a clipped glow would show up as a visible box
      const pad = Math.ceil(dh * 1.05 * dpr) / dpr;
      const cv = makeSprite(`g:${key}`, (width + pad * 2) * dpr, (dh + pad * 2) * dpr, (g) => {
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        paint(g, pad, pad);
      });
      target.globalAlpha = alpha;
      target.drawImage(cv, x - pad, y - pad, cv.width / dpr, cv.height / dpr);
      target.globalAlpha = 1;
    };

    /** 1px-wide vertical strip with the given [offset, alpha] stops, stretched where needed. */
    const fadeStrip = (ink: string, name: string, stops: [number, number][]) =>
      makeSprite(`f:${name}:${ink}`, 1, 128, (g) => {
        const grad = g.createLinearGradient(0, 0, 0, 128);
        for (const [at, a] of stops) grad.addColorStop(at, `rgba(${ink},${a})`);
        g.fillStyle = grad;
        g.fillRect(0, 0, 1, 128);
      });

    const starGlow = (ink: string) =>
      makeSprite(`s:${ink}`, 128, 128, (g) => {
        const grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        grad.addColorStop(0, `rgba(${ink},0.5)`);
        grad.addColorStop(0.42, `rgba(${ink},0.14)`);
        grad.addColorStop(1, `rgba(${ink},0)`);
        g.fillStyle = grad;
        g.fillRect(0, 0, 128, 128);
      });

    const paintDigit = (
      target: CanvasRenderingContext2D,
      ch: string,
      x: number,
      y: number,
      dh: number,
      redMode: boolean,
      alpha = 1,
      dimSkeleton = true,
      inverted = false,
    ) => {
      // zoom cuts draw scaled up (and inverted): keep those live so they stay sharp
      if (inverted || target.getTransform().a !== dpr) {
        shadeDigit(target, ch, x, y, dh, redMode, alpha, dimSkeleton, inverted);
        return;
      }
      if (alpha <= 0.01) return;
      const key = `${ch}${redMode ? 'r' : 'w'}${dimSkeleton ? 'd' : ''}`;
      blitGlyph(target, key, x, y, dh, dh * CELL.digit, redMode, alpha, (g, ox, oy) =>
        shadeDigit(g, ch, ox, oy, dh, redMode, 1, dimSkeleton, false),
      );
    };

    const shadeDigit = (
      target: CanvasRenderingContext2D,
      ch: string,
      x: number,
      y: number,
      dh: number,
      redMode: boolean,
      alpha = 1,
      dimSkeleton = true,
      inverted = false,
    ) => {
      const s = dh / GLYPH_H;
      const halo = redMode
        ? 'rgba(255,44,32,0.68)'
        : inverted
          ? 'rgba(20,24,36,0.22)'
          : 'rgba(216,234,255,0.52)';
      const glow = redMode
        ? 'rgba(255,36,24,0.82)'
        : inverted
          ? 'rgba(18,22,32,0.25)'
          : 'rgba(220,238,255,0.65)';
      const dim = redMode
        ? 'rgba(255,70,56,0.085)'
        : inverted
          ? 'rgba(20,24,34,0.06)'
          : 'rgba(186,206,232,0.048)';

      target.save();
      target.translate(x, y);
      target.scale(s, s);

      if (dimSkeleton) {
        target.shadowBlur = 0;
        target.globalAlpha = alpha;
        target.fillStyle = dim;
        for (const seg of ALL_SEGMENTS) fillPolygon(target, SEGMENT_POLYGONS[seg]);
      }

      const lit = litSegments(ch);
      if (lit.length === 0) {
        target.restore();
        return;
      }

      target.globalAlpha = (redMode ? 0.48 : 0.36) * alpha;
      target.shadowColor = halo;
      target.shadowBlur = dh * (redMode ? 0.58 : 0.44) * dpr;
      target.fillStyle = halo;
      for (const seg of lit) fillPolygon(target, SEGMENT_POLYGONS[seg]);
      const edgeGrad = target.createLinearGradient(0, 0, 0, GLYPH_H);
      if (inverted) {
        edgeGrad.addColorStop(0, '#141821');
        edgeGrad.addColorStop(1, '#252b38');
      } else if (redMode) {
        edgeGrad.addColorStop(0, '#ff8e7a');
        edgeGrad.addColorStop(0.45, '#f2241b');
        edgeGrad.addColorStop(1, '#980d08');
      } else {
        edgeGrad.addColorStop(0, '#ffffff');
        edgeGrad.addColorStop(0.5, '#f2f7ff');
        edgeGrad.addColorStop(1, '#cfddf0');
      }

      target.globalAlpha = alpha;
      target.shadowColor = glow;
      target.shadowBlur = dh * (redMode ? 0.24 : 0.16) * dpr;
      target.fillStyle = edgeGrad;
      for (const seg of lit) fillPolygon(target, SEGMENT_POLYGONS[seg]);

      target.shadowBlur = 0;
      target.globalAlpha = (inverted ? 0.25 : 0.46) * alpha;
      target.fillStyle = inverted ? '#d9dfe8' : redMode ? '#300605' : '#101521';
      for (const seg of lit) fillPolygon(target, SEGMENT_GROOVE[seg]);

      target.globalAlpha = alpha;
      target.fillStyle = edgeGrad;
      for (const seg of lit) fillPolygon(target, SEGMENT_CORE[seg]);

      const pat = target.createPattern(dotPatternSrc, 'repeat');
      if (pat) {
        target.save();
        target.globalAlpha = (inverted ? 0.22 : 0.32) * alpha;
        target.globalCompositeOperation = inverted ? 'source-over' : 'multiply';
        target.fillStyle = pat;
        for (const seg of lit) fillPolygon(target, SEGMENT_CORE[seg]);
        target.restore();
      }

      target.restore();
      target.shadowBlur = 0;
      target.globalAlpha = 1;
    };

    const paintColon = (
      target: CanvasRenderingContext2D,
      x: number,
      y: number,
      dh: number,
      redMode: boolean,
      alpha: number,
      inverted = false,
    ) => {
      if (inverted || target.getTransform().a !== dpr) {
        shadeColon(target, x, y, dh, redMode, alpha, inverted);
        return;
      }
      if (alpha <= 0.01) return;
      blitGlyph(target, `:${redMode ? 'r' : 'w'}`, x, y, dh, dh * CELL.colon, redMode, alpha, (g, ox, oy) =>
        shadeColon(g, ox, oy, dh, redMode, 1, false),
      );
    };

    const shadeColon = (
      target: CanvasRenderingContext2D,
      x: number,
      y: number,
      dh: number,
      redMode: boolean,
      alpha: number,
      inverted = false,
    ) => {
      if (alpha <= 0.01) return;
      const s = dh / GLYPH_H;
      const { cols, rows, width, height } = COLON_MATRIX;
      const cellW = width / cols;
      const cellH = height / rows;
      const dotW = cellW * 0.72;
      const dotH = cellH * 0.72;

      target.save();
      target.translate(x, y);
      target.scale(s, s);
      target.globalAlpha = alpha;
      target.shadowColor = redMode
        ? 'rgba(255,48,36,0.75)'
        : inverted
          ? 'rgba(20,24,36,0.25)'
          : 'rgba(216,236,255,0.65)';
      target.shadowBlur = dh * 0.16 * dpr;
      target.fillStyle = inverted ? '#1b202b' : redMode ? '#ff3c2e' : '#edf4ff';

      const cxLocal = (CELL.colon * GLYPH_H) / 2;
      for (const [, dy] of COLON_DOTS) {
        const bx = cxLocal - width / 2;
        const by = dy - height / 2;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            target.fillRect(bx + c * cellW, by + r * cellH, dotW, dotH);
          }
        }
      }
      target.restore();
      target.shadowBlur = 0;
      target.globalAlpha = 1;
    };

    /* -------------------------------------------------------- ruler & pillars */

    /**
     * 2.5D backdrop: a starfield with real depth (x/z projection).
     * The vanishing point shifts with the camera.
     */
    const drawDepth = (now: number, redMode: boolean) => {
      const ink = redMode ? '255,96,82' : '170,196,255';
      const vx = w / 2 - camX * w * 0.045;
      const vy = h * 0.56 - camY * h * 0.035;
      const t = reducedRef.current ? 0 : now * 0.001;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';

      // stars flying out of the distance
      const focal = Math.max(w, h) * 0.5;
      for (let i = 0; i < 70; i++) {
        const z = 1 - ((hash(i * 3.17) + t * (0.035 + 0.03 * hash(i * 9.3))) % 1);
        const depth = 0.12 + z * 0.88;
        const x = vx + ((hash(i * 12.9) - 0.5) * focal * 0.9) / depth;
        const y = vy - h * 0.06 + ((hash(i * 78.2) - 0.5) * focal * 0.65) / depth;
        if (x < 0 || x > w || y < 0 || y > h) continue;
        const size = 0.5 + (1 - z) * 2;
        ctx.fillStyle = `rgba(${ink},${((1 - z) * 0.7 * Math.min(1, z * 8)).toFixed(3)})`;
        ctx.fillRect(x, y, size, size);
      }
      ctx.restore();
    };

    const drawRuler = (now: number, redMode: boolean) => {
      const { cx, cy, rulerW, totalW, dh } = layout;
      const half = rulerW / 2;
      const ink = redMode ? '255,86,70' : '226,238,255';
      const innerX = totalW / 2 + dh * 0.56;
      const outerX = half * 0.96;
      const midX = innerX + (outerX - innerX) * 0.52;
      const breathe = 0.86 + 0.14 * Math.sin(now * 0.0014);

      const leftGrad = ctx.createLinearGradient(cx - half, 0, cx + half, 0);
      leftGrad.addColorStop(0, `rgba(${ink},0)`);
      leftGrad.addColorStop(0.04, `rgba(${ink},0.48)`);
      leftGrad.addColorStop(clamp(0.5 - innerX / rulerW, 0.08, 0.48), `rgba(255,255,255,0.72)`);
      leftGrad.addColorStop(clamp(0.5 - (totalW * 0.45) / rulerW, 0.1, 0.49), `rgba(${ink},0.12)`);
      leftGrad.addColorStop(clamp(0.5 + (totalW * 0.45) / rulerW, 0.51, 0.9), `rgba(${ink},0.12)`);
      leftGrad.addColorStop(clamp(0.5 + innerX / rulerW, 0.52, 0.92), `rgba(255,255,255,0.72)`);
      leftGrad.addColorStop(0.96, `rgba(${ink},0.48)`);
      leftGrad.addColorStop(1, `rgba(${ink},0)`);
      ctx.fillStyle = leftGrad;
      ctx.fillRect(cx - half, cy - 0.5, rulerW, 1);

      const wingLen = Math.max(20, outerX - innerX);
      const step = 2.6;
      for (let d = 0; d <= wingLen; d += step) {
        const u = d / wingLen;
        const env = Math.sin(Math.min(1, u * 1.45) * Math.PI * 0.5) * Math.pow(1 - u, 1.35);
        const wave =
          0.35 +
          0.65 *
            Math.abs(
              Math.sin(d * 0.19 + now * 0.0022) * 0.55 +
                Math.cos(d * 0.47 - now * 0.0018) * 0.45,
            );
        const n = hash(Math.round(d / step) * 9.17 + 1.4);
        const spikeH = (2.2 + n * 21 + wave * 16) * env * (dh / 72) * (redMode ? 1.2 : 1);
        const a = (0.16 + env * 0.54) * breathe;

        ctx.fillStyle = `rgba(${ink},${a.toFixed(3)})`;
        ctx.fillRect(cx - innerX - d, cy - spikeH, 1, spikeH * 2);
        ctx.fillRect(cx + innerX + d, cy - spikeH, 1, spikeH * 2);

        if (Math.round(d / step) % 9 === 0 && n > 0.35) {
          ctx.fillStyle = `rgba(255,255,255,${(0.42 * breathe).toFixed(3)})`;
          ctx.fillRect(cx - innerX - d - 1, cy - 1, 2, 2);
          ctx.fillRect(cx + innerX + d - 1, cy - 1, 2, 2);
        }
      }

      const stars: [number, number][] = [
        [-innerX, dh * 0.25],
        [innerX, dh * 0.25],
        [-midX, dh * 0.15],
        [midX, dh * 0.15],
        [-outerX, dh * 0.21],
        [outerX, dh * 0.21],
      ];

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const [dx, baseR] of stars) {
        const x = cx + dx;
        const r = baseR * (0.9 + 0.1 * Math.sin(now * 0.0018 + dx * 0.03));
        ctx.drawImage(starGlow(ink), x - r * 2.8, cy - r * 2.8, r * 5.6, r * 5.6);

        ctx.fillStyle = 'rgba(255,255,255,0.95)';
        starPath(ctx, x, cy, r, r, r, 0.1);
        ctx.fill();
      }
      ctx.restore();
    };

    const drawPillarsAndSpectrum = (dt: number, now: number, tension: number, redMode: boolean) => {
      const ink = redMode ? '255,96,82' : '226,240,255';
      const boost = redMode ? 1.9 : 0.75 + tension * 0.9;

      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (const p of pillars) {
        p.y -= p.speed * (redMode ? 1.8 : 1) * dt;
        if (p.y + p.len < -0.08) {
          p.y = 1.06;
          p.x = Math.random();
          if (p.kind !== 'hairline' && p.x > 0.28 && p.x < 0.72) {
            p.x = Math.random() < 0.5 ? Math.random() * 0.25 : 0.75 + Math.random() * 0.25;
          }
        }

        const x = p.x * w;
        const y = p.y * h;
        const len = p.len * h;
        const flick = 0.78 + 0.22 * Math.sin(now * 0.002 + p.phase);
        const a = clamp(p.alpha * flick * (p.kind === 'hairline' ? (redMode ? 1.4 : 1) : boost), 0, 0.92);

        if (p.kind === 'diamonds') {
          const step = p.width * 2.1;
          const r = p.width * 0.62;
          for (let d = 0; d < len; d += step) {
            const fade = Math.sin(Math.PI * clamp(d / len, 0, 1));
            ctx.fillStyle = `rgba(${ink},${(a * fade).toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(x, y + d - r);
            ctx.lineTo(x + r, y + d);
            ctx.lineTo(x, y + d + r);
            ctx.lineTo(x - r, y + d);
            ctx.closePath();
            ctx.fill();
          }
        } else if (p.kind === 'bar') {
          const strip = fadeStrip(ink, 'bar', [[0, 0], [0.28, 0.14], [0.5, 0.22], [0.74, 0.12], [1, 0]]);
          ctx.globalAlpha = a;
          ctx.drawImage(strip, x - 1, y, p.width + 2.5, len);
          ctx.globalAlpha = 1;
        } else {
          ctx.globalAlpha = a;
          ctx.drawImage(fadeStrip(ink, 'line', [[0, 0], [0.5, 1], [1, 0]]), x, y, p.width, len);
          ctx.globalAlpha = 1;
        }
      }

      const specStrength = redMode ? 0.92 : Math.max(0, (tension - 0.35) / 0.65);
      if (specStrength > 0.02) {
        const cols = Math.min(200, Math.round(w / 7));
        const maxH = h * (redMode ? 0.22 : 0.05 + specStrength * 0.11);
        for (let i = 0; i < cols; i++) {
          const sx = (i / cols) * w + hash(i * 4.1) * 4;
          const n = hash(i * 17.3 + Math.floor(now * (redMode ? 0.024 : 0.014)));
          const sh = maxH * (0.25 + n * 0.95);
          const col = redMode
            ? i % 4 === 0
              ? '255,205,180'
              : '255,58,48'
            : i % 5 === 0
              ? '255,190,145'
              : i % 3 === 0
                ? '135,205,255'
                : '185,220,255';
          ctx.globalAlpha = clamp(0.32 * specStrength * n, 0, 1);
          ctx.drawImage(fadeStrip(col, 'spec', [[0, 0], [1, 1]]), sx, h - sh, redMode ? 1.8 : 1.5, sh);
        }
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    };

    /* -------------------------------------------------- timer + transitions */

    const drawDigitSliceGlitch = (
      target: CanvasRenderingContext2D,
      slotIdx: number,
      tr: SlotTransition,
      redMode: boolean,
      inverted = false,
    ) => {
      const slot = layout.slots[slotIdx];
      if (!slot) return;
      const p = clamp(tr.elapsed / tr.duration, 0, 1);
      const { dh } = layout;
      const sx = slot.x;
      const sy = layout.originY;

      if (p < 0.45) {
        const oldAlpha = 1 - p / 0.45;
        paintDigit(target, tr.prev, sx, sy, dh, redMode, oldAlpha * 0.85, true, inverted);
      }
      if (p > 0.25) {
        const newAlpha = clamp((p - 0.25) / 0.5, 0, 1);
        paintDigit(target, tr.next, sx, sy, dh, redMode, newAlpha, p > 0.72, inverted);
      }

      const sliceStrength = Math.sin(Math.PI * p);
      if (sliceStrength <= 0.03) return;

      const ink = inverted ? '25,30,42' : redMode ? '255,170,155' : '255,255,255';
      const tint = inverted ? '60,70,90' : redMode ? '255,72,58' : '185,220,255';
      const frameTick = Math.floor(tr.elapsed * 38);
      const barCount = 9;

      target.save();
      target.globalCompositeOperation = inverted ? 'source-over' : 'lighter';
      for (let i = 0; i < barCount; i++) {
        const rx = hash(i * 11.7 + tr.seed + frameTick * 3.1);
        const bw = 1.2 + Math.pow(hash(i * 5.3 + frameTick), 1.8) * (slot.w * 0.18);
        const bx = sx - slot.w * 0.08 + rx * (slot.w * 1.12);
        const upExt = dh * (0.18 + hash(i * 7.9 + frameTick * 1.7) * 1.15) * sliceStrength;
        const dnExt = dh * (0.08 + hash(i * 13.3 + frameTick * 2.3) * 0.65) * sliceStrength;
        const topY = sy - upExt;
        const botY = sy + dh + dnExt;
        const barH = botY - topY;
        const a = (0.35 + hash(i * 19.1 + frameTick) * 0.58) * sliceStrength;

        const grad = target.createLinearGradient(0, topY, 0, botY);
        grad.addColorStop(0, `rgba(${tint},0)`);
        grad.addColorStop(0.22, `rgba(${tint},${(a * 0.65).toFixed(3)})`);
        grad.addColorStop(0.5, `rgba(${ink},${a.toFixed(3)})`);
        grad.addColorStop(0.82, `rgba(${tint},${(a * 0.6).toFixed(3)})`);
        grad.addColorStop(1, `rgba(${tint},0)`);
        target.fillStyle = grad;
        target.fillRect(bx, topY, bw, barH);
      }

      for (let j = 0; j < 8; j++) {
        const px = sx + hash(j * 17.3 + frameTick * 5.7) * slot.w;
        const py = sy - dh * 0.2 + hash(j * 23.7 + frameTick * 2.9) * dh * 1.35;
        const ph = 4 + hash(j * 3.9 + frameTick) * (dh * 0.32);
        target.fillStyle = `rgba(${ink},${(0.45 * sliceStrength).toFixed(3)})`;
        target.fillRect(px, py, 1.6, ph);
      }
      target.restore();
    };

    /**
     * Pixel-smear dissolve: every thin column of a digit's top edge is sampled from the real
     * glyph pixels and stretched upward, so the number itself melts into vertical streaks
     * (dense ragged band right above the digit, sparse long hairlines further up).
     * Works in device pixels on `smearCanvas`.
     */
    let brightKey = '';
    const paintBrightSource = (text: string, redMode: boolean) => {
      if (!brightCtx) return false;
      const { originX, originY, dh, slots } = layout;
      const key = `${text}${redMode}${originX},${originY},${dh},${brightCanvas.width}x${brightCanvas.height}`;
      if (key === brightKey) return true;
      brightKey = key;
      const s = dh / GLYPH_H;
      brightCtx.setTransform(1, 0, 0, 1, 0, 0);
      brightCtx.clearRect(0, 0, brightCanvas.width, brightCanvas.height);
      for (let i = 0; i < text.length; i++) {
        const slot = slots[i];
        if (!slot || slot.isColon || text[i] === ':') continue;
        brightCtx.setTransform(dpr * s, 0, 0, dpr * s, slot.x * dpr, originY * dpr);
        const grad = brightCtx.createLinearGradient(0, 0, 0, GLYPH_H);
        grad.addColorStop(0, redMode ? '#ffb2a2' : '#ffffff');
        grad.addColorStop(1, redMode ? '#ff4a36' : '#e4eefc');
        brightCtx.fillStyle = grad;
        for (const seg of litSegments(text[i])) fillPolygon(brightCtx, SEGMENT_POLYGONS[seg]);
      }
      brightCtx.setTransform(1, 0, 0, 1, 0, 0);
      return true;
    };

    /**
     * For each device-pixel column of a digit, the row (relative to the digit top) where its
     * first lit pixel starts, or -1 if the column has no lit pixel. Rasterised once per glyph
     * and size, so the dissolve can start exactly where each column of the real digit begins.
     */
    const columnTopCache = new Map<string, { tops: Int16Array; runs: Int16Array }>();
    let columnTopKey = '';
    const columnTops = (ch: string): { tops: Int16Array; runs: Int16Array } | null => {
      const { dh, slots } = layout;
      const slot = slots.find((sl) => !sl.isColon);
      if (!slot) return null;
      const cw = Math.ceil(slot.w * dpr) + 2;
      const chH = Math.ceil(dh * dpr) + 2;
      const key = `${cw}x${chH}`;
      if (key !== columnTopKey) {
        columnTopCache.clear();
        columnTopKey = key;
      }
      const hit = columnTopCache.get(ch);
      if (hit) return hit;
      const cv = document.createElement('canvas');
      cv.width = cw;
      cv.height = chH;
      const g = cv.getContext('2d', { willReadFrequently: true });
      if (!g) return null;
      const s = (dh / GLYPH_H) * dpr;
      g.setTransform(s, 0, 0, s, 0, 0);
      g.fillStyle = '#fff';
      for (const seg of litSegments(ch)) fillPolygon(g, SEGMENT_POLYGONS[seg]);
      const data = g.getImageData(0, 0, cw, chH).data;
      const tops = new Int16Array(cw).fill(-1);
      // length of the first lit run (e.g. the thickness of a top bar, or a whole vertical bar)
      const runs = new Int16Array(cw);
      for (let x = 0; x < cw; x++) {
        let y = 0;
        while (y < chH && data[(y * cw + x) * 4 + 3] <= 140) y++;
        if (y >= chH) continue;
        tops[x] = y;
        let e = y;
        while (e < chH && data[(e * cw + x) * 4 + 3] > 140) e++;
        runs[x] = e - y;
      }
      const entry = { tops, runs };
      columnTopCache.set(ch, entry);
      return entry;
    };

    /** Device-pixel rectangle holding the timer, its glow and everything that floats off it. */
    const timerBand = () => {
      const { originX, originY, totalW, dh } = layout;
      const x = Math.max(0, Math.floor((originX - dh * 1.2) * dpr));
      const y = Math.max(0, Math.floor((originY - dh * 2.7) * dpr));
      const right = Math.min(glyphCanvas.width, Math.ceil((originX + totalW + dh * 1.2) * dpr));
      const bottom = Math.min(glyphCanvas.height, Math.ceil((originY + dh * 2.1) * dpr));
      return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
    };

    const smearGlyphUpward = (now: number, dissolve: number, text: string, redMode: boolean) => {
      if (!smearCtx || !paintBrightSource(text, redMode)) return false;
      const { originY, dh, slots } = layout;
      const area = timerBand();
      smearCtx.setTransform(1, 0, 0, 1, 0, 0);
      smearCtx.globalCompositeOperation = 'source-over';
      smearCtx.globalAlpha = 1;
      smearCtx.clearRect(area.x, area.y, area.w, area.h);

      const top = originY * dpr;
      const digitH = dh * dpr;
      const maxLen = digitH * (0.55 + dissolve * 0.95);
      const band = digitH * (0.12 + dissolve * 0.1);
      // how deep the melt line cuts into the digit (it is the digit's own pixels that melt)
      const meltMax = digitH * (0.1 + dissolve * 0.1);
      const fiberSrcH = Math.max(2, Math.round(digitH * 0.12));
      const t = now * 0.001;
      const slow = Math.floor(now / 140);
      const fast = Math.floor(now / 55);

      if (glyphCtx) {
        glyphCtx.save();
        glyphCtx.setTransform(1, 0, 0, 1, 0, 0);
        glyphCtx.fillStyle = '#000';
      }

      for (let sIdx = 0; sIdx < slots.length; sIdx++) {
        const slot = slots[sIdx];
        if (slot.isColon || text[sIdx] === ':') continue;
        const prof = columnTops(text[sIdx]);
        if (!prof) continue;
        const { tops, runs } = prof;
        const x0 = Math.floor(slot.x * dpr);
        const x1 = Math.ceil((slot.x + slot.w) * dpr);
        for (let x = x0, c = 0; x < x1; x++, c++) {
          const ct = tops[c] ?? -1;
          // only columns whose lit pixels reach the upper part of the digit melt
          if (ct < 0 || ct > digitH * 0.3) continue;
          const colTop = top + ct;
          const base = hash(c * 12.97 + sIdx * 77.13);
          const jitter = hash(c * 3.71 + sIdx * 19.3 + fast * 0.618);
          // ragged melt line: neighbouring columns share a slow wave + per-column grain
          const wave = 0.5 + 0.5 * Math.sin(c * 0.21 + sIdx * 2.7 + now * 0.0011);
          const grain = hash(c * 7.77 + sIdx * 3.1 + slow * 0.211);
          let depth = meltMax * (0.25 + 0.45 * wave + 0.3 * grain);
          // a thin top bar melts through its whole thickness, so no groove/edge is left as a seam
          const run = runs[c];
          if (run <= meltMax * 1.4) depth = run + 1;
          const melt = colTop + depth;
          const srcY = colTop;
          const srcH = melt - srcY;
          if (srcH < 1) continue;

          // (a) fray: the column above the melt line is lifted/stretched only a little,
          //     bottom welded to the melt line -> the segment stays in place but tears upward
          const fray = srcH * (0.25 + 0.75 * jitter) * (0.6 + 0.5 * dissolve);
          const frayTop = srcY - fray;
          smearCtx.globalAlpha = 1;
          smearCtx.drawImage(brightCanvas, x, srcY, 1, srcH, x, frayTop, 1, melt - frayTop);

          // (b) fibre: the topmost lit rows keep streaming up from the end of the fray
          // never sample past the lit run, or the stretched strip would start with a hole
          const srcRows = Math.max(1, Math.min(fiberSrcH, runs[c]));
          // only about one column in three trails a fibre, so the pieces stay readable
          if (base > 0.66) {
            let len = band * (0.2 + 0.8 * jitter);
            if (base > 0.9) len += maxLen * (0.45 + 0.55 * jitter);
            smearCtx.globalAlpha = 0.32 + 0.32 * hash(c * 5.3 + fast * 0.29);
            smearCtx.drawImage(brightCanvas, x, colTop, 1, srcRows, x, frayTop - len, 1, len);
          }

          // 2) ...and removed from the digit itself (it has become the streak)
          if (glyphCtx) {
            glyphCtx.globalCompositeOperation = 'destination-out';
            glyphCtx.fillRect(x, srcY - 1, 1, srcH + 1);
          }
        }
      }
      // Dissolve proper: the upper part of every digit is a grid of grains. A grain that lets go
      // leaves its hole in the digit, and that same grain lifts off, speeds up, thins into a
      // thread and fades. Stateless: each grain's age comes from `now`.
      const grain = Math.max(2, Math.round(digitH * 0.028));
      const zone = digitH * (0.2 + dissolve * 0.16);
      const ink = redMode ? '255,168,150' : '244,248,255';
      smearCtx.fillStyle = `rgb(${ink})`;

      for (let sIdx = 0; sIdx < slots.length; sIdx++) {
        const slot = slots[sIdx];
        if (slot.isColon || text[sIdx] === ':') continue;
        const prof = columnTops(text[sIdx]);
        if (!prof) continue;
        const x0 = Math.floor(slot.x * dpr);
        for (let c = 0, gx = 0; c < prof.tops.length; c += grain, gx++) {
          const ct = prof.tops[c] ?? -1;
          if (ct < 0 || ct > digitH * 0.3) continue;
          const depthMax = Math.min(zone, prof.runs[c]);
          for (let d = 0, gy = 0; d < depthMax; d += grain, gy++) {
            const seed = sIdx * 913.1 + gx * 37.7 + gy * 5.9;
            const clock = t * (0.42 + 0.3 * hash(seed)) + hash(seed + 7.7);
            const life = Math.floor(clock);
            const age = clock - life;
            const near = 1 - d / zone; // grains at the very top let go most often
            if (hash(seed + life * 13.3) > Math.pow(near, 1.35) * (0.68 + dissolve * 0.3)) continue;

            const ox = x0 + c;
            const oy = top + ct + d;
            if (glyphCtx) {
              // the hole heals only after the grain is long gone
              glyphCtx.globalAlpha = age < 0.7 ? 1 : (1 - age) / 0.3;
              glyphCtx.fillRect(ox, oy, grain, grain);
            }

            const speed = 0.65 + 0.7 * hash(seed + life * 3.1);
            const lift = digitH * (0.25 * age + (1.25 + dissolve * 0.9) * age * age) * speed;
            const drift = Math.sin(age * 4 + seed) * grain * 1.4 * age;
            const gw = Math.max(1, grain * (1 - age * 0.7));
            const gh = grain * (1 + age * 1.5);
            const fadeOut = Math.pow(1 - age, 0.95);
            const gxPos = ox + drift + (grain - gw) / 2;
            smearCtx.globalAlpha = fadeOut;
            smearCtx.fillRect(gxPos, oy - lift, gw, gh);
            // about one grain in two drags a long thread; it can never reach below its own hole
            const long = hash(seed + life * 8.9);
            if (long > 0.5) {
              const tail = Math.min(lift, digitH * (0.35 + 1.1 * (long - 0.5)));
              const thin = Math.max(1, gw * 0.55);
              const tx = gxPos + (gw - thin) / 2;
              smearCtx.globalAlpha = fadeOut * 0.55;
              smearCtx.fillRect(tx, oy - lift + gh, thin, tail * 0.5);
              smearCtx.globalAlpha = fadeOut * 0.25;
              smearCtx.fillRect(tx, oy - lift + gh + tail * 0.5, thin, tail * 0.5);
            }
          }
        }
      }
      if (glyphCtx) glyphCtx.restore();

      // Fade only ABOVE the digit's top edge: inside the digit the streak stays fully opaque,
      // so there is no seam between the remaining number and its melting part.
      smearCtx.globalAlpha = 1;
      smearCtx.globalCompositeOperation = 'destination-in';
      const fade = smearCtx.createLinearGradient(0, top, 0, top - digitH * 2.4);
      fade.addColorStop(0, 'rgba(0,0,0,1)');
      fade.addColorStop(0.3, 'rgba(0,0,0,0.8)');
      fade.addColorStop(0.65, 'rgba(0,0,0,0.45)');
      fade.addColorStop(1, 'rgba(0,0,0,0)');
      smearCtx.fillStyle = fade;
      // NB: destination-in also clears pixels OUTSIDE the filled rect, so fill the whole band
      // (clipped, so the rest of the canvas is never touched); below `top` the gradient clamps
      // to its first stop (alpha 1) and keeps the fray intact.
      smearCtx.save();
      smearCtx.beginPath();
      smearCtx.rect(area.x, area.y, area.w, area.h);
      smearCtx.clip();
      smearCtx.fillRect(area.x, area.y, area.w, area.h);
      smearCtx.restore();

      smearCtx.globalCompositeOperation = 'source-over';
      return true;
    };

    const drawTimer = (
      displayText: string,
      dt: number,
      dissolve: number,
      redMode: boolean,
      inverted = false,
      forceNoTransitions = false,
      erodeDigits = true,
    ) => {
      if (displayText.length !== prevText.length || layout.slots.length !== displayText.length) {
        layout = computeLayout(w, h, displayText, dpr);
        transitions = new Array(displayText.length).fill(null);
        prevText = displayText;
      }

      if (!forceNoTransitions && displayText !== prevText) {
        const len = displayText.length;
        const curRemMs = remainingMs();
        const curZero = curRemMs <= 0;
        const curStage = resolveBgmStageId(curRemMs, curZero);
        const tension = tensionLevel(curRemMs);
        let changedDay = false;
        let changedHour = false;
        let hasSlice = false;
        for (let i = 0; i < len; i++) {
          const pCh = prevText[i];
          const nCh = displayText[i];
          if (pCh !== nCh && nCh !== ':' && pCh !== ':') {
            // Explicit slot tiering in DD:HH:MM:SS (day rollovers vs hour rollovers vs minutes/seconds)
            const isDaySlot = i < len - 9;
            const isHourSlot = i >= len - 8 && i < len - 6;
            if (isDaySlot) changedDay = true;
            else if (isHourSlot) changedHour = true;

            const isHourOrHigher = isDaySlot || isHourSlot;
            const useSlice =
              !reducedRef.current &&
              (isHourOrHigher || Math.random() < 0.045 + tension * 0.24);
            transitions[i] = {
              prev: pCh,
              next: nCh,
              elapsed: 0,
              duration: isDaySlot ? 0.48 : isHourSlot ? 0.42 : useSlice ? 0.36 : 0.22,
              mode: useSlice ? 'slice' : 'fade',
              seed: Math.random() * 500,
            };
            if (useSlice && !reducedRef.current) {
              hasSlice = true;
            }
          }
        }
        if (revealedRef.current && !reducedRef.current && !climax.active && displayText !== '00:00:00:00') {
          const nowMs = performance.now();
          const isStageTransition = changedDay && curStage !== lastDayStageId;
          if (changedDay && (nowMs >= nextDaySfxAt || (TIME_SCALE === 1 && isStageTransition))) {
            if (isStageTransition) lastDayStageId = curStage;
            sfx.playDayRollover(tension, isStageTransition);
            nextDaySfxAt = nowMs + (TIME_SCALE > 1 ? 2400 : 800);
            nextHourSfxAt = nowMs + (TIME_SCALE > 1 ? 950 : 800);
            if (!revealRef.current.active && !screenGlitch) {
              revealRef.current = { active: true, elapsed: 0, duration: 1.05, intensity: 0.82 };
              nextSweepAt = nowMs + sweepIntervalMs(tension, false);
            }
          } else if (changedHour && !changedDay && nowMs >= nextHourSfxAt) {
            sfx.playHourRollover(tension);
            nextHourSfxAt = nowMs + (TIME_SCALE > 1 ? 950 : 800);
          } else if (hasSlice && !changedDay && !changedHour && nowMs >= nextSliceSfxAt) {
            sfx.playDigitGlitch(tension);
            nextSliceSfxAt = nowMs + (TIME_SCALE > 1 ? 220 : 80);
          }
        } else if (changedDay || curZero) {
          lastDayStageId = curStage;
        }
        prevText = displayText;
      }

      for (let i = 0; i < transitions.length; i++) {
        const tr = transitions[i];
        if (!tr) continue;
        tr.elapsed += dt;
        if (tr.elapsed >= tr.duration) transitions[i] = null;
      }

      if (colonPulse > 0) {
        colonPulse = Math.max(0, colonPulse - dt / 0.36);
      }
      const colonAlpha =
        reducedRef.current || colonPulse <= 0
          ? 1
          : 1 - 0.86 * Math.sin(Math.PI * colonPulse);

      const useLayer = Boolean(
        erodeDigits && glyphCtx && dissolve > 0.04 && !reducedRef.current && !inverted,
      );
      const drawTarget = useLayer && glyphCtx ? glyphCtx : ctx;
      if (useLayer && glyphCtx) {
        const area = timerBand();
        glyphCtx.setTransform(1, 0, 0, 1, 0, 0);
        glyphCtx.clearRect(area.x, area.y, area.w, area.h);
        glyphCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      for (let i = 0; i < displayText.length; i++) {
        const ch = displayText[i];
        const slot = layout.slots[i];
        if (!slot) continue;

        if (ch === ':') {
          paintColon(drawTarget, slot.x, layout.originY, layout.dh, redMode, colonAlpha, inverted);
          continue;
        }

        const tr = forceNoTransitions ? null : transitions[i];
        if (!tr) {
          paintDigit(drawTarget, ch, slot.x, layout.originY, layout.dh, redMode, 1, true, inverted);
          continue;
        }

        if (tr.mode === 'slice') {
          drawDigitSliceGlitch(drawTarget, i, tr, redMode, inverted);
        } else {
          const p = clamp(tr.elapsed / tr.duration, 0, 1);
          paintDigit(drawTarget, tr.prev, slot.x, layout.originY, layout.dh, redMode, 1 - p, true, inverted);
          paintDigit(drawTarget, tr.next, slot.x, layout.originY, layout.dh, redMode, p, false, inverted);
        }
      }

      if (useLayer && glyphCtx) {
        const nowMs = performance.now();
        const hasSmear = smearGlyphUpward(nowMs, dissolve, displayText, redMode);
        const area = timerBand();
        const blit = (src: HTMLCanvasElement) =>
          ctx.drawImage(src, area.x, area.y, area.w, area.h, area.x / dpr, area.y / dpr, area.w / dpr, area.h / dpr);
        blit(glyphCanvas);
        // melted part of the digits (same pixels, same brightness -> no seam)
        // additive so only the lit pixels melt; the glyph's dark backing plate adds nothing
        if (hasSmear) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          blit(smearCanvas);
          ctx.restore();
        }
      }
    };

    /* -------------------------------------------------- screen glitch pump */

    const triggerScreenGlitch = (heavy: boolean, forcedStyle?: ZoomPunchStyle, zero = false) => {
      if (reducedRef.current) return;
      if (heavy) {
        const useZoom = forcedStyle !== undefined || Math.random() < (zero ? 0.65 : 0.68);
        if (useZoom) {
          const tension = tensionLevel(remainingMs());
          const styles: ZoomPunchStyle[] = zero
            ? ['crimson_zoom', 'invert_zoom', 'star_chaos']
            : tension > 0.5
              ? ['dark_zoom', 'invert_zoom', 'crimson_zoom', 'star_chaos']
              : ['dark_zoom', 'invert_zoom', 'star_chaos'];
          const zoomStyle = forcedStyle ?? styles[(Math.random() * styles.length) | 0];
          // Sub-second millisecond micro-cuts (45ms-80ms); keep 00:00:00:00 locked at zero (no bouncy 42)
          screenGlitch = {
            kind: 'zoom_punch',
            zoomStyle,
            elapsed: 0,
            duration: zoomStyle === 'invert_zoom' ? 0.045 : 0.058 + Math.random() * 0.025,
            seed: Math.random() * 1000,
            zoomScale: 1.9 + Math.random() * 1.1,
            shiftX: (Math.random() - 0.5) * 0.16,
            shiftY: (Math.random() - 0.5) * 0.08,
            overrideText: zero ? (Math.random() < 0.35 ? '88:88:88:88' : '00:00:00:00') : undefined,
          };
          sfx.playScreenGlitch('zoom_punch', true, zero);
        } else {
          screenGlitch = {
            kind: 'flash_cut',
            zoomStyle: 'dark_zoom',
            elapsed: 0,
            duration: 0.048,
            seed: Math.random() * 1000,
            zoomScale: 1,
            shiftX: 0,
            shiftY: 0,
          };
          sfx.playScreenGlitch('flash_cut', true, zero);
        }
      } else {
        const kind: ScreenGlitch['kind'] = Math.random() < 0.55 ? 'barcode' : 'tear';
        screenGlitch = {
          kind,
          zoomStyle: 'dark_zoom',
          elapsed: 0,
          duration: kind === 'barcode' ? 0.1 + Math.random() * 0.07 : 0.075 + Math.random() * 0.055,
          seed: Math.random() * 1000,
          zoomScale: 1,
          shiftX: 0,
          shiftY: 0,
        };
        sfx.playScreenGlitch(kind, false, zero);
      }
    };

    const scheduleGlitches = (now: number, tension: number, zero: boolean, isFirst = false) => {
      const { lightMs, heavyMs } = nextGlitchIntervals(tension, zero);
      nextLightAt = now + (isFirst && tension > 0.2 ? Math.min(lightMs, 4500) : lightMs);
      nextHeavyAt = now + (isFirst && tension > 0.2 ? Math.min(heavyMs, 10000) : heavyMs);
    };

    const renderZoomPunch = (g: ScreenGlitch, text: string, dissolve: number, forceCrimson = false) => {
      const p = clamp(g.elapsed / g.duration, 0, 1);
      const env = Math.sin(Math.PI * p);
      const isInvert = g.zoomStyle === 'invert_zoom';
      const isCrimson = forceCrimson || g.zoomStyle === 'crimson_zoom';
      const isStar = g.zoomStyle === 'star_chaos';

      ctx.save();
      if (isInvert) {
        ctx.fillStyle = '#e8edf5';
        ctx.fillRect(0, 0, w, h);
      } else if (isCrimson) {
        ctx.fillStyle = 'rgba(32,3,6,0.94)';
        ctx.fillRect(0, 0, w, h);
      } else {
        ctx.fillStyle = 'rgba(8,10,16,0.9)';
        ctx.fillRect(0, 0, w, h);
      }

      if (isStar) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = isCrimson ? 'rgba(255,110,95,0.48)' : 'rgba(220,235,255,0.45)';
        starPath(ctx, w * 0.5, h * 0.5, w * 0.24, h * 0.36, h * 0.36, 0.12);
        ctx.fill();
        ctx.restore();
      }

      const zoomText = g.overrideText ?? (isCrimson ? '42:00:00:00' : text);
      ctx.save();
      ctx.translate(w * (0.5 + g.shiftX), h * (0.5 + g.shiftY));
      ctx.scale(g.zoomScale, g.zoomScale);
      ctx.translate(-w * 0.5, -h * 0.5);
      drawTimer(zoomText, 0, dissolve, isCrimson, isInvert, true, false);
      ctx.restore();

      ctx.save();
      ctx.globalCompositeOperation = isInvert ? 'multiply' : 'lighter';
      const bars = 5;
      for (let i = 0; i < bars; i++) {
        const bx = hash(i * 19.7 + g.seed) * w;
        const bw = 6 + hash(i * 7.3 + g.seed) * 34;
        ctx.fillStyle = isInvert
          ? `rgba(40,48,64,${(0.24 * env).toFixed(3)})`
          : isCrimson
            ? `rgba(255,140,140,${(0.32 * env).toFixed(3)})`
            : `rgba(235,244,255,${(0.34 * env).toFixed(3)})`;
        ctx.fillRect(bx, 0, bw, h);
      }
      ctx.restore();

      ctx.globalAlpha = 0.24 * env;
      const pat = ctx.createPattern(halftoneMask, 'repeat');
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.restore();
    };

    const drawRevealSweep = (rev: RevealState, redMode: boolean) => {
      const p = clamp(rev.elapsed / Math.max(0.05, rev.duration), 0, 1);
      const intensity = clamp(rev.intensity ?? 1, 0, 1);
      const cx = layout.cx;
      const cy = layout.cy;
      const ink = redMode ? '255,96,82' : '224,238,255';

      if (p < 0.35 && snapCtx) {
        const q = 1 - p / 0.35;
        snapCtx.setTransform(1, 0, 0, 1, 0, 0);
        snapCtx.clearRect(0, 0, snapshot.width, snapshot.height);
        snapCtx.drawImage(canvas, 0, 0);

        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = 0.72 * intensity * q;
        const amp = intensity > 0.85 ? 34 : 11 * intensity;
        const bands = 18;
        for (let i = 0; i < bands; i++) {
          const y0 = h * 0.35 + (i / bands) * h * 0.3;
          const bh = (h * 0.3) / bands;
          const wave = Math.sin(i * 1.4 + p * 34) * amp * q;
          ctx.drawImage(snapshot, 0, y0 * dpr, snapshot.width, bh * dpr, wave, y0, w, bh);
        }
        ctx.restore();
      }

      const ringRadius = layout.dh * 1.1 + Math.pow(p, 0.74) * Math.min(w, h) * 0.64;
      const ringAlpha = Math.sin(Math.PI * p) * 0.58 * intensity;
      if (ringAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.strokeStyle = `rgba(${ink},${ringAlpha.toFixed(3)})`;
        ctx.lineWidth = (1.8 + (1 - p) * 4.8) * (0.65 + 0.35 * intensity);
        ctx.shadowColor = redMode ? 'rgba(255,68,54,0.85)' : 'rgba(200,225,255,0.85)';
        ctx.shadowBlur = LOW_POWER ? 0 : 18;
        ctx.beginPath();
        ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle trailing echo ring for layered expansion
        if (p > 0.08) {
          ctx.shadowBlur = LOW_POWER ? 0 : 8;
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = `rgba(${ink},${(ringAlpha * 0.42).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(cx, cy, ringRadius * 0.82, 0, Math.PI * 2);
          ctx.stroke();
        }

        ctx.restore();
      }
    };

    /* ----------------------------------------------------------- main loop */

    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      // phones: 30 frames a second is plenty and halves the work (and the heat)
      if (LOW_POWER && now - last < 1000 / 30 - 3) {
        raf = requestAnimationFrame(frame);
        return;
      }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      // camera: follows the pointer, with a slow idle sway so depth is visible without a mouse
      // with a gyroscope the phone's tilt leads and the idle sway only breathes
      const idle = tilt.active ? 0.25 : 1;
      const lookX = tilt.active ? tilt.x * 1.5 : pointerX * 0.75;
      const lookY = tilt.active ? tilt.y * 1.2 : pointerY * 0.6;
      const swayX = reducedRef.current ? 0 : Math.sin(now * 0.00023) * 0.45 * idle + lookX;
      const swayY = reducedRef.current ? 0 : Math.cos(now * 0.00019) * 0.3 * idle + lookY;
      camX += (swayX - camX) * Math.min(1, dt * 2.5);
      camY += (swayY - camY) * Math.min(1, dt * 2.5);
      // every write restyles the whole stage, so phones skip changes too small to see
      const step = LOW_POWER ? 0.02 : 0.001;
      if (Math.abs(camX - shownX) > step || Math.abs(camY - shownY) > step) {
        shownX = camX;
        shownY = camY;
        stageEl?.style.setProperty('--px', camX.toFixed(3));
        stageEl?.style.setProperty('--py', camY.toFixed(3));
      }

      const remaining = remainingMs();
      const zero = remaining <= 0;
      const rawDissolve = reducedRef.current
        ? 0
        : zero
          ? 1
          : (FORCED_DISSOLVE ?? dissolveLevel(remaining));
      const dissolve = Number.isFinite(rawDissolve) ? clamp(rawDissolve, 0, 1) : 0.9;
      const tension = tensionLevel(remaining);

      const isRevealed = revealedRef.current;
      const justRevealed = isRevealed && !wasRevealed;
      wasRevealed = isRevealed;
      if (justRevealed) {
        nextSweepAt = now + sweepIntervalMs(tension, zero);
      }

      if (import.meta.env.DEV && !zero && remaining > 3500 && !climax.active && climax.done) {
        climax.done = false;
      }

      if (isRevealed && wasPositive && zero && !climax.done && !reducedRef.current) {
        climax.active = true;
        climax.elapsed = 0;
        climax.done = true;
        climax.sfxPhase = 1;
        lastChaosStep = -1;
        sfx.playClimaxImpact('burst');
      }
      if (isRevealed) wasPositive = !zero;

      const second = Math.floor(remaining / 1000);
      if (TIME_SCALE > 1) {
        if (!isRevealed || justRevealed) {
          lastSecond = second;
          nextDemoTickAt = now + 450;
        } else if (now >= nextDemoTickAt) {
          lastSecond = second;
          colonPulse = 1;
          nextDemoTickAt = now + Math.max(210, 820 - tension * 610);
          if (!climax.active && !reducedRef.current && !zero) {
            demoParity = !demoParity;
            sfx.playTick(tension, false, demoParity);
          }
        }
      } else if (!isRevealed || lastSecond === -1 || justRevealed) {
        lastSecond = second;
      } else if (second !== lastSecond) {
        lastSecond = second;
        colonPulse = 1;
        if (!climax.active && !reducedRef.current && !zero) {
          sfx.playTick(tension, false, Math.abs(second) % 2 === 1);
        }
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Snappy ~4.6s 3:12 - 3:20 climax sequence with millisecond (~50ms) micro-cuts (no slow bouncy 42)
      if (climax.active) {
        climax.elapsed += dt;
        const ce = climax.elapsed;
        drawPillarsAndSpectrum(dt, now, 1, ce > 4.0);

        if (ce < 1.45) {
          if (ce >= 0.43 && climax.sfxPhase < 2) {
            climax.sfxPhase = 2;
            sfx.playClimaxImpact('shatter');
          }
          drawPrismaticBurst(ctx, w, h, ce / 1.45);
        } else if (ce < 2.1) {
          drawRuler(now, false);
          drawTimer('00:00:00:00', dt, 0.96, false);
          drawBarcodeTearReveal(ctx, w, h, (ce - 1.45) / 0.65, 71);
        } else if (ce < 2.95) {
          drawRuler(now, false);
          drawTimer('00:00:00:00', dt, 0.96, false);
        } else if (ce < 4.0) {
          if (climax.sfxPhase < 3) {
            climax.sfxPhase = 3;
            sfx.playClimaxImpact('chaos');
          }
          // Ultra-fast ~20fps (50ms) subliminal time-chaos cuts
          const chaosSamples = ['00:21:46:57', '40:01:31:42', '31:13:04:35', '13:19:20:08', '42:00:00:00'];
          const stepIdx = Math.floor((ce - 2.95) * 20);
          if (stepIdx !== lastChaosStep) {
            lastChaosStep = stepIdx;
            if (stepIdx % 2 === 0) sfx.playChaosMicroCut(stepIdx);
          }
          const subText = chaosSamples[stepIdx % chaosSamples.length];
          const styles: ZoomPunchStyle[] = ['star_chaos', 'invert_zoom', 'dark_zoom', 'crimson_zoom'];
          renderZoomPunch(
            {
              kind: 'zoom_punch',
              zoomStyle: styles[stepIdx % styles.length],
              elapsed: (ce * 18) % 0.08,
              duration: 0.08,
              seed: stepIdx * 37,
              zoomScale: 1.55 + (stepIdx % 3) * 0.45,
              shiftX: ((stepIdx % 3) - 1) * 0.06,
              shiftY: 0,
              overrideText: subText,
            },
            subText,
            0.96,
          );
          if (stepIdx % 3 === 1) drawBarcodeCurtain(ctx, w, h, 0.72, stepIdx * 11, false);
        } else if (ce < 4.55) {
          if (climax.sfxPhase < 4) {
            climax.sfxPhase = 4;
            sfx.playClimaxImpact('crimson');
          }
          // Brief static red flash + 88:88:88:88 flicker before locking onto 00:00:00:00
          drawRuler(now, true);
          drawTimer(ce < 4.3 ? '88:88:88:88' : '00:00:00:00', dt, 1, true, false, true);
          if (ce < 4.16) drawWhiteTearFlash(ctx, w, h, 1 - (ce - 4.0) / 0.16, 121, true);
        } else {
          climax.active = false;
          scheduleGlitches(now, 1, true);
          nextSweepAt = now + sweepIntervalMs(1, true) * 0.6;
        }
        raf = requestAnimationFrame(frame);
        return;
      }

      // Micro-shake offset during aggressive zero bursts or heavy glitches
      let shakeX = 0;
      let shakeY = 0;
      if (screenGlitch && (zero || screenGlitch.kind === 'flash_cut' || screenGlitch.kind === 'tear')) {
        const sTick = Math.floor(now * 0.045);
        const mag = zero ? 4.5 : 2.2;
        shakeX = (hash(sTick * 3.1) - 0.5) * mag;
        shakeY = (hash(sTick * 7.7) - 0.5) * mag * 0.6;
      }

      ctx.save();
      if (shakeX !== 0 || shakeY !== 0) ctx.translate(shakeX, shakeY);

      drawDepth(now, zero);
      drawPillarsAndSpectrum(dt, now, tension, zero);
      drawRuler(now, zero);

      const displayText = zero ? '00:00:00:00' : formatTimer(remaining);
      drawTimer(displayText, dt, dissolve, zero);

      ctx.restore();

      // Pump randomized screen glitches (intensifies sharply near 0 & in crimson overdrive)
      if (revealedRef.current && !reducedRef.current && GLITCH_SCALE > 0 && !revealRef.current.active) {
        if (!screenGlitch) {
          if (now >= nextHeavyAt) {
            triggerScreenGlitch(true, undefined, zero);
            scheduleGlitches(now, tension, zero);
          } else if (now >= nextLightAt) {
            triggerScreenGlitch(false, undefined, zero);
            scheduleGlitches(now, tension, zero);
          }
        }
      }

      if (screenGlitch) {
        screenGlitch.elapsed += dt;
        const p = clamp(screenGlitch.elapsed / screenGlitch.duration, 0, 1);
        const strength = Math.sin(Math.PI * p);

        if (screenGlitch.kind === 'barcode') {
          drawBarcodeCurtain(ctx, w, h, strength * (zero ? 1.05 : 0.88), screenGlitch.seed, zero);
        } else if (screenGlitch.kind === 'tear' && snapCtx) {
          snapCtx.setTransform(1, 0, 0, 1, 0, 0);
          snapCtx.clearRect(0, 0, snapshot.width, snapshot.height);
          snapCtx.drawImage(canvas, 0, 0);
          drawScanTear(ctx, snapshot, w, h, strength, screenGlitch.seed, halftoneMask, zero);
        } else if (screenGlitch.kind === 'flash_cut') {
          drawWhiteTearFlash(ctx, w, h, strength, screenGlitch.seed, zero);
        } else if (screenGlitch.kind === 'zoom_punch') {
          renderZoomPunch(screenGlitch, displayText, dissolve, zero && screenGlitch.zoomStyle !== 'invert_zoom');
        }

        if (screenGlitch.elapsed >= screenGlitch.duration) {
          screenGlitch = null;
        }
      }

      // Periodic expanding ring + horizon light sweep
      if (
        revealedRef.current &&
        !reducedRef.current &&
        SWEEP.intervalSec > 0 &&
        !revealRef.current.active &&
        !screenGlitch &&
        now >= nextSweepAt
      ) {
        revealRef.current = {
          active: true,
          elapsed: 0,
          duration: SWEEP.durationSec,
          intensity: SWEEP.intensity,
        };
        nextSweepAt = now + sweepIntervalMs(tension, zero);
      }

      if (revealRef.current.active) {
        revealRef.current.elapsed += dt;
        drawRevealSweep(revealRef.current, zero);
        if (revealRef.current.elapsed >= revealRef.current.duration) {
          revealRef.current.active = false;
        }
      }

      raf = requestAnimationFrame(frame);
    };

    resize();
    const startNow = performance.now();
    const startRemaining = remainingMs();
    scheduleGlitches(startNow, tensionLevel(startRemaining), startRemaining <= 0, true);
    nextSweepAt = startNow + sweepIntervalMs(tensionLevel(startRemaining), startRemaining <= 0);
    raf = requestAnimationFrame(frame);

    const onResize = () => {
      resize();
      requestAnimationFrame(resize);
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onResize) : null;
    ro?.observe(canvas);

    const onVisibility = () => {
      cancelAnimationFrame(raf);
      if (!document.hidden) {
        last = performance.now();
        if (nextSweepAt < last) {
          nextSweepAt = last + 2200;
        }
        resize();
        raf = requestAnimationFrame(frame);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const isTextTyping =
        target &&
        (target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range') ||
          (target.tagName === 'SELECT' && !event.shiftKey));
      if (isTextTyping) {
        return;
      }
      if (event.code === 'KeyG') {
        const isZero = remainingMs() <= 0;
        const order: ZoomPunchStyle[] = ['dark_zoom', 'invert_zoom', 'star_chaos', 'crimson_zoom'];
        if (event.shiftKey) {
          climax.active = true;
          climax.elapsed = 0;
          climax.sfxPhase = 1;
          lastChaosStep = -1;
          sfx.playClimaxImpact('burst');
        } else {
          triggerScreenGlitch(true, order[gCycle % order.length], isZero);
          gCycle++;
        }
      }
    };
    let gCycle = 0;

    window.addEventListener('resize', onResize);
    document.addEventListener('fullscreenchange', onResize);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('keydown', onKey);

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('fullscreenchange', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onPointer);
      stopGyro();
    };
  }, []);

  return <canvas ref={canvasRef} className={`pointer-events-none h-full w-full ${className}`} aria-hidden />;
}
