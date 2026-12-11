import React from 'react';

/** The page's one encoding for a share: as many ticks standing as the value rounds to, the rest fallen to dots.
    With n set to a real denominator (12 facts, 24 questions) each tick is one item, not a tenth. */
export const Meter: React.FC<{ p: number; n?: number; h?: number; pitch?: number; label?: string }> = ({
  p,
  n = 10,
  h = 14,
  pitch = 4,
  label,
}) => {
  const w = n * pitch - (pitch - 2);
  const standing = Math.round(Math.max(0, Math.min(1, p)) * n);
  return (
    <svg
      className="meter"
      width={w}
      height={h}
      viewBox={`0 0 ${w} ${h}`}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {Array.from({ length: n }).map((_, i) =>
        i < standing ? (
          <rect key={i} x={i * pitch} y={0} width={2} height={h} className="mt-on" />
        ) : (
          <rect key={i} x={i * pitch} y={h - 2} width={2} height={2} className="mt-off" />
        )
      )}
    </svg>
  );
};

/** Logo: two dots of summary, then the tape standing back up. */
export const Mark: React.FC<{ size?: number }> = ({ size = 16 }) => (
  <svg className="mark" width={(size * 18) / 16} height={size} viewBox="0 0 18 16" aria-hidden="true">
    <rect x="0" y="14" width="2" height="2" />
    <rect x="4" y="14" width="2" height="2" />
    <rect x="8" y="0" width="2" height="16" />
    <rect x="12" y="0" width="2" height="16" />
    <rect x="16" y="0" width="2" height="16" />
  </svg>
);

/** A word that loses ink letter by letter, the way a summary loses the session. */
export const FadeWord: React.FC<{ text: string }> = ({ text }) => {
  const chars = [...text];
  return (
    <span className="fade-word" role="img" aria-label={text}>
      {chars.map((ch, i) => (
        <span
          key={i}
          aria-hidden="true"
          style={{ opacity: 1 - (i / (chars.length - 1)) * 0.84, animationDelay: `${350 + i * 70}ms` }}
        >
          {ch}
        </span>
      ))}
    </span>
  );
};
