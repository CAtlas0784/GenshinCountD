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
} from '../components/stage/segmentFont.js';
import { dissolveLevel, formatTimer } from './time.js';

const W = 1200;
const H = 630;
const CX = W / 2;
const CY = H / 2;

function hRand(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function ptsToStr(poly: [number, number][]): string {
  return poly.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

function starPolygonPath(cx: number, cy: number, r: number, core = 0.1): string {
  const rx = r * core;
  const ry = r * core;
  return [
    `M ${cx.toFixed(1)} ${(cy - r).toFixed(1)}`,
    `Q ${(cx + rx * 0.25).toFixed(1)} ${(cy - ry * 0.25).toFixed(1)} ${(cx + r).toFixed(1)} ${cy.toFixed(1)}`,
    `Q ${(cx + rx * 0.25).toFixed(1)} ${(cy + ry * 0.25).toFixed(1)} ${cx.toFixed(1)} ${(cy + r).toFixed(1)}`,
    `Q ${(cx - rx * 0.25).toFixed(1)} ${(cy + ry * 0.25).toFixed(1)} ${(cx - r).toFixed(1)} ${cy.toFixed(1)}`,
    `Q ${(cx - rx * 0.25).toFixed(1)} ${(cy - ry * 0.25).toFixed(1)} ${cx.toFixed(1)} ${(cy - r).toFixed(1)}`,
    'Z',
  ].join(' ');
}

/**
 * Render a 1200x630 Open Graph SVG matching the live Genshin 7.3 celestial stage:
 * obsidian nebula sky, faceted Ruin Emblem behind vertical grille lines, warm/crimson eclipse arc,
 * constellation horizon ruler + waveform spectrum + star diamonds, and eroded 7-segment timer.
 */
export function buildOgBannerSvg(opts: {
  remainingMs: number;
  versionLabel: string;
  releaseLabel: string;
}): string {
  const zero = opts.remainingMs <= 0;
  const displayText = zero ? '00:00:00:00' : formatTimer(opts.remainingMs);
  const dissolve = zero ? 0.96 : dissolveLevel(opts.remainingMs);
  const redMode = zero;

  const digitCount = displayText.replace(/:/g, '').length || 8;
  const dh = Math.min(86, Math.max(54, (W * 0.44) / 5.86));
  const dw = dh * CELL.digit;
  const colonW = dh * CELL.colon;
  const gap = dh * CELL.gap;
  const colonCount = (displayText.match(/:/g) ?? []).length || 3;
  const totalW = digitCount * dw + colonCount * colonW + (digitCount + colonCount - 1) * gap;
  const rulerW = W * 0.88;
  const startX = CX - totalW / 2;
  const originY = CY - dh / 2;
  const s = dh / GLYPH_H;

  const slots: { x: number; w: number; ch: string; isColon: boolean }[] = [];
  let cursor = startX;
  for (const ch of displayText) {
    const isColon = ch === ':';
    const sw = isColon ? colonW : dw;
    slots.push({ x: cursor, w: sw, ch, isColon });
    cursor += sw + gap;
  }

  // Background stars & subtle vertical light pillars
  const starNodes: string[] = [];
  for (let i = 0; i < 42; i++) {
    const sx = hRand(i * 7.1) * W;
    const sy = hRand(i * 13.7 + 2) * H;
    const r = 0.65 + hRand(i * 19.3) * 1.15;
    const op = 0.25 + hRand(i * 5.9) * 0.62;
    starNodes.push(
      `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${r.toFixed(2)}" fill="${
        redMode && i % 4 === 0 ? '#ff9e96' : '#dcebff'
      }" fill-opacity="${op.toFixed(2)}" />`,
    );
  }

  const pillarNodes: string[] = [];
  for (let i = 0; i < 16; i++) {
    let xFrac = hRand(i * 11.7 + 1.3);
    if (xFrac > 0.26 && xFrac < 0.74) {
      xFrac = i % 2 === 0 ? xFrac * 0.24 : 0.76 + (xFrac - 0.5) * 0.48;
    }
    const px = xFrac * W;
    const py = hRand(i * 23.1) * H * 0.75;
    const len = H * (0.18 + hRand(i * 4.3) * 0.34);
    const pw = i % 3 === 0 ? 2.4 : 1.0;
    const op = i % 3 === 0 ? 0.28 : 0.12;
    pillarNodes.push(
      `<rect x="${px.toFixed(1)}" y="${py.toFixed(1)}" width="${pw}" height="${len.toFixed(
        1,
      )}" fill="url(#pillarGrad)" fill-opacity="${op.toFixed(2)}" />`,
    );
  }

  // Horizontal constellation wave + 6 glowing 4-point star diamonds
  const innerX = totalW / 2 + dh * 0.52;
  const outerX = (rulerW / 2) * 0.94;
  const midX = innerX + (outerX - innerX) * 0.52;
  const wingLen = Math.max(20, outerX - innerX);
  const waveInk = redMode ? '#ff5646' : '#d8e8ff';
  const waveLines: string[] = [];
  for (let d = 0; d <= wingLen; d += 3.2) {
    const u = d / wingLen;
    const env = Math.sin(Math.min(1, u * 1.45) * Math.PI * 0.5) * Math.pow(1 - u, 1.35);
    const wave =
      0.38 + 0.62 * Math.abs(Math.sin(d * 0.18 + 0.8) * 0.55 + Math.cos(d * 0.44 - 0.5) * 0.45);
    const n = hRand(Math.round(d / 3.2) * 9.17 + 1.4);
    const spikeH = (2.2 + n * 18 + wave * 15) * env * (redMode ? 1.2 : 1);
    const a = (0.18 + env * 0.58).toFixed(2);
    const lx = CX - innerX - d;
    const rx = CX + innerX + d;
    const yTop = CY - spikeH;
    const sh = spikeH * 2;
    waveLines.push(
      `<rect x="${lx.toFixed(1)}" y="${yTop.toFixed(1)}" width="1.2" height="${sh.toFixed(
        1,
      )}" fill="${waveInk}" fill-opacity="${a}" />`,
      `<rect x="${rx.toFixed(1)}" y="${yTop.toFixed(1)}" width="1.2" height="${sh.toFixed(
        1,
      )}" fill="${waveInk}" fill-opacity="${a}" />`,
    );
  }

  const rulerStars: [number, number][] = [
    [-innerX, dh * 0.23],
    [innerX, dh * 0.23],
    [-midX, dh * 0.14],
    [midX, dh * 0.14],
    [-outerX, dh * 0.2],
    [outerX, dh * 0.2],
  ];
  const starMarks = rulerStars
    .map(([dx, r]) => {
      const sx = CX + dx;
      const haloR = r * 2.5;
      return [
        `<circle cx="${sx.toFixed(1)}" cy="${CY}" r="${haloR.toFixed(
          1,
        )}" fill="url(#starGlow)" />`,
        `<path d="${starPolygonPath(sx, CY, r, 0.11)}" fill="#ffffff" fill-opacity="0.96" />`,
      ].join('');
    })
    .join('');

  // Digits, colons, glow layers, bevel groove, core, and rising erode shards/filaments
  const ghostNodes: string[] = [];
  const haloNodes: string[] = [];
  const faceNodes: string[] = [];
  const grooveNodes: string[] = [];
  const coreNodes: string[] = [];
  const shardNodes: string[] = [];

  for (let idx = 0; idx < slots.length; idx++) {
    const slot = slots[idx];
    if (slot.isColon) {
      const scaleX = slot.w / 24;
      const scaleY = dh / GLYPH_H;
      const dotW = COLON_MATRIX.width * scaleX;
      const dotH = COLON_MATRIX.height * scaleY;
      const cellW = dotW / COLON_MATRIX.cols;
      const cellH = dotH / COLON_MATRIX.rows;
      for (const [cx0, cy0] of COLON_DOTS) {
        const mx = slot.x + (cx0 - 50) * scaleX + slot.w / 2 - dotW / 2;
        const my = originY + cy0 * scaleY - dotH / 2;
        haloNodes.push(
          `<rect x="${(mx - 1).toFixed(1)}" y="${(my - 1).toFixed(1)}" width="${(dotW + 2).toFixed(
            1,
          )}" height="${(dotH + 2).toFixed(1)}" rx="2" fill="${
            redMode ? '#ff3828' : '#b8dcff'
          }" />`,
        );
        for (let r = 0; r < COLON_MATRIX.rows; r++) {
          for (let c = 0; c < COLON_MATRIX.cols; c++) {
            const x = mx + c * cellW;
            const y = my + r * cellH;
            faceNodes.push(
              `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(cellW * 0.72).toFixed(
                1,
              )}" height="${(cellH * 0.72).toFixed(1)}" fill="url(#segGrad)" />`,
            );
          }
        }
      }
      continue;
    }

    const transform = `translate(${slot.x.toFixed(2)},${originY.toFixed(2)}) scale(${s.toFixed(4)},${s.toFixed(4)})`;
    ghostNodes.push(
      `<g transform="${transform}">${ALL_SEGMENTS.map(
        (seg) => `<polygon points="${ptsToStr(SEGMENT_POLYGONS[seg])}" />`,
      ).join('')}</g>`,
    );

    const lit = litSegments(slot.ch);
    if (lit.length === 0) continue;

    haloNodes.push(
      `<g transform="${transform}">${lit
        .map((seg) => `<polygon points="${ptsToStr(SEGMENT_POLYGONS[seg])}" />`)
        .join('')}</g>`,
    );
    faceNodes.push(
      `<g transform="${transform}">${lit
        .map((seg) => `<polygon points="${ptsToStr(SEGMENT_POLYGONS[seg])}" />`)
        .join('')}</g>`,
    );
    grooveNodes.push(
      `<g transform="${transform}">${lit
        .map((seg) => `<polygon points="${ptsToStr(SEGMENT_GROOVE[seg])}" />`)
        .join('')}</g>`,
    );
    coreNodes.push(
      `<g transform="${transform}">${lit
        .map((seg) => `<polygon points="${ptsToStr(SEGMENT_CORE[seg])}" />`)
        .join('')}</g>`,
    );

    // Deterministic rising dissolve wisps + floating shards from lit top edges (a, f, b)
    const topSegs = lit.filter((seg) => seg === 'a' || seg === 'f' || seg === 'b');
    const streakCount = Math.round(12 + dissolve * 20);
    for (let k = 0; k < streakCount; k++) {
      const seg = topSegs[k % Math.max(1, topSegs.length)];
      if (!seg) break;
      const poly = SEGMENT_POLYGONS[seg];
      const minX = Math.min(...poly.map((p) => p[0]));
      const maxX = Math.max(...poly.map((p) => p[0]));
      const minY = Math.min(...poly.map((p) => p[1]));
      const rx = minX + hRand(idx * 31.7 + k * 7.3) * (maxX - minX);
      const x = slot.x + rx * s;
      const y0 = originY + (minY + 2) * s;
      const len = dh * (0.14 + dissolve * 0.42) * (0.28 + 0.72 * hRand(idx * 17 + k * 13.1));
      const sw = k % 4 === 0 ? 1.8 : 1.05;
      const op = (0.22 + hRand(k * 9.3 + idx) * 0.56).toFixed(2);
      shardNodes.push(
        `<rect x="${x.toFixed(1)}" y="${(y0 - len).toFixed(1)}" width="${sw}" height="${len.toFixed(
          1,
        )}" fill="url(#bleedGrad)" fill-opacity="${op}" />`,
      );
      if (k % 5 === 0) {
        const sy = y0 - len * (0.65 + hRand(k * 3.7) * 0.65);
        shardNodes.push(
          `<rect x="${(x - 0.5).toFixed(1)}" y="${sy.toFixed(1)}" width="2.2" height="3.2" fill="${
            redMode ? '#ffcac2' : '#ffffff'
          }" fill-opacity="0.82" />`,
        );
      }
    }
  }

  const releaseText = zero ? 'THE UPDATE IS LIVE' : opts.releaseLabel;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="skyBg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#06070d" />
      <stop offset="48%" stop-color="#0b0d17" />
      <stop offset="100%" stop-color="#06070f" />
    </linearGradient>

    <radialGradient id="centerNebula" cx="50%" cy="49%" r="54%">
      <stop offset="0%" stop-color="${redMode ? '#48131a' : '#263455'}" stop-opacity="0.34" />
      <stop offset="56%" stop-color="${redMode ? '#1c090e' : '#12192b'}" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#05060a" stop-opacity="0" />
    </radialGradient>

    <radialGradient id="auroraBottom" cx="50%" cy="100%" r="72%">
      <stop offset="0%" stop-color="${redMode ? '#cf242c' : '#3d7ff0'}" stop-opacity="0.42" />
      <stop offset="55%" stop-color="${redMode ? '#741018' : '#204596'}" stop-opacity="0.18" />
      <stop offset="100%" stop-color="#05060a" stop-opacity="0" />
    </radialGradient>

    <radialGradient id="emblemGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${redMode ? '#ff5244' : '#c2d8f8'}" stop-opacity="0.22" />
      <stop offset="48%" stop-color="${redMode ? '#9c1c16' : '#5874ad'}" stop-opacity="0.1" />
      <stop offset="100%" stop-color="#05060a" stop-opacity="0" />
    </radialGradient>

    <radialGradient id="warmArc" cx="50%" cy="94%" r="58%">
      <stop offset="0%" stop-color="${redMode ? '#ff644e' : '#ffbe7c'}" stop-opacity="0.44" />
      <stop offset="44%" stop-color="${redMode ? '#d83028' : '#96bce8'}" stop-opacity="0.16" />
      <stop offset="100%" stop-color="#05060a" stop-opacity="0" />
    </radialGradient>

    <radialGradient id="cubeCoreMist" cx="50%" cy="46%" r="52%">
      <stop offset="0%" stop-color="${redMode ? '#ff5848' : '#ffffff'}" stop-opacity="${redMode ? '0.65' : '0.45'}" />
      <stop offset="50%" stop-color="${redMode ? '#a81c14' : '#c8d6ee'}" stop-opacity="${redMode ? '0.35' : '0.18'}" />
      <stop offset="100%" stop-color="#090c14" stop-opacity="0" />
    </radialGradient>

    <linearGradient id="cubeStoneA" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${redMode ? '#b0484e' : '#858fa4'}" stop-opacity="0.45" />
      <stop offset="55%" stop-color="${redMode ? '#612228' : '#464d5e'}" stop-opacity="0.4" />
      <stop offset="100%" stop-color="#1b202b" stop-opacity="0.34" />
    </linearGradient>

    <linearGradient id="cubeStoneB" x1="1" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${redMode ? '#c4585c' : '#9aa4b8'}" stop-opacity="0.42" />
      <stop offset="50%" stop-color="${redMode ? '#6d262c' : '#565e70'}" stop-opacity="0.36" />
      <stop offset="100%" stop-color="#232936" stop-opacity="0.32" />
    </linearGradient>

    <linearGradient id="pillarGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${redMode ? '#ff6454' : '#d8e8ff'}" stop-opacity="0" />
      <stop offset="50%" stop-color="${redMode ? '#ff7c6e' : '#edf6ff'}" stop-opacity="1" />
      <stop offset="100%" stop-color="${redMode ? '#ff6454' : '#d8e8ff'}" stop-opacity="0" />
    </linearGradient>

    <linearGradient id="rulerGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${waveInk}" stop-opacity="0" />
      <stop offset="12%" stop-color="${waveInk}" stop-opacity="0.52" />
      <stop offset="28%" stop-color="#ffffff" stop-opacity="0.72" />
      <stop offset="50%" stop-color="${waveInk}" stop-opacity="0.16" />
      <stop offset="72%" stop-color="#ffffff" stop-opacity="0.72" />
      <stop offset="88%" stop-color="${waveInk}" stop-opacity="0.52" />
      <stop offset="100%" stop-color="${waveInk}" stop-opacity="0" />
    </linearGradient>

    <radialGradient id="starGlow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${redMode ? '#ff6050' : '#d2e6ff'}" stop-opacity="0.55" />
      <stop offset="42%" stop-color="${redMode ? '#ff6050' : '#a6d0ff'}" stop-opacity="0.16" />
      <stop offset="100%" stop-color="${redMode ? '#ff6050' : '#a6d0ff'}" stop-opacity="0" />
    </radialGradient>

    <linearGradient id="segGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${redMode ? '#ff9682' : '#ffffff'}" />
      <stop offset="48%" stop-color="${redMode ? '#f2241b' : '#f2f7ff'}" />
      <stop offset="100%" stop-color="${redMode ? '#980d08' : '#cfddf0'}" />
    </linearGradient>

    <linearGradient id="bleedGrad" x1="0" y1="1" x2="0" y2="0">
      <stop offset="0%" stop-color="${redMode ? '#ffd2c4' : '#ffffff'}" stop-opacity="0.9" />
      <stop offset="42%" stop-color="${redMode ? '#ff6854' : '#d2e6ff'}" stop-opacity="0.65" />
      <stop offset="100%" stop-color="${redMode ? '#ff6854' : '#d2e6ff'}" stop-opacity="0" />
    </linearGradient>

    <pattern id="emblemGrille" width="3.5" height="4" patternUnits="userSpaceOnUse">
      <rect width="1.5" height="4" fill="#06070d" fill-opacity="0.82" />
    </pattern>

    <filter id="haloBlur" x="-30%" y="-40%" width="160%" height="180%">
      <feGaussianBlur stdDeviation="12" />
    </filter>
    <filter id="tightGlow" x="-20%" y="-25%" width="140%" height="150%">
      <feGaussianBlur stdDeviation="4" />
    </filter>

    <radialGradient id="vignette" cx="50%" cy="50%" r="68%">
      <stop offset="44%" stop-color="#000000" stop-opacity="0" />
      <stop offset="82%" stop-color="#000000" stop-opacity="0.45" />
      <stop offset="100%" stop-color="#000000" stop-opacity="0.86" />
    </radialGradient>
  </defs>

  <!-- Atmosphere Layers -->
  <rect width="${W}" height="${H}" fill="url(#skyBg)" />
  <rect width="${W}" height="${H}" fill="url(#centerNebula)" />
  <rect y="280" width="${W}" height="350" fill="url(#auroraBottom)" />
  <polygon points="940,-180 1280,-180 860,640 520,640" fill="#cddfff" fill-opacity="0.032" />

  ${starNodes.join('\n  ')}
  ${pillarNodes.join('\n  ')}

  <!-- Ruin Emblem + Eclipse Horizon Ring -->
  <circle cx="${CX}" cy="${CY}" r="250" fill="url(#emblemGlow)" />
  <circle cx="${CX}" cy="${CY}" r="245" fill="none" stroke="${
    redMode ? 'rgba(255,110,96,0.14)' : 'rgba(205,222,248,0.1)'
  }" stroke-width="1.1" />
  <circle cx="${CX}" cy="${CY}" r="186" fill="url(#warmArc)" fill-opacity="0.65" />
  <circle cx="${CX}" cy="${CY}" r="186" fill="none" stroke="${
    redMode ? 'rgba(255,120,100,0.28)' : 'rgba(255,196,136,0.24)'
  }" stroke-width="1.2" />

  <g transform="translate(${CX}, ${CY}) scale(0.88) rotate(-12)" opacity="0.46">
    <polygon points="0,-168 156,-42 152,48 0,168 -154,44 -158,-44" fill="url(#cubeStoneA)" stroke="${
      redMode ? 'rgba(255,112,98,0.34)' : 'rgba(198,214,242,0.22)'
    }" stroke-width="1.2" />
    <polygon points="-32,-176 48,-176 74,-128 -18,-128" fill="url(#cubeStoneB)" />
    <polygon points="-164,-52 -118,-102 -84,-68 -134,-12" fill="url(#cubeStoneB)" />
    <polygon points="96,-106 168,-40 132,36 68,-24" fill="url(#cubeStoneA)" />
    <polygon points="-136,38 -76,108 -18,164 -92,116" fill="url(#cubeStoneA)" />
    <polygon points="48,118 134,54 102,112 18,168" fill="url(#cubeStoneB)" />
    <circle cx="0" cy="0" r="88" fill="rgba(10,13,22,0.72)" stroke="${
      redMode ? 'rgba(255,112,96,0.45)' : 'rgba(205,222,248,0.3)'
    }" stroke-width="1.6" />
    <circle cx="0" cy="0" r="78" fill="url(#cubeCoreMist)" />
  </g>
  <circle cx="${CX}" cy="${CY}" r="196" fill="url(#emblemGrille)" />

  <!-- Constellation Horizon Line + Mirrored Waveform + Star Diamonds -->
  <rect x="${(CX - rulerW / 2).toFixed(1)}" y="${CY - 0.6}" width="${rulerW.toFixed(
    1,
  )}" height="1.2" fill="url(#rulerGrad)" />
  ${waveLines.join('\n  ')}
  ${starMarks}

  <!-- 7-Segment Timer Ghost Skeleton -->
  <g fill="${redMode ? 'rgba(255,70,56,0.085)' : 'rgba(186,206,232,0.055)'}">
    ${ghostNodes.join('\n    ')}
  </g>

  <!-- Outer & Inner Neon Glow + Bevel Segments -->
  <g fill="${redMode ? 'rgba(255,44,32,0.7)' : 'rgba(196,226,255,0.58)'}" filter="url(#haloBlur)" opacity="0.55">
    ${haloNodes.join('\n    ')}
  </g>
  <g fill="url(#segGrad)" filter="url(#tightGlow)" opacity="0.72">
    ${faceNodes.join('\n    ')}
  </g>
  <g fill="url(#segGrad)">
    ${faceNodes.join('\n    ')}
  </g>
  <g fill="${redMode ? '#300605' : '#101521'}" opacity="0.46">
    ${grooveNodes.join('\n    ')}
  </g>
  <g fill="url(#segGrad)">
    ${coreNodes.join('\n    ')}
  </g>

  <!-- Upward Dissolving Filaments & Shards -->
  ${shardNodes.join('\n  ')}

  <!-- Stage Labels -->
  <text x="${CX}" y="68" text-anchor="middle" font-family="JetBrains Mono Variable, monospace" font-size="13" font-weight="500" letter-spacing="7.5" fill="rgba(220,234,252,0.56)">${escXml(
    opts.versionLabel,
  )}</text>
  <text x="${CX}" y="424" text-anchor="middle" font-family="JetBrains Mono Variable, monospace" font-size="12" font-weight="500" letter-spacing="${
    zero ? '5.5' : '4.2'
  }" fill="${zero ? 'rgba(255,98,80,0.88)' : 'rgba(206,222,244,0.44)'}">${escXml(
    releaseText,
  )}</text>

  <!-- Vignette Overlay -->
  <rect width="${W}" height="${H}" fill="url(#vignette)" />
</svg>`;
}
