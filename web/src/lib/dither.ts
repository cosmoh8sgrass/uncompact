/* Ordered (Bayer 4×4) dither is this page's one encoding for "how much survived":
   a tile lit at 55% means P = 0.55, an empty tile means the fact is gone. */

const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export function lit(p: number, x: number, y: number): boolean {
  return p > (BAYER4[y & 3][x & 3] + 0.5) / 16;
}
