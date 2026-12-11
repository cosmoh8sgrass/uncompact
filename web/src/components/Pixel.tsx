import React from 'react';

import { lit } from '../lib/dither';

export const Dither: React.FC<{
  p: number;
  cols?: number;
  rows?: number;
  cell?: number;
  gap?: number;
  tone?: 'accent' | 'ink' | 'crit';
  label?: string;
}> = ({ p, cols = 4, rows = 4, cell = 5, gap = 1, tone = 'accent', label }) => {
  const pitch = cell + gap;
  const w = cols * pitch - gap;
  const h = rows * pitch - gap;
  const rects: React.ReactNode[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      rects.push(
        <rect
          key={`${x}-${y}`}
          x={x * pitch}
          y={y * pitch}
          width={cell}
          height={cell}
          className={lit(p, x, y) ? `px px-${tone}` : 'px px-off'}
        />
      );
    }
  }
  return (
    <svg
      className="dither"
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {rects}
    </svg>
  );
};

const FONT_5X7: Record<string, string[]> = {
  a: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  c: ['01111', '10000', '10000', '10000', '10000', '10000', '01111'],
  m: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  n: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  o: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  p: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  r: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  s: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  t: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  u: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
};

/** A word set in 5×7 pixels. With `fadeTo`, pixels drop out by ordered dither from full at the first letter to `fadeTo` at the last. */
export const PixelWord: React.FC<{
  text: string;
  cell?: number;
  fadeTo?: number;
  className?: string;
}> = ({ text, cell = 4, fadeTo = 1, className }) => {
  const rects: React.ReactNode[] = [];
  const span = Math.max(1, text.length * 6 - 2);
  let cursor = 0;
  for (const ch of text.toLowerCase()) {
    const glyph = FONT_5X7[ch];
    if (!glyph) {
      cursor += 3;
      continue;
    }
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (glyph[r][c] !== '1') continue;
        const gx = cursor + c;
        const kept = fadeTo >= 1 || lit(1 - (1 - fadeTo) * (gx / span), gx, r);
        rects.push(
          <rect
            key={`${gx}-${r}`}
            x={gx * cell}
            y={r * cell}
            width={cell}
            height={cell}
            className={kept ? 'pw-on' : 'pw-lost'}
          />
        );
      }
    }
    cursor += 6;
  }
  const w = (cursor - 1) * cell;
  const h = 7 * cell;
  return (
    <svg
      className={`pixel-word ${className ?? ''}`}
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={text}
    >
      {rects}
    </svg>
  );
};

/** Logo: four columns going from mostly-lost to fully-there. */
export const Mark: React.FC<{ size?: number }> = ({ size = 20 }) => {
  const levels = [0.2, 0.45, 0.7, 1];
  const rects: React.ReactNode[] = [];
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      if (lit(levels[x], x, y)) {
        rects.push(<rect key={`${x}-${y}`} x={x * 5} y={y * 5} width={4} height={4} />);
      }
    }
  }
  return (
    <svg className="mark" width={size} height={size} viewBox="0 0 19 19" aria-hidden="true">
      {rects}
    </svg>
  );
};
