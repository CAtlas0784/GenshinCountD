import { useEffect, useRef } from 'react';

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

const SPIN_SEC = 26;
const TILT = 0.2;
const FOCAL = 1500;
const FRAME_MS = 1000 / 30;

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

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < FRAME_MS - 2) return;
      last = now;

      // 1 device pixel per CSS pixel is plenty behind the grille
      const size = Math.max(1, canvas.clientWidth);
      if (canvas.width !== size) canvas.width = canvas.height = size;
      const unit = (size / 1.16) * (0.51 / 440);
      const angle = reduced ? 0 : (now / 1000 / SPIN_SEC) * Math.PI * 2;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const ct = Math.cos(TILT);
      const st = Math.sin(TILT);
      const red = zeroRef.current;
      const ink = red ? '255,128,112' : '218,224,242';

      // spin around the vertical axis, tilt slightly, then apply perspective
      const project = (x: number, y: number, z: number): [number, number, number] => {
        const rx = x * cos + z * sin;
        const rz = -x * sin + z * cos;
        const ry = y * ct - rz * st;
        const depth = y * st + rz * ct;
        const k = (FOCAL / (FOCAL - depth)) * unit;
        return [size / 2 + rx * k, size / 2 + ry * k, depth];
      };

      const trace = (pts: [number, number, number][], close = true) => {
        ctx.beginPath();
        pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
        if (close) ctx.closePath();
      };

      const faces: { pts: [number, number, number][]; z: number; light: number }[] = [];
      const addFace = (pts: [number, number, number][], light: number) =>
        faces.push({ pts, light, z: pts.reduce((sum, p) => sum + p[2], 0) / pts.length });

      for (const { depth, outline } of PRISMS) {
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

      ctx.clearRect(0, 0, size, size);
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
      const glow = ctx.createRadialGradient(mid, mid, 0, mid, mid, 140 * unit);
      const core = red ? '255,106,88' : '255,255,255';
      glow.addColorStop(0, `rgba(${core},0.75)`);
      glow.addColorStop(1, `rgba(${core},0)`);
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = `rgba(${core},0.28)`;
      ctx.fillRect(mid - 1, mid - 410 * unit, 2, 840 * unit);

      // fine vertical grille cut out of the relic only
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      for (let x = 0; x < size; x += 3) ctx.fillRect(x, 0, 1, size);
      ctx.globalCompositeOperation = 'source-over';
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={ref} className="emblem-cube-canvas" />;
}
