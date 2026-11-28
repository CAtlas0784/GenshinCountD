/**
 * Seven-segment geometry with chamfered ends, inner bevel inset, and dot-grid colon data.
 * Coordinates live in a 100x180 glyph box so segments scale cleanly on canvas at any zoom level.
 */

export type Segment = 'a' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g';

export const GLYPH_W = 100;
export const GLYPH_H = 180;

const T = 20;
const C = 9;
const X0 = 14;
const X1 = 86;

function horizontal(y: number, x0 = X0, x1 = X1, t = T, c = C): [number, number][] {
  return [
    [x0 + c, y - t / 2],
    [x1 - c, y - t / 2],
    [x1, y],
    [x1 - c, y + t / 2],
    [x0 + c, y + t / 2],
    [x0, y],
  ];
}

function vertical(x: number, y0: number, y1: number, t = T, c = C): [number, number][] {
  return [
    [x, y0],
    [x + t / 2, y0 + c],
    [x + t / 2, y1 - c],
    [x, y1],
    [x - t / 2, y1 - c],
    [x - t / 2, y0 + c],
  ];
}

export const SEGMENT_POLYGONS: Record<Segment, [number, number][]> = {
  a: horizontal(15),
  g: horizontal(90),
  d: horizontal(165),
  f: vertical(X0, 19, 86),
  b: vertical(X1, 19, 86),
  e: vertical(X0, 94, 161),
  c: vertical(X1, 94, 161),
};

/**
 * Slightly inset polygons used for the inner dark seam and LED dot-matrix core,
 * matching the beveled mechanical segments seen in zoomed PV frames.
 */
function insetSegment(poly: [number, number][], amount: number): [number, number][] {
  let cx = 0;
  let cy = 0;
  for (const [x, y] of poly) {
    cx += x;
    cy += y;
  }
  cx /= poly.length;
  cy /= poly.length;

  return poly.map(([x, y]) => {
    const dx = x - cx;
    const dy = y - cy;
    const len = Math.hypot(dx, dy) || 1;
    const sx = Math.abs(dx) > 1 ? Math.sign(dx) : 0;
    const sy = Math.abs(dy) > 1 ? Math.sign(dy) : 0;
    if (Math.abs(dy) < 0.01 || Math.abs(dx) < 0.01) {
      return [x - (dx / len) * amount, y - (dy / len) * amount];
    }
    return [x - sx * amount * 0.78, y - sy * amount * 0.78];
  });
}

export const SEGMENT_GROOVE: Record<Segment, [number, number][]> = {
  a: insetSegment(SEGMENT_POLYGONS.a, 2.2),
  g: insetSegment(SEGMENT_POLYGONS.g, 2.2),
  d: insetSegment(SEGMENT_POLYGONS.d, 2.2),
  f: insetSegment(SEGMENT_POLYGONS.f, 2.2),
  b: insetSegment(SEGMENT_POLYGONS.b, 2.2),
  e: insetSegment(SEGMENT_POLYGONS.e, 2.2),
  c: insetSegment(SEGMENT_POLYGONS.c, 2.2),
};

export const SEGMENT_CORE: Record<Segment, [number, number][]> = {
  a: insetSegment(SEGMENT_POLYGONS.a, 3.6),
  g: insetSegment(SEGMENT_POLYGONS.g, 3.6),
  d: insetSegment(SEGMENT_POLYGONS.d, 3.6),
  f: insetSegment(SEGMENT_POLYGONS.f, 3.6),
  b: insetSegment(SEGMENT_POLYGONS.b, 3.6),
  e: insetSegment(SEGMENT_POLYGONS.e, 3.6),
  c: insetSegment(SEGMENT_POLYGONS.c, 3.6),
};

export const ALL_SEGMENTS: Segment[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];

const DIGITS: Record<string, Segment[]> = {
  '0': ['a', 'b', 'c', 'd', 'e', 'f'],
  '1': ['b', 'c'],
  '2': ['a', 'b', 'g', 'e', 'd'],
  '3': ['a', 'b', 'g', 'c', 'd'],
  '4': ['f', 'g', 'b', 'c'],
  '5': ['a', 'f', 'g', 'c', 'd'],
  '6': ['a', 'f', 'g', 'e', 'c', 'd'],
  '7': ['a', 'b', 'c'],
  '8': ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
  '9': ['a', 'b', 'c', 'd', 'f', 'g'],
};

export function litSegments(ch: string): Segment[] {
  return DIGITS[ch] ?? [];
}

/** Width of a character cell relative to the glyph box, used by the layout. */
export const CELL = {
  digit: 0.56,
  colon: 0.25,
  gap: 0.065,
};

/** Centers of the upper and lower colon dot-matrix blocks inside a 100x180 glyph box. */
export const COLON_DOTS: [number, number][] = [
  [50, 61],
  [50, 119],
];

export const COLON_DOT = 14;
export const COLON_MATRIX = { cols: 4, rows: 5, width: 12, height: 15 };
