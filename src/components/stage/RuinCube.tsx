import { useEffect, useRef } from 'react';
import { LOW_POWER, tilt } from '../../lib/motion';

type P = [number, number];

/** Six stone blocks traced from an 800x930 enlargement of the PV relic, with a half-depth each. */
const BLOCKS: { depth: number; points: string }[] = [
  { depth: 150, points: '205,130 300,118 310,155 355,150 355,252 320,262 265,295 245,315 175,295 150,270 165,230 185,175' },
  { depth: 190, points: '355,115 430,110 440,88 595,88 600,125 670,150 680,215 668,270 630,288 540,305 480,262 400,248 355,252' },
  { depth: 175, points: '95,282 150,270 175,295 245,315 215,370 235,545 235,585 140,608 125,586 75,584 45,510 35,448 60,332' },
  { depth: 140, points: '630,288 668,270 700,312 722,380 735,400 722,520 692,610 640,600 545,590 585,452 560,330 540,305' },
  { depth: 195, points: '140,608 235,585 300,620 355,640 350,800 202,786 182,740 130,690' },
  { depth: 160, points: '355,640 480,630 545,590 640,600 630,690 600,730 595,790 355,780' },
];

const CRACKS = [
  '170,292 245,315 265,295 320,262 400,248 480,262 540,305 630,288',
  '540,305 562,330 642,320',
  '245,315 228,368',
  '140,610 235,585 300,620 355,640',
  '235,545 310,548',
  '480,630 545,590 640,600',
];

/** Recentre the traced pixel coordinates on the socket. */
const parse = (s: string): P[] =>
  s.split(' ').map((pair) => {
    const [x, y] = pair.split(',').map(Number);
    return [x - 400, y - 440];
  });

const PRISMS = BLOCKS.map((b) => ({ depth: b.depth, outline: parse(b.points) }));
const CRACK_LINES = CRACKS.map(parse);
const SOCKET: P[] = Array.from({ length: 40 }, (_, i) => {
  const a = (i / 40) * Math.PI * 2;
  return [Math.cos(a) * 192, 8 + Math.sin(a) * 192];
});

/**
 * The canvas is much larger than the resting relic (see .emblem-cube-canvas): perspective, the
 * break-apart push, gyro lean and flying grains all need room, or they get visibly cut off.
 * These three mirror the CSS, in multiples of the .emblem-cube-wrap width.
 */
const WIDE = 1.8;
const ABOVE = 1.35;
const BELOW = 0.95;
const TALL = (ABOVE + BELOW) / WIDE;
/** Seconds after zero until the relic is fully breaking apart. */
const BREAK_SEC = 6;

/** Cheap deterministic noise in 0..1. */
const noise = (n: number) => {
  const v = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return v - Math.floor(v);
};

const SPIN_SEC = 26;
const TILT = 0.2;
const FOCAL = 1500;
const FRAME_MS = 1000 / (LOW_POWER ? 20 : 30);

/**
 * Fake-3D relic: the rotation maths runs here and the result is painted as flat polygons
 * on one small 2D canvas at 30fps. No WebGL and no CSS 3D transforms, so phones cope.
 */
export function RuinCube({ zero = false }: { zero?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const zeroRef = useRef(zero);
  zeroRef.current = zero;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let raf = 0;
    let last = 0;
    let zeroAt = 0;
    // snapshot of the solid relic; grains are cut out of it
    const copy = document.createElement('canvas');
    const copyCtx = copy.getContext('2d');
    // vertical grille, built once and stamped with a single fill
    const stripe = document.createElement('canvas');
    stripe.width = 3;
    stripe.height = 1;
    const stripeCtx = stripe.getContext('2d');
    if (stripeCtx) {
      stripeCtx.fillStyle = 'rgba(0,0,0,0.6)';
      stripeCtx.fillRect(0, 0, 1, 1);
    }
    const grille = ctx.createPattern(stripe, 'repeat');
    let leanX = 0;
    let leanY = 0;    /** Crystals released this frame: x, y, radius, age, seed. */
    const crystals: [number, number, number, number, number][] = [];

    /**
     * One glassy ice crystal (PV 7.3, 2:51): an octahedron whose middle ridge slides across as it
     * spins, so it reads as tumbling in 3D. Four facets in different blues, pale edges, and a
     * rainbow rim on some.
     */
    const crystal = (x: number, y: number, r: number, spin: number, seed: number, a: number) => {
      const ridge = Math.sin(spin) * r * 0.55;
      const halfW = r * (0.62 + 0.18 * Math.cos(spin * 0.6));
      const tip = r * 1.15;
      const lean = Math.sin(spin * 0.4 + seed) * 0.6;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(lean);
      const facets: [number, number, number, string, number][] = [
        [-halfW, -tip, 1, '206,238,255', 0.72],
        [halfW, -tip, 1, '126,196,250', 0.62],
        [-halfW, tip * 0.9, 1, '96,160,235', 0.58],
        [halfW, tip * 0.9, 1, '70,128,220', 0.6],
      ];
      for (const [side, end, , rgb, alpha] of facets) {
        ctx.beginPath();
        ctx.moveTo(0, end);
        ctx.lineTo(side, 0);
        ctx.lineTo(ridge, 0);
        ctx.closePath();
        ctx.fillStyle = `rgba(${rgb},${(alpha * a).toFixed(3)})`;
        ctx.fill();
      }
      // the far side of the girdle shows through the glass
      ctx.strokeStyle = `rgba(228,246,255,${(0.75 * a).toFixed(3)})`;
      ctx.lineWidth = Math.max(1, r * 0.05);
      ctx.beginPath();
      ctx.moveTo(0, -tip);
      ctx.lineTo(halfW, 0);
      ctx.lineTo(0, tip * 0.9);
      ctx.lineTo(-halfW, 0);
      ctx.closePath();
      ctx.moveTo(0, -tip);
      ctx.lineTo(ridge, 0);
      ctx.lineTo(0, tip * 0.9);
      ctx.moveTo(-halfW, 0);
      ctx.lineTo(halfW, 0);
      ctx.stroke();
      if (noise(seed + 8.8) < 0.4) {
        const hue = (seed * 47 + spin * 40) % 360;
        ctx.strokeStyle = `hsla(${hue.toFixed(0)},100%,80%,${(0.55 * a).toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(0, -tip);
        ctx.lineTo(-halfW, 0);
        ctx.stroke();
      }
      ctx.restore();
    };

    /** After zero: grains leave holes in the relic, rise, thin out and fade (same idea as the digits). */
    const disintegrate = (
      now: number,
      stage: number,
      box: { left: number; top: number; right: number; bottom: number },
      amount: number,
    ) => {
      if (!copyCtx) return;
      if (copy.width !== canvas.width || copy.height !== canvas.height) {
        copy.width = canvas.width;
        copy.height = canvas.height;
      }
      copyCtx.clearRect(0, 0, copy.width, copy.height);
      copyCtx.drawImage(canvas, 0, 0);

      const cell = LOW_POWER ? Math.max(5, Math.round(stage / 60)) : Math.max(4, Math.round(stage / 86));
      // the grid is anchored to the canvas, so cells don't swim while the relic turns
      const left = Math.floor(box.left / cell);
      const first = Math.floor(box.top / cell);
      const height = Math.max(1, box.bottom - box.top);
      const flights: [number, number, number, number][] = [];
      for (let gy = first; gy * cell < box.bottom; gy++) {
        const y = gy * cell;
        // 1 at the crown of the relic, 0 at its foot
        const near = Math.max(0, Math.min(1, 1 - (y - box.top) / height));
        const chance = amount * (0.04 + 0.7 * near * near);
        for (let gx = left; gx * cell < box.right; gx++) {
          const x = gx * cell;
          const seed = gx * 17.31 + gy * 91.7;
          const clock = (now / 1000) * (0.22 + 0.22 * noise(seed)) + noise(seed + 3.3);
          const life = Math.floor(clock);
          if (noise(seed + life * 5.7) > chance) continue;
          const age = clock - life;
          ctx.clearRect(x, y, cell, cell);
          flights.push([x, y, age, seed]);
        }
      }
      // draw the flying grains only after every hole is cut, so no hole erases a grain
      for (const [x, y, age, seed] of flights) {
        const lift = stage * (0.06 * age + 0.4 * age * age) * (0.6 + 0.8 * noise(seed + 9.1));
        // about a third of the grains turn into tumbling ice crystals (PV 7.3), the rest stay streaks
        const kind = noise(seed + 2.2);
        if (kind < 0.14) {
          // a few large crystals and more small ones; drawn after the grille so they stay clear glass
          const big = false;
          const r = stage * (big ? 0.025 + 0.05 * noise(seed + 4.4) : 0.008 + 0.012 * noise(seed + 4.4));
          crystals.push([x + cell / 2 + Math.sin(seed) * stage * 0.35 * age, y - lift * (big ? 0.6 : 0.8), r, age, seed]);
          continue;
        }
        const w = cell * (1 - age * 0.65);
        const h = cell * (1 + age * 5);
        ctx.globalAlpha = Math.pow(1 - age, 1.1);
        ctx.drawImage(copy, x, y, cell, cell, x + Math.sin(age * 4 + seed) * cell * age, y - lift, w, h);
      }
      ctx.globalAlpha = 1;
    };

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < FRAME_MS - 2) return;
      last = now;

      // 1 device pixel per CSS pixel is plenty behind the grille
      const size = Math.max(1, canvas.clientWidth);
      const tall = Math.round(size * TALL);
      if (canvas.width !== size || canvas.height !== tall) {
        canvas.width = size;
        canvas.height = tall;
      }
      // the relic stays centred on the stage, which sits low in this oversized canvas
      const stage = size / WIDE;
      const cy = stage * ABOVE;
      const unit = stage * (0.51 / 440);
      // tilting the phone turns the relic a little, on top of its own spin
      leanX += (tilt.x - leanX) * 0.12;
      leanY += (tilt.y - leanY) * 0.12;
      const angle = reduced ? 0 : (now / 1000 / SPIN_SEC) * Math.PI * 2 + leanX * 0.6;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const ct = Math.cos(TILT + leanY * 0.18);
      const st = Math.sin(TILT + leanY * 0.18);
      const red = zeroRef.current;
      const ink = red ? '255,128,112' : '218,224,242';
      if (!red) zeroAt = 0;
      else if (!zeroAt) zeroAt = now;      const broken = red && !reduced ? Math.min(1, (now - zeroAt) / 1000 / BREAK_SEC) : 0;

      // spin around the vertical axis, tilt slightly, then apply perspective
      const project = (x: number, y: number, z: number): [number, number, number] => {
        const rx = x * cos + z * sin;
        const rz = -x * sin + z * cos;
        const ry = y * ct - rz * st;
        const depth = y * st + rz * ct;
        const k = (FOCAL / (FOCAL - depth)) * unit;
        return [size / 2 + rx * k, cy + ry * k, depth];
      };

      const trace = (pts: [number, number, number][], close = true) => {
        ctx.beginPath();
        pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
        if (close) ctx.closePath();
      };

      const faces: { pts: [number, number, number][]; z: number; light: number }[] = [];
      const addFace = (pts: [number, number, number][], light: number) =>
        faces.push({ pts, light, z: pts.reduce((sum, p) => sum + p[2], 0) / pts.length });

      for (const [index, prism] of PRISMS.entries()) {
        const { depth } = prism;
        // after zero the blocks pull apart from the centre and bob out of step
        const mx = prism.outline.reduce((sum, p) => sum + p[0], 0) / prism.outline.length;
        const my = prism.outline.reduce((sum, p) => sum + p[1], 0) / prism.outline.length;
        const push = broken * (0.16 + 0.04 * Math.sin(now / 900 + index * 1.9));
        const outline: P[] = prism.outline.map(([x, y]) => [x + mx * push, y + my * push]);
        addFace(outline.map(([x, y]) => project(x, y, depth)), 0.12 + 0.26 * Math.max(0, cos));
        addFace(outline.map(([x, y]) => project(x, y, -depth)), 0.12 + 0.26 * Math.max(0, -cos));
        outline.forEach(([x1, y1], i) => {
          const [x2, y2] = outline[(i + 1) % outline.length];
          // side-wall brightness from its normal against a light coming from the upper left
          const len = Math.hypot(x2 - x1, y2 - y1) || 1;
          const nx = (y2 - y1) / len;
          const ny = -(x2 - x1) / len;
          const lit = Math.max(0, -(nx * cos) * 0.6 - ny * 0.7);
          addFace(
            [project(x1, y1, depth), project(x2, y2, depth), project(x2, y2, -depth), project(x1, y1, -depth)],
            0.06 + 0.3 * lit,
          );
        });
      }

      ctx.clearRect(0, 0, size, tall);
      ctx.lineJoin = 'round';
      faces.sort((a, b) => a.z - b.z); // painter's algorithm: far faces first
      ctx.lineWidth = 1;
      for (const face of faces) {
        trace(face.pts);
        ctx.fillStyle = red ? 'rgba(52,12,16,0.5)' : 'rgba(34,38,54,0.5)';
        ctx.fill();
        ctx.fillStyle = `rgba(${ink},${face.light.toFixed(3)})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${ink},0.16)`;
        ctx.stroke();
      }

      // socket and cracks on whichever side faces the viewer
      const side = cos >= 0 ? 1 : -1;
      const front = Math.abs(cos);
      const z = side * 197;
      trace(SOCKET.map(([x, y]) => project(x * side, y, z)));
      ctx.fillStyle = `rgba(8,10,18,${(0.7 * front).toFixed(3)})`;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = `rgba(${ink},${(0.5 * front).toFixed(3)})`;
      ctx.stroke();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = `rgba(${ink},${(0.7 * front).toFixed(3)})`;
      for (const line of CRACK_LINES) {
        trace(line.map(([x, y]) => project(x * side, y, z)), false);
        ctx.stroke();
      }

      // core glow and the vertical light line stay upright in screen space
      const mid = size / 2;
      const glow = ctx.createRadialGradient(mid, cy, 0, mid, cy, 140 * unit);
      const core = red ? '255,106,88' : '255,255,255';
      glow.addColorStop(0, `rgba(${core},0.75)`);
      glow.addColorStop(1, `rgba(${core},0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(mid - 140 * unit, cy - 140 * unit, 280 * unit, 280 * unit);
      ctx.fillStyle = `rgba(${core},0.28)`;
      ctx.fillRect(mid - 1, cy - 410 * unit, 2, 840 * unit);

      if (broken > 0) {
        const box = { left: size, top: tall, right: 0, bottom: 0 };
        for (const face of faces) {
          for (const [x, y] of face.pts) {
            box.left = Math.min(box.left, x);
            box.right = Math.max(box.right, x);
            box.top = Math.min(box.top, y);
            box.bottom = Math.max(box.bottom, y);
          }
        }
        disintegrate(now, stage, box, broken);
      }

      // fine vertical grille cut out of the relic only
      ctx.globalCompositeOperation = 'destination-out';
      if (grille) {
        ctx.fillStyle = grille;
        ctx.fillRect(0, 0, size, tall);
      }
      ctx.globalCompositeOperation = 'source-over';

      // small crystals shed by the grains, then the swirling ring (PV 7.3, 2:51)
      for (const [x, y, r, age, seed] of crystals) {
        crystal(x, y, r, age * (3 + 3 * noise(seed + 6.1)) + seed, seed, Math.min(1, age * 6) * Math.pow(1 - age, 1.1));
      }
      if (broken > 0) {
        const t = reduced ? 0 : now / 1000;
        const count = LOW_POWER ? 14 : 26;
        for (let i = 0; i < count; i++) {
          // each crystal flies in from further out, staggered, and settles onto its orbit
          const appear = Math.max(0, Math.min(1, (broken - noise(i * 6.6) * 0.5) / 0.22));
          if (appear <= 0) continue;
          const enter = 1 - Math.pow(1 - appear, 3);
          const angle = noise(i * 3.1) * Math.PI * 2 + t * (0.3 + 0.18 * noise(i * 5.7)) - (1 - enter) * 1.6;
          const rx = stage * (0.45 + 0.4 * noise(i * 1.9)) * (1 + (1 - enter) * 0.9);
          const depth = Math.sin(angle);
          const x = size / 2 + Math.cos(angle) * rx;
          const y = cy - stage * (0.05 + 0.2 * noise(i * 8.3)) + depth * rx * 0.28;
          const r = stage * (0.016 + 0.04 * noise(i * 4.2)) * (0.8 + 0.3 * depth) * (0.4 + 0.6 * enter);
          crystal(x, y, r, t * (0.8 + noise(i * 2.2)) + i, i * 7.7, appear * (0.65 + 0.35 * depth));
        }
      }
      crystals.length = 0;
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={ref} className="emblem-cube-canvas" />;
}
