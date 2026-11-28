import { GLITCH_SCALE } from '../../config';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function fillPolygon(ctx: CanvasRenderingContext2D, poly: [number, number][]) {
  ctx.beginPath();
  ctx.moveTo(poly[0][0], poly[0][1]);
  for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]);
  ctx.closePath();
  ctx.fill();
}

/** Crisp four-point star flare; optionally stretches the lower vertical tail for constellation nodes. */
export function starPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ryTop = rx,
  ryBottom = ryTop,
  waist = 0.11,
) {
  const wx = rx * waist;
  const wy = ryTop * waist;
  ctx.beginPath();
  ctx.moveTo(x, y - ryTop);
  ctx.quadraticCurveTo(x + wx, y - wy, x + rx, y);
  ctx.quadraticCurveTo(x + wx, y + wy, x, y + ryBottom);
  ctx.quadraticCurveTo(x - wx, y + wy, x - rx, y);
  ctx.quadraticCurveTo(x - wx, y - wy, x, y - ryTop);
  ctx.closePath();
}

/* ----------------------------------------------------- per-slot transitions */

export interface SlotTransition {
  prev: string;
  next: string;
  elapsed: number;
  duration: number;
  mode: 'fade' | 'slice';
  seed: number;
}

export interface VerticalStrand {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  width: number;
  life: number;
  max: number;
  alpha: number;
  dashed: boolean;
  seed: number;
  shard?: boolean;
}

export interface AmbientPillar {
  x: number;
  y: number;
  len: number;
  width: number;
  speed: number;
  alpha: number;
  kind: 'hairline' | 'bar' | 'diamonds';
  phase: number;
}

export type ScreenGlitchKind = 'barcode' | 'tear' | 'flash_cut' | 'zoom_punch';
export type ZoomPunchStyle = 'dark_zoom' | 'invert_zoom' | 'crimson_zoom' | 'star_chaos';

export interface ScreenGlitch {
  kind: ScreenGlitchKind;
  zoomStyle: ZoomPunchStyle;
  elapsed: number;
  duration: number;
  seed: number;
  zoomScale: number;
  shiftX: number;
  shiftY: number;
  overrideText?: string;
}

export interface ClimaxState {
  active: boolean;
  elapsed: number;
  done: boolean;
  sfxPhase: number;
}

export interface RevealState {
  active: boolean;
  elapsed: number;
  duration: number;
  intensity?: number;
}

/** Build a subtle dot-matrix grid canvas pattern used inside lit seven-segment cores. */
export function buildDotMatrixPattern(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 4;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.fillStyle = 'rgba(255,255,255,1)';
  ctx.fillRect(0, 0, 3, 3);
  ctx.fillStyle = 'rgba(180,205,240,0.42)';
  ctx.fillRect(3, 0, 1, 4);
  ctx.fillRect(0, 3, 4, 1);
  return c;
}

/** Soft halftone matrix mask used during PV reveal/tear sweeps (0:18.52). */
export function buildHalftoneMask(size = 256): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  ctx.clearRect(0, 0, size, size);
  const step = 4;
  for (let y = 0; y < size; y += step) {
    for (let x = 0; x < size; x += step) {
      const n = hash(x * 13.7 + y * 31.3);
      const wave = 0.5 + 0.5 * Math.sin(x * 0.045 + Math.cos(y * 0.035) * 2.2);
      const a = clamp((wave * 0.7 + n * 0.3 - 0.25) * 0.9, 0, 0.85);
      if (a <= 0.05) continue;
      ctx.fillStyle = `rgba(226,238,255,${a.toFixed(3)})`;
      ctx.fillRect(x, y, 2.2, 2.2);
    }
  }
  return c;
}

/**
 * Pick next random glitch intervals:
 * - Rare & calm when weeks remain (18d+: light ~28s, heavy ~80s)
 * - Accelerates steeply in the final days/hours -> rapid crimson overdrive at 0
 */
export function nextGlitchIntervals(tension: number, zero = false) {
  const scale = clamp(GLITCH_SCALE, 0.18, 2.2);
  const expo = (meanMs: number, minMs: number) =>
    Math.max(minMs, -Math.log(1 - Math.random() * 0.95) * meanMs);

  if (zero) {
    return {
      lightMs: expo(1600 / scale, 650 / scale),
      heavyMs: expo(3400 / scale, 1500 / scale),
    };
  }

  const lightMean = (30000 - 27000 * tension) / scale;
  const heavyMean = (82000 - 76000 * tension) / scale;
  return {
    lightMs: expo(lightMean, (12000 - 10600 * tension) / scale),
    heavyMs: expo(heavyMean, (32000 - 29000 * tension) / scale),
  };
}

/**
 * Multi-stage 3:12 rainbow starburst sequence (matched frame-by-frame to micro_rainbow_3_12.png):
 *  0.00 - 0.25: Prismatic charge & radial beams over dark twilight
 *  0.25 - 0.30: Black impact frame (white star + shatter cracks)
 *  0.30 - 0.37: White ink shatter impact frame (black star + radial spikes)
 *  0.37 - 0.80: Expanding rainbow supernova + horizontal waveform equator
 *  0.80 - 1.00: Overexposed whiteout burn
 */
export function drawPrismaticBurst(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  progress: number,
) {
  const cx = w * 0.5;
  const cy = h * 0.48;
  const maxR = Math.hypot(w, h) * 0.85;
  const p = clamp(progress, 0, 1);

  ctx.save();

  // Phase A: Prismatic Charge (0.00 -> 0.25)
  if (p < 0.25) {
    const q = p / 0.25;
    ctx.fillStyle = 'rgba(10,14,32,0.75)';
    ctx.fillRect(0, 0, w, h);

    ctx.globalCompositeOperation = 'lighter';
    const rays = 20;
    for (let i = 0; i < rays; i++) {
      const ang = (i / rays) * Math.PI * 2 + q * 0.15;
      const spread = 0.018 + hash(i * 5.3) * 0.04;
      const hue = Math.round((i * 38 + q * 90) % 360);
      const grad = ctx.createRadialGradient(cx, cy, maxR * 0.05, cx, cy, maxR * (0.65 + q * 0.35));
      grad.addColorStop(0, 'rgba(255,255,255,0.65)');
      grad.addColorStop(0.25, `hsla(${hue}, 90%, 72%, ${(0.3 + q * 0.35).toFixed(3)})`);
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang - spread) * maxR, cy + Math.sin(ang - spread) * maxR);
      ctx.lineTo(cx + Math.cos(ang + spread) * maxR, cy + Math.sin(ang + spread) * maxR);
      ctx.closePath();
      ctx.fill();
    }

    // Shrinking resonance ring
    const ringR = Math.min(w, h) * (0.28 - q * 0.12);
    ctx.strokeStyle = `rgba(225,238,255,${(0.75 + q * 0.25).toFixed(3)})`;
    ctx.lineWidth = 1.6 + q * 1.4;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(12, ringR), 0, Math.PI * 2);
    ctx.stroke();

    // Central star charging up
    const sr = Math.min(w, h) * (0.14 + q * 0.1);
    ctx.shadowColor = 'rgba(200,228,255,0.95)';
    ctx.shadowBlur = 24;
    ctx.fillStyle = '#ffffff';
    starPath(ctx, cx, cy, sr, sr * 1.15, sr * 1.15, 0.08);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Phase B: Black Impact Frame (0.25 -> 0.30)
  if (p < 0.3) {
    ctx.fillStyle = '#030408';
    ctx.fillRect(0, 0, w, h);

    const sr = Math.min(w, h) * 0.16;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, sr * 0.72, 0, Math.PI * 2);
    ctx.stroke();

    // Radial white shatter spikes
    for (let i = 0; i < 22; i++) {
      const ang = (i / 22) * Math.PI * 2 + hash(i * 3.1) * 0.2;
      const r0 = sr * (0.55 + hash(i * 7.3) * 0.35);
      const r1 = sr * (1.2 + hash(i * 11.9) * 1.5);
      ctx.lineWidth = 0.8 + hash(i * 2.3) * 1.6;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.stroke();
    }

    ctx.fillStyle = '#ffffff';
    starPath(ctx, cx, cy, sr, sr * 1.15, sr * 1.15, 0.06);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Phase C: White Ink Shatter Impact Frame (0.30 -> 0.37)
  if (p < 0.37) {
    ctx.fillStyle = '#f5f7fc';
    ctx.fillRect(0, 0, w, h);

    const sr = Math.min(w, h) * 0.24;
    ctx.fillStyle = '#0a0c12';
    starPath(ctx, cx, cy, sr, sr * 1.12, sr * 1.12, 0.055);
    ctx.fill();
    ctx.fillStyle = '#f5f7fc';
    starPath(ctx, cx, cy, sr * 0.72, sr * 0.84, sr * 0.84, 0.035);
    ctx.fill();

    // Jagged black ink shards radiating outward
    ctx.fillStyle = '#0a0c12';
    for (let i = 0; i < 36; i++) {
      const ang = (i / 36) * Math.PI * 2 + hash(i * 9.7) * 0.14;
      const r0 = sr * (0.42 + hash(i * 5.1) * 0.55);
      const r1 = maxR * (0.28 + hash(i * 13.3) * 0.45);
      const perp = ang + Math.PI / 2;
      const halfW = 1.5 + hash(i * 4.7) * 4.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * r0 + Math.cos(perp) * halfW, cy + Math.sin(ang) * r0 + Math.sin(perp) * halfW);
      ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1);
      ctx.lineTo(cx + Math.cos(ang) * r0 - Math.cos(perp) * halfW, cy + Math.sin(ang) * r0 - Math.sin(perp) * halfW);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  // Phase D & E: Expanding Rainbow Supernova (0.37 -> 0.80) -> Blazing Whiteout (0.80 -> 1.00)
  if (p < 0.8) {
    const q = (p - 0.37) / 0.43;
    const expand = 0.42 + Math.pow(q, 0.72) * 1.15;

    ctx.fillStyle = `rgb(${Math.round(28 + q * 165)},${Math.round(24 + q * 155)},${Math.round(42 + q * 150)})`;
    ctx.fillRect(0, 0, w, h);

    ctx.globalCompositeOperation = 'lighter';
    const lobes = 28;
    for (let i = 0; i < lobes; i++) {
      const ang = (i / lobes) * Math.PI * 2 + q * 0.28;
      const spread = 0.08 + hash(i * 4.3) * 0.11;
      const reach = maxR * expand * (0.65 + hash(i * 8.1) * 0.45);
      const hue = Math.round((i * 31 + q * 150) % 360);
      const grad = ctx.createRadialGradient(cx, cy, reach * 0.06, cx, cy, reach);
      grad.addColorStop(0, 'rgba(255,255,255,0.68)');
      grad.addColorStop(0.28, `hsla(${hue}, 95%, 74%, 0.56)`);
      grad.addColorStop(0.58, `hsla(${(hue + 56) % 360}, 92%, 64%, 0.34)`);
      grad.addColorStop(0.84, `hsla(${(hue + 115) % 360}, 86%, 56%, 0.16)`);
      grad.addColorStop(1, 'rgba(255,255,255,0)');

      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(ang - spread) * reach, cy + Math.sin(ang - spread) * reach);
      ctx.lineTo(cx + Math.cos(ang + spread) * reach, cy + Math.sin(ang + spread) * reach);
      ctx.closePath();
      ctx.fill();
    }

    // Jagged horizontal waveform horizon silhouette slicing across the rainbow explosion
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = `rgba(38,24,48,${(0.62 * (1 - q * 0.5)).toFixed(3)})`;
    const cols = 140;
    const cw = w / cols;
    for (let i = 0; i < cols; i++) {
      const dist = Math.abs(i / cols - 0.5) * 2;
      const spike = (8 + hash(i * 19.3 + Math.floor(q * 18)) * 46) * (0.45 + 0.55 * dist);
      ctx.fillRect(i * cw, cy - spike, cw * 0.72, spike * 2);
    }

    // Blazing expanding 4-point white star core + tall vertical light bars
    ctx.globalCompositeOperation = 'lighter';
    const starW = w * (0.34 + q * 0.65);
    const starH = h * (0.44 + q * 0.72);
    ctx.shadowColor = 'rgba(255,244,216,0.95)';
    ctx.shadowBlur = 46;
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    starPath(ctx, cx, cy, starW, starH, starH, 0.14 + q * 0.08);
    ctx.fill();

    const bars = 24;
    for (let i = 0; i < bars; i++) {
      const bx = hash(i * 19.1 + Math.floor(q * 24)) * w;
      const by = hash(i * 7.7 + 3.1) * h * 0.75;
      const bh = h * (0.14 + hash(i * 11.3) * 0.36);
      const bw = 2 + hash(i * 5.9) * 14;
      ctx.fillStyle = 'rgba(255,255,255,0.62)';
      ctx.fillRect(bx, by, bw, bh);
    }

    if (q > 0.72) {
      const burn = (q - 0.72) / 0.28;
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = `rgba(255,252,248,${(burn * 0.72).toFixed(3)})`;
      ctx.fillRect(0, 0, w, h);
    }
  } else {
    // Phase E: Blazing whiteout burning into barcode tear-open
    const q = (p - 0.8) / 0.2;
    ctx.fillStyle = `rgba(255,253,250,${clamp(0.85 + q * 0.15, 0, 1).toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
  }

  ctx.restore();
}

/**
 * Whiteout-to-dark vertical barcode tear-open transition (frames 24-34 of micro_rainbow_3_12.png).
 * Slices open a pure white screen with widening vertical black barcode strips until the dark scene emerges.
 */
export function drawBarcodeTearReveal(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  progress: number,
  seed: number,
) {
  const p = clamp(progress, 0, 1);
  ctx.save();

  // Base white veil that recedes as black barcode slices dominate
  if (p < 0.7) {
    const whiteAlpha = clamp(1 - p / 0.7, 0, 1);
    ctx.fillStyle = `rgba(250,252,255,${whiteAlpha.toFixed(3)})`;
    ctx.fillRect(0, 0, w, h);
  }

  // Sharp vertical dark & bright barcode columns slicing through
  const cols = 130;
  for (let i = 0; i < cols; i++) {
    const r = hash(i * 17.3 + seed);
    const x = (i / cols) * w + (hash(i * 5.9) - 0.5) * 6;
    const bw = Math.max(1.5, (w / cols) * (0.4 + hash(i * 11.1) * 1.4));

    if (p < 0.55) {
      // Dark slices eating into whiteout
      if (r < p * 1.75) {
        ctx.fillStyle = r < p * 0.9 ? 'rgba(6,8,14,0.96)' : 'rgba(28,36,56,0.85)';
        ctx.fillRect(x, 0, bw, h);
      }
    } else {
      // Bright white/blue barcode needles peeling away from the revealed dark stage
      const tail = 1 - (p - 0.55) / 0.45;
      if (r < tail * 1.1) {
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle =
          r < tail * 0.55
            ? `rgba(255,255,255,${(0.85 * tail).toFixed(3)})`
            : `rgba(165,212,255,${(0.65 * tail).toFixed(3)})`;
        ctx.fillRect(x, 0, Math.max(1, bw * 0.65), h);
        ctx.globalCompositeOperation = 'source-over';
      }
    }
  }

  ctx.restore();
}

/** Vertical barcode curtain wipe seen in 3:12.82 and barcode screen glitches. */
export function drawBarcodeCurtain(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  strength: number,
  seed: number,
  zero: boolean,
) {
  ctx.save();
  const count = Math.round(48 + strength * 78);
  for (let i = 0; i < count; i++) {
    const x = hash(i * 9.31 + seed) * w;
    const bw = 1 + Math.pow(hash(i * 3.71 + seed), 2.1) * (12 + strength * 20);
    const bright = hash(i * 17.3 + seed) > 0.3;
    const a = (0.16 + hash(i * 23.1 + seed) * 0.65) * strength;
    if (bright) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = zero
        ? hash(i * 5.1) > 0.72
          ? `rgba(255,230,220,${a.toFixed(3)})`
          : `rgba(255,86,74,${a.toFixed(3)})`
        : hash(i * 5.1) > 0.75
          ? `rgba(170,215,255,${a.toFixed(3)})`
          : `rgba(248,252,255,${a.toFixed(3)})`;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = `rgba(4,5,10,${(a * 0.92).toFixed(3)})`;
    }
    ctx.fillRect(x, 0, bw, h);
  }
  ctx.restore();
}

/** Horizontal scan-tear + chromatic edge slice over an existing snapshot of the stage. */
export function drawScanTear(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  w: number,
  h: number,
  strength: number,
  seed: number,
  halftoneMask: HTMLCanvasElement,
  zero = false,
) {
  ctx.save();
  const bands = 16 + Math.round(strength * 18);
  const srcH = source.height;
  const srcW = source.width;

  for (let i = 0; i < bands; i++) {
    if (hash(i * 13.1 + seed) < 0.35) continue;
    const yFrac = hash(i * 7.9 + seed);
    const bandFrac = 0.01 + hash(i * 3.1 + seed) * 0.058;
    const sy = yFrac * srcH;
    const sh = Math.max(2, bandFrac * srcH);
    const dy = yFrac * h;
    const dh = bandFrac * h;
    const shift = (hash(i * 19.7 + seed) - 0.5) * (zero ? 110 : 76) * strength;

    ctx.drawImage(source, 0, sy, srcW, sh, shift, dy, w, dh);

    if (Math.abs(shift) > 7) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = (zero ? 0.34 : 0.24) * strength;
      ctx.fillStyle = zero
        ? shift > 0
          ? 'rgba(255,64,52,1)'
          : 'rgba(255,210,180,1)'
        : shift > 0
          ? 'rgba(130,225,255,1)'
          : 'rgba(255,115,150,1)';
      ctx.fillRect(0, dy, w, Math.max(1.5, dh * 0.32));
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  if (strength > 0.25) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = (zero ? 0.2 : 0.14) * strength;
    const pat = ctx.createPattern(halftoneMask, 'repeat');
    if (pat) {
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, w, h);
    }
  }
  ctx.restore();
}

/** Blinding white or crimson horizontal-tear flash frame (matching 1:02.42 / 3:18.62). */
export function drawWhiteTearFlash(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  strength: number,
  seed: number,
  crimson = false,
) {
  ctx.save();
  ctx.fillStyle = crimson
    ? `rgba(255,216,222,${clamp(0.72 * strength, 0, 0.88).toFixed(3)})`
    : `rgba(242,245,250,${clamp(0.75 * strength, 0, 0.92).toFixed(3)})`;
  ctx.fillRect(0, 0, w, h);

  const tears = 11;
  for (let i = 0; i < tears; i++) {
    const y = hash(i * 11.3 + seed) * h;
    const th = 2 + Math.pow(hash(i * 4.7 + seed), 2) * 20;
    const x = hash(i * 21.1 + seed) * w * 0.25;
    const tw = w * (0.4 + hash(i * 8.9 + seed) * 0.6);
    ctx.fillStyle = crimson
      ? `rgba(120,8,14,${(0.45 + hash(i * 6.3 + seed) * 0.45) * strength})`
      : `rgba(12,14,20,${(0.35 + hash(i * 6.3 + seed) * 0.55) * strength})`;
    ctx.fillRect(x, y, tw, th);
  }
  ctx.restore();
}
