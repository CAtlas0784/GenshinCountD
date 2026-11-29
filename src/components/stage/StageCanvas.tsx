import { useEffect, useRef } from 'react';
import { FORCED_DISSOLVE, GLITCH_SCALE, SWEEP, TIME_SCALE, remainingMs } from '../../config';
import { resolveBgmStageId } from '../../lib/bgm';
import { sfx } from '../../lib/sfx';
import { dissolveLevel, formatTimer, tensionLevel } from '../../lib/time';
import {
  type AmbientPillar,
  type ClimaxState,
  type RevealState,
  type ScreenGlitch,
  type SlotTransition,
  type VerticalStrand,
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

function computeLayout(w: number, h: number, text: string): Layout {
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
    slots.push({ x: cursor, w: sw, isColon });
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
    originY: cy - dh / 2,
    slots,
  };
}

interface TopPoint {
  slotIdx: number;
  relX: number;
  relY: number;
  strength: number;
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
    let strands: VerticalStrand[] = [];
    let transitions: (SlotTransition | null)[] = [];
    let topEdgeCache: TopPoint[][] = [];
    let spawnAcc = 0;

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

    const buildTopAnchorsForText = (text: string) => {
      topEdgeCache = [];
      const s = layout.dh / GLYPH_H;
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        const pts: TopPoint[] = [];
        if (ch !== ':') {
          const lit = litSegments(ch);
          for (const seg of lit) {
            const poly = SEGMENT_POLYGONS[seg];
            const isTop = seg === 'a' || seg === 'f' || seg === 'b' || seg === 'g';
            if (!isTop) continue;
            const minY = Math.min(...poly.map((p) => p[1]));
            const maxX = Math.max(...poly.map((p) => p[0]));
            const minX = Math.min(...poly.map((p) => p[0]));
            const weight = seg === 'a' || seg === 'f' || seg === 'b' ? 1 : 0.45;
            const steps = seg === 'a' || seg === 'g' ? 14 : 6;
            for (let k = 0; k <= steps; k++) {
              const rx = (minX + ((maxX - minX) * k) / steps) * s;
              const ry = (minY + (seg === 'f' || seg === 'b' ? (k % 3) * 2.5 : 1.5)) * s;
              pts.push({ slotIdx: i, relX: rx, relY: ry, strength: weight });
            }
          }
        }
        topEdgeCache.push(pts);
      }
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
      const prevW = w || nextW;
      const prevH = h || nextH;
      w = nextW;
      h = nextH;
      dpr = Math.min(2, window.devicePixelRatio || 1);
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
      layout = computeLayout(w, h, activeText);
      // Immediately rebuild top-edge anchors so fullscreen/resize never drops vertical dissolve
      buildTopAnchorsForText(activeText);

      // Re-center existing strands when viewport switches (e.g. entering fullscreen)
      if (prevW !== w || prevH !== h) {
        const dx = (w - prevW) * 0.5;
        const dy = (h - prevH) * 0.5;
        for (const st of strands) {
          st.x += dx;
          st.y += dy;
        }
      }
      if (pillars.length === 0) seedPillars();
    };

    /* -------------------------------------------------------- glyph drawing */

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

    /* ------------------------------------------- vertical dissolve & bleed */

    const spawnStrand = (dissolve: number, slotIdx?: number, highEnergy = false) => {
      const slotIndices =
        slotIdx !== undefined
          ? [slotIdx]
          : topEdgeCache
              .map((arr, idx) => (arr.length > 0 ? idx : -1))
              .filter((idx) => idx >= 0);
      if (slotIndices.length === 0) return;

      const idx = slotIndices[(Math.random() * slotIndices.length) | 0];
      const anchors = topEdgeCache[idx];
      const slot = layout.slots[idx];
      if (!slot || !anchors || anchors.length === 0) return;

      const pt = anchors[(Math.random() * anchors.length) | 0];
      const isShard = Math.random() < (highEnergy ? 0.36 : 0.28 + dissolve * 0.14);
      const max = isShard
        ? 0.48 + Math.random() * (0.55 + dissolve * 0.55)
        : (highEnergy ? 0.42 : 0.65) + Math.random() * (0.85 + dissolve * 0.75);
      strands.push({
        x: slot.x + pt.relX + (Math.random() - 0.5) * 3.5,
        y:
          layout.originY +
          pt.relY +
          (isShard ? Math.random() * layout.dh * 0.14 : (Math.random() - 0.5) * 4),
        vx: (Math.random() - 0.5) * (isShard ? 6.5 : highEnergy ? 8 : 4.5),
        vy:
          -(isShard ? 28 + Math.random() * 68 : 38 + Math.random() * 105) *
          (0.68 + dissolve * 0.78) *
          (highEnergy ? 1.35 : 1),
        len: isShard
          ? (4 + Math.random() * 7) * (0.8 + dissolve * 0.7)
          : (6 + Math.random() * 17) * (0.75 + dissolve * 0.85) * (highEnergy ? 1.4 : 1),
        width: isShard
          ? 1.6 + Math.random() * 2.2
          : 0.8 + Math.random() * (highEnergy ? 1.25 : 0.9),
        life: max,
        max,
        alpha: isShard
          ? 0.72 + Math.random() * 0.25
          : (0.34 + Math.random() * 0.52) * (0.68 + dissolve * 0.34),
        dashed: !isShard && Math.random() < 0.58,
        seed: Math.random() * 100,
        shard: isShard,
      });
    };

    const updateAndDrawStrands = (dt: number, dissolve: number, redMode: boolean, puff: boolean) => {
      if (reducedRef.current) return;

      // lines that leave the digits and float high up
      const rate = redMode ? 220 : 26 + dissolve * 110;
      spawnAcc += rate * dt;
      if (puff) spawnAcc += redMode ? 22 : Math.round(7 + dissolve * 12);
      while (spawnAcc >= 1 && strands.length < (redMode ? 1150 : 950)) {
        spawnAcc -= 1;
        spawnStrand(dissolve, undefined, redMode);
      }
      if (spawnAcc > 20) spawnAcc = 20;

      const ink = redMode ? '255,120,96' : '232,244,255';
      const hot = redMode ? '255,216,192' : '255,255,255';
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      for (let i = strands.length - 1; i >= 0; i--) {
        const st = strands[i];
        st.life -= dt;
        if (st.life <= 0) {
          strands.splice(i, 1);
          continue;
        }
        st.vy -= (redMode ? 26 : 14) * dt;
        st.x += st.vx * dt;
        st.y += st.vy * dt;

        if (!Number.isFinite(st.y) || !Number.isFinite(st.len) || st.len <= 0.1) {
          strands.splice(i, 1);
          continue;
        }
        const t = st.life / st.max;
        const a = st.alpha * Math.pow(t, 0.72);
        if (st.shard && !redMode) {
          // Fine dust mote (the pixel smear already carries the digit's mass upward)
          ctx.fillStyle = `rgba(${hot},${clamp(a * 0.8, 0, 1).toFixed(3)})`;
          ctx.fillRect(st.x, st.y, 1.2, 1.2);
        } else if (st.shard) {
          // Detached glowing LED digit piece drifting upward into a fading vertical sliver
          const headH = Math.min(4.2, Math.max(1.8, st.len * 0.42));
          ctx.fillStyle = `rgba(${hot},${clamp(a, 0, 1).toFixed(3)})`;
          ctx.fillRect(st.x, st.y, st.width, headH);
          const grad = ctx.createLinearGradient(0, st.y, 0, st.y + st.len);
          grad.addColorStop(0, `rgba(${ink},${(a * 0.78).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${ink},0)`);
          ctx.fillStyle = grad;
          ctx.fillRect(st.x + st.width * 0.2, st.y + headH, Math.max(0.8, st.width * 0.55), st.len);
        } else if (st.dashed) {
          const step = 3.5;
          for (let d = 0; d < st.len; d += step) {
            const segAlpha = a * (1 - d / st.len) * (0.5 + 0.5 * hash(d + st.seed));
            ctx.fillStyle = `rgba(${d < 3 ? hot : ink},${segAlpha.toFixed(3)})`;
            ctx.fillRect(st.x, st.y - d, st.width, 1.5);
          }
        } else {
          const grad = ctx.createLinearGradient(0, st.y, 0, st.y - st.len);
          grad.addColorStop(0, `rgba(${hot},${a.toFixed(3)})`);
          grad.addColorStop(0.35, `rgba(${ink},${(a * 0.75).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${ink},0)`);
          ctx.fillStyle = grad;
          ctx.fillRect(st.x, st.y - st.len, st.width, st.len);
        }
      }
      ctx.restore();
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
        const glow = ctx.createRadialGradient(x, cy, 0, x, cy, r * 2.8);
        glow.addColorStop(0, `rgba(${ink},0.5)`);
        glow.addColorStop(0.42, `rgba(${ink},0.14)`);
        glow.addColorStop(1, `rgba(${ink},0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, cy, r * 2.8, 0, Math.PI * 2);
        ctx.fill();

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
          const grad = ctx.createLinearGradient(0, y, 0, y + len);
          grad.addColorStop(0, `rgba(${ink},0)`);
          grad.addColorStop(0.25, `rgba(${ink},${(a * 0.65).toFixed(3)})`);
          grad.addColorStop(0.55, `rgba(255,255,255,${a.toFixed(3)})`);
          grad.addColorStop(0.85, `rgba(${ink},${(a * 0.55).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${ink},0)`);

          ctx.fillStyle = redMode
            ? `rgba(255,48,38,${(a * 0.35).toFixed(3)})`
            : `rgba(110,175,255,${(a * 0.28).toFixed(3)})`;
          ctx.fillRect(x - 1.5, y, p.width + 3, len);
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, p.width, len);
        } else {
          const grad = ctx.createLinearGradient(0, y, 0, y + len);
          grad.addColorStop(0, `rgba(${ink},0)`);
          grad.addColorStop(0.5, `rgba(${ink},${a.toFixed(3)})`);
          grad.addColorStop(1, `rgba(${ink},0)`);
          ctx.fillStyle = grad;
          ctx.fillRect(x, y, p.width, len);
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
          const grad = ctx.createLinearGradient(0, h, 0, h - sh);
          grad.addColorStop(0, `rgba(${col},${(0.32 * specStrength * n).toFixed(3)})`);
          grad.addColorStop(1, `rgba(${col},0)`);
          ctx.fillStyle = grad;
          ctx.fillRect(sx, h - sh, redMode ? 1.8 : 1.5, sh);
        }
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
     * Erode upper digit segments on the isolated offscreen `glyphCanvas` using `destination-out`
     * so digits visibly break into vertical strips and pixel dust without punching holes in the background.
     */
    const erodeTimerTopEdge = (
      target: CanvasRenderingContext2D,
      now: number,
      dissolve: number,
      redMode: boolean,
    ) => {
      const { originY, dh, slots } = layout;
      if (slots.length === 0) return;

      target.save();
      target.globalCompositeOperation = 'destination-out';

      const zoneH = dh * (0.16 + dissolve * 0.28);
      const tickPhase = Math.floor(now * 0.018);

      for (let sIdx = 0; sIdx < slots.length; sIdx++) {
        const slot = slots[sIdx];
        if (slot.isColon) continue;

        const cols = Math.round(14 + dissolve * 26);
        for (let c = 0; c < cols; c++) {
          const rx = hash(c * 13.7 + sIdx * 29.3 + (c % 3 === 0 ? tickPhase * 0.37 : 0));
          const rw = 1.2 + hash(c * 7.1 + sIdx) * (redMode ? 2.5 : 2.0);
          const bx = slot.x - 2 + rx * (slot.w + 4);
          const wave = 0.55 + 0.45 * Math.sin(now * 0.006 + c * 1.9 + sIdx * 2.3);
          const biteH = zoneH * (0.35 + 0.65 * hash(c * 19.1 + tickPhase * 0.23)) * wave;
          if (biteH < 2) continue;

          const grad = target.createLinearGradient(0, originY - dh * 0.14, 0, originY + biteH);
          const alpha = clamp((0.58 + dissolve * 0.4) * wave, 0, 0.96);
          grad.addColorStop(0, `rgba(0,0,0,${alpha.toFixed(3)})`);
          grad.addColorStop(0.55, `rgba(0,0,0,${(alpha * 0.68).toFixed(3)})`);
          grad.addColorStop(1, 'rgba(0,0,0,0)');
          target.fillStyle = grad;
          target.fillRect(bx, originY - dh * 0.14, rw, dh * 0.14 + biteH);
        }

        const specks = Math.round(14 + dissolve * 34);
        for (let p = 0; p < specks; p++) {
          const px =
            slot.x + hash(p * 11.3 + sIdx * 41.1 + (p % 2 ? tickPhase * 0.19 : 0)) * slot.w;
          const fracY = Math.pow(hash(p * 23.7 + sIdx * 7.9), 1.4);
          const py = originY - 2 + fracY * zoneH * 1.15;
          const sw = 1.5 + hash(p * 5.3) * 2.5;
          const sh = 1.5 + hash(p * 8.9) * 3.2;
          target.globalAlpha = clamp((1 - fracY) * (0.48 + dissolve * 0.48), 0.12, 0.92);
          target.fillStyle = '#000';
          target.fillRect(px, py, sw, sh);
        }
      }

      target.restore();
    };

    /**
     * Pixel-smear dissolve: every thin column of a digit's top edge is sampled from the real
     * glyph pixels and stretched upward, so the number itself melts into vertical streaks
     * (dense ragged band right above the digit, sparse long hairlines further up).
     * Works in device pixels on `smearCanvas`; must run BEFORE `erodeTimerTopEdge`.
     */
    const paintBrightSource = (text: string, redMode: boolean) => {
      if (!brightCtx) return false;
      const { originY, dh, slots } = layout;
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

    const smearGlyphUpward = (now: number, dissolve: number, text: string, redMode: boolean) => {
      if (!smearCtx || !paintBrightSource(text, redMode)) return false;
      const { originY, dh, slots } = layout;
      const sw = smearCanvas.width;
      const sh = smearCanvas.height;
      smearCtx.setTransform(1, 0, 0, 1, 0, 0);
      smearCtx.globalCompositeOperation = 'source-over';
      smearCtx.globalAlpha = 1;
      smearCtx.clearRect(0, 0, sw, sh);

      const top = originY * dpr;
      const digitH = dh * dpr;
      const maxLen = digitH * (0.55 + dissolve * 0.95);
      const band = digitH * (0.12 + dissolve * 0.1);
      // how deep the melt line cuts into the digit (it is the digit's own pixels that melt)
      const meltMax = digitH * (0.1 + dissolve * 0.1);
      const fiberSrcH = Math.max(2, Math.round(digitH * 0.12));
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
          // only about one column in three trails a fibre, so the pieces stay readable
          if (base > 0.66) {
            let len = band * (0.2 + 0.8 * jitter);
            if (base > 0.9) len += maxLen * (0.5 + 0.5 * jitter);
            smearCtx.globalAlpha = 0.35 + 0.35 * hash(c * 5.3 + fast * 0.29);
            smearCtx.drawImage(brightCanvas, x, colTop, 1, fiberSrcH, x, frayTop - len, 1, len);
          }

          // 2) ...and removed from the digit itself (it has become the streak)
          if (glyphCtx) {
            glyphCtx.globalCompositeOperation = 'destination-out';
            glyphCtx.fillRect(x, srcY - 1, 1, srcH + 1);
          }
        }
      }
      // Pieces that break off: each one is born inside the melting top of a real column,
      // leaves a hole there, then drifts up while shrinking. Stateless: age comes from `now`.
      const t = now * 0.001;
      const unit = Math.max(1.5, digitH * 0.034);
      const rise = digitH * (0.55 + dissolve * 0.55);
      const perSlot = Math.round(34 + dissolve * 40);
      const ink = redMode ? '255,150,132' : '244,248,255';

      for (let sIdx = 0; sIdx < slots.length; sIdx++) {
        const slot = slots[sIdx];
        if (slot.isColon || text[sIdx] === ':') continue;
        const prof = columnTops(text[sIdx]);
        if (!prof) continue;
        const x0 = Math.floor(slot.x * dpr);
        for (let i = 0; i < perSlot; i++) {
          const seed = sIdx * 101.7 + i * 7.31;
          const clock = t * (0.35 + 0.4 * hash(seed + 1.1)) + hash(seed + 2.2);
          const age = clock % 1;
          const life = Math.floor(clock);
          // pick a lit column for this life; try a few times for narrow digits like 1
          let c = -1;
          for (let k = 0; k < 6 && c < 0; k++) {
            const probe = Math.floor(hash(seed + life * 3.7 + k * 11.9) * prof.tops.length);
            const top0 = prof.tops[probe] ?? -1;
            if (top0 >= 0 && top0 <= digitH * 0.3) c = probe;
          }
          if (c < 0) continue;
          const bx = x0 + c;
          const by = top + prof.tops[c] + meltMax * 1.6 * hash(seed + life * 5.1);
          const size = unit * (0.6 + hash(seed + life) * 1.1);

          if (glyphCtx && age < 0.3) {
            glyphCtx.globalAlpha = 1;
            glyphCtx.fillRect(bx - size / 2, by - size / 2, size, size);
          }

          const lift = rise * Math.pow(age, 1.35);
          const sway = Math.sin(age * 5 + seed) * unit * 1.2 * age;
          const sz = size * (1 - age * 0.65);
          smearCtx.globalAlpha = 1;
          smearCtx.fillStyle = `rgba(${ink},${Math.pow(1 - age, 1.1).toFixed(3)})`;
          smearCtx.fillRect(bx - sz / 2 + sway, by - lift - sz / 2, sz, sz * (1 + age * 1.4));
        }
      }
      if (glyphCtx) glyphCtx.restore();

      // Fade only ABOVE the digit's top edge: inside the digit the streak stays fully opaque,
      // so there is no seam between the remaining number and its melting part.
      smearCtx.globalAlpha = 1;
      smearCtx.globalCompositeOperation = 'destination-in';
      const fade = smearCtx.createLinearGradient(0, top, 0, top - digitH * 1.5);
      fade.addColorStop(0, 'rgba(0,0,0,1)');
      fade.addColorStop(0.3, 'rgba(0,0,0,0.8)');
      fade.addColorStop(0.65, 'rgba(0,0,0,0.45)');
      fade.addColorStop(1, 'rgba(0,0,0,0)');
      smearCtx.fillStyle = fade;
      // NB: destination-in also clears pixels OUTSIDE the filled rect, so fill the whole canvas;
      // below `top` the gradient clamps to its first stop (alpha 1) and keeps the fray intact.
      smearCtx.fillRect(0, 0, sw, sh);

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
        layout = computeLayout(w, h, displayText);
        transitions = new Array(displayText.length).fill(null);
        prevText = displayText;
        buildTopAnchorsForText(displayText);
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
              const sparks = isDaySlot ? 16 : isHourSlot ? 12 : 10;
              for (let k = 0; k < sparks; k++) spawnStrand(dissolve, i, true);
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
        buildTopAnchorsForText(displayText);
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
        glyphCtx.setTransform(1, 0, 0, 1, 0, 0);
        glyphCtx.clearRect(0, 0, glyphCanvas.width, glyphCanvas.height);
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
        // The coarse block erosion fights the fine fibres; keep it only for Crimson Overdrive.
        if (!hasSmear || redMode) erodeTimerTopEdge(glyphCtx, nowMs, dissolve, redMode);
        ctx.drawImage(glyphCanvas, 0, 0, w, h);
        // melted part of the digits (same pixels, same brightness -> no seam)
        // additive so only the lit pixels melt; the glyph's dark backing plate adds nothing
        if (hasSmear) {
          ctx.save();
          ctx.globalCompositeOperation = 'lighter';
          ctx.drawImage(smearCanvas, 0, 0, w, h);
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
      const beamInk = redMode ? '255,140,126' : '232,240,255';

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
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle trailing echo ring for layered expansion
        if (p > 0.08) {
          ctx.shadowBlur = 8;
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = `rgba(${ink},${(ringAlpha * 0.42).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(cx, cy, ringRadius * 0.82, 0, Math.PI * 2);
          ctx.stroke();
        }

        const wipeX = -w * 0.3 + p * w * 1.6;
        const grad = ctx.createLinearGradient(wipeX - w * 0.35, 0, wipeX + w * 0.25, 0);
        grad.addColorStop(0, 'rgba(255,255,255,0)');
        grad.addColorStop(0.5, `rgba(${beamInk},${(0.28 * intensity * (1 - p)).toFixed(3)})`);
        grad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }
    };

    /* ----------------------------------------------------------- main loop */

    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      // camera: follows the pointer, with a slow idle sway so depth is visible without a mouse
      const swayX = reducedRef.current ? 0 : Math.sin(now * 0.00023) * 0.45 + pointerX * 0.75;
      const swayY = reducedRef.current ? 0 : Math.cos(now * 0.00019) * 0.3 + pointerY * 0.6;
      camX += (swayX - camX) * Math.min(1, dt * 2.5);
      camY += (swayY - camY) * Math.min(1, dt * 2.5);
      stageEl?.style.setProperty('--px', camX.toFixed(3));
      stageEl?.style.setProperty('--py', camY.toFixed(3));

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
      let tick = false;
      if (TIME_SCALE > 1) {
        if (!isRevealed || justRevealed) {
          lastSecond = second;
          nextDemoTickAt = now + 450;
        } else if (now >= nextDemoTickAt) {
          tick = true;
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
        tick = true;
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
          updateAndDrawStrands(dt, 0.96, false, tick);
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
      updateAndDrawStrands(dt, dissolve, zero, tick);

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
    };
  }, []);

  return <canvas ref={canvasRef} className={`pointer-events-none h-full w-full ${className}`} aria-hidden />;
}
