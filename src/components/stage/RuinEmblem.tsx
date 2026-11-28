/**
 * Holographic 3D faceted cube relic & horizon ring sitting behind the timer,
 * rendered through a fine vertical grille scanline mask matching the PV visual motif.
 */
export function RuinEmblem({ tension = 0, zero = false }: { tension?: number; zero?: boolean }) {
  const warmOpacity = zero ? 0 : Math.max(0, 1 - tension * 1.45);
  const coolOpacity = zero ? 0 : Math.min(1, 0.25 + tension * 0.75);

  return (
    <div className="emblem" aria-hidden data-zero={zero ? 'true' : 'false'}>
      <div className="emblem-stage">
        <div className="emblem-glow" />

        <div className="emblem-ring-outer" />
        <div className="emblem-crescent emblem-crescent--warm" style={{ opacity: warmOpacity }} />
        <div className="emblem-crescent emblem-crescent--cool" style={{ opacity: coolOpacity }} />

        <div className="emblem-cube-wrap">
          <svg viewBox="-220 -220 440 440" className="emblem-cube-svg">
            <defs>
              <radialGradient id="cube-core-mist" cx="50%" cy="46%" r="52%">
                <stop offset="0%" stopColor={zero ? '#ff5848' : '#ffffff'} stopOpacity={zero ? '0.85' : '0.6'} />
                <stop offset="48%" stopColor={zero ? '#a81c14' : '#c8d6ee'} stopOpacity={zero ? '0.45' : '0.22'} />
                <stop offset="100%" stopColor="#090c14" stopOpacity="0" />
              </radialGradient>
              <linearGradient id="cube-stone-a" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor={zero ? '#b0484e' : '#858fa4'} stopOpacity="0.52" />
                <stop offset="55%" stopColor={zero ? '#612228' : '#464d5e'} stopOpacity="0.46" />
                <stop offset="100%" stopColor="#1b202b" stopOpacity="0.4" />
              </linearGradient>
              <linearGradient id="cube-stone-b" x1="1" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={zero ? '#c4585c' : '#9aa4b8'} stopOpacity="0.48" />
                <stop offset="50%" stopColor={zero ? '#6d262c' : '#565e70'} stopOpacity="0.42" />
                <stop offset="100%" stopColor="#232936" stopOpacity="0.38" />
              </linearGradient>
            </defs>

            <g transform="rotate(-12)">
              <polygon
                points="0,-168 156,-42 152,48 0,168 -154,44 -158,-44"
                fill="url(#cube-stone-a)"
                stroke={zero ? 'rgba(255,112,98,0.34)' : 'rgba(198,214,242,0.22)'}
                strokeWidth="1.2"
              />

              <polygon points="-32,-176 48,-176 74,-128 -18,-128" fill="url(#cube-stone-b)" />
              <polygon points="-164,-52 -118,-102 -84,-68 -134,-12" fill="url(#cube-stone-b)" />
              <polygon points="96,-106 168,-40 132,36 68,-24" fill="url(#cube-stone-a)" />
              <polygon points="-136,38 -76,108 -18,164 -92,116" fill="url(#cube-stone-a)" />
              <polygon points="48,118 134,54 102,112 18,168" fill="url(#cube-stone-b)" />

              <path
                d="M-130,-20 L-70,-20 L-70,-68 M72,-84 L118,-42 L118,22 M-94,68 L-34,68 L-34,126 M32,88 L92,88"
                fill="none"
                stroke="rgba(12,16,24,0.62)"
                strokeWidth="2.4"
              />
              <path
                d="M-128,-18 L-68,-18 L-68,-66 M74,-82 L120,-40 L120,24"
                fill="none"
                stroke={zero ? 'rgba(255,148,136,0.34)' : 'rgba(220,232,252,0.26)'}
                strokeWidth="1"
              />

              <polygon points="124,96 154,76 164,92 134,112" fill="url(#cube-stone-b)" opacity="0.7" />
              <polygon points="112,126 142,108 148,120 118,138" fill="url(#cube-stone-a)" opacity="0.55" />

              <circle
                cx="0"
                cy="0"
                r="88"
                fill="rgba(10,13,22,0.72)"
                stroke={zero ? 'rgba(255,112,96,0.45)' : 'rgba(205,222,248,0.3)'}
                strokeWidth="1.6"
              />
              <circle cx="0" cy="0" r="78" fill="url(#cube-core-mist)" />

              <path
                d="M-54,-46 A70,70 0 0,1 54,-46 M-64,14 A66,66 0 0,0 56,34"
                fill="none"
                stroke={zero ? 'rgba(255,156,142,0.48)' : 'rgba(226,238,255,0.34)'}
                strokeWidth="1.6"
              />
              <path
                d="M-42,-58 L-8,-12 L-38,48 M44,-56 L10,-8 L42,50 M0,-76 L0,76"
                fill="none"
                stroke={zero ? 'rgba(255,140,126,0.32)' : 'rgba(218,232,255,0.22)'}
                strokeWidth="1.2"
              />
            </g>
          </svg>
          <div className="emblem-grille" />
        </div>
      </div>
    </div>
  );
}
