import { useEffect, useRef } from 'react';

/**
 * Canvas layer for the opening sequence: rising vertical pillars, square-dashed columns,
 * radial warp streaks, and prismatic starburst slivers before the countdown materializes.
 */
export function Streaks({ stage, reduced }: { stage: number; reduced: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef(stage);
  stageRef.current = stage;

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || reduced) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let w = 0;
    let h = 0;
    let frame = 0;

    const resize = () => {
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.max(1, Math.round(w * dpr));
      canvas.height = Math.max(1, Math.round(h * dpr));
    };

    const lines = Array.from({ length: 48 }, (_, i) => ({
      x: i > 34 ? 0.72 + Math.random() * 0.25 : Math.random(),
      y: Math.random(),
      len: 0.08 + Math.random() * 0.28,
      v: 0.0008 + Math.random() * 0.0022,
      a: 0.22 + Math.random() * 0.58,
      dash: i > 34 || Math.random() > 0.48,
      thick: i > 38 ? 2.8 + Math.random() * 2.2 : 1.1 + Math.random() * 1.4,
    }));

    const rays = Array.from({ length: 165 }, () => ({
      ang: Math.random() * Math.PI * 2,
      r: Math.random(),
      v: 0.008 + Math.random() * 0.022,
      hue: Math.random(),
    }));

    const tick = () => {
      const st = stageRef.current;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      if (st >= 2 && st <= 5) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const line of lines) {
          line.y -= line.v * (st >= 4 ? 4.2 : 1);
          if (line.y + line.len < 0) {
            line.y = 1.04;
            line.x = Math.random();
          }
          const a = line.a * (st >= 4 ? 0.95 : 0.6);
          const x = line.x * w;
          const y = line.y * h;
          const len = line.len * h;

          if (line.dash) {
            const pitch = line.thick > 2 ? 12 : 9;
            const dashH = line.thick > 2 ? 6 : 4;
            for (let d = 0; d < len; d += pitch) {
              const fade = Math.sin(Math.PI * (d / len));
              ctx.fillStyle = `rgba(228,238,255,${(a * fade).toFixed(3)})`;
              ctx.fillRect(x, y + d, line.thick, dashH);
            }
          } else {
            const grad = ctx.createLinearGradient(0, y, 0, y + len);
            grad.addColorStop(0, 'rgba(228,238,255,0)');
            grad.addColorStop(0.5, `rgba(228,238,255,${a.toFixed(3)})`);
            grad.addColorStop(1, 'rgba(228,238,255,0)');
            ctx.fillStyle = grad;
            ctx.fillRect(x, y, line.thick, len);
          }
        }
        ctx.restore();
      }

      if (st >= 4 && st <= 5) {
        const cx = w / 2;
        const cy = h * 0.46;
        const max = Math.hypot(w, h) * 0.65;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const ray of rays) {
          ray.r += ray.v * (st === 5 ? 2.4 : 1);
          if (ray.r > 1) {
            ray.r = 0.04;
            ray.ang = Math.random() * Math.PI * 2;
          }
          const r0 = ray.r * max;
          const r1 = r0 + 45 + ray.r * 190;
          const col =
            ray.hue > 0.82
              ? '255,175,208'
              : ray.hue > 0.65
                ? '165,218,255'
                : ray.hue > 0.5
                  ? '255,226,158'
                  : '255,255,255';
          ctx.strokeStyle = `rgba(${col},${0.24 + ray.r * 0.6})`;
          ctx.lineWidth = 1.2 + ray.r * 3.8;
          ctx.beginPath();
          ctx.moveTo(cx + Math.cos(ray.ang) * r0, cy + Math.sin(ray.ang) * r0);
          ctx.lineTo(cx + Math.cos(ray.ang) * r1, cy + Math.sin(ray.ang) * r1);
          ctx.stroke();
        }

        // Sharp vertical pixel-sort glitch bars during stage 4-5 starburst
        const sliceCount = st === 5 ? 18 : 8;
        for (let i = 0; i < sliceCount; i++) {
          const sx = Math.random() * w;
          const sy = Math.random() * h * 0.7;
          const sw = 2 + Math.random() * 8;
          const sh = h * (0.12 + Math.random() * 0.34);
          ctx.fillStyle = `rgba(255,255,255,${(0.22 + Math.random() * 0.45).toFixed(3)})`;
          ctx.fillRect(sx, sy, sw, sh);
        }
        ctx.restore();
      }

      frame = requestAnimationFrame(tick);
    };

    resize();
    frame = requestAnimationFrame(tick);
    window.addEventListener('resize', resize);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
    };
  }, [reduced]);

  return <canvas ref={ref} className="absolute inset-0 h-full w-full" aria-hidden />;
}
