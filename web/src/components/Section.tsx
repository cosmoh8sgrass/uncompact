import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { figHref } from '../lib/route';
import type { PageId } from '../lib/route';

const PageCtx = createContext<PageId>('overview');

export interface Wall {
  text: string;
  /** This compaction's context, as a share of the largest of the five. */
  ratio: number;
}

export const Section: React.FC<{
  id: Exclude<PageId, 'overview'>;
  num: string;
  kicker: string;
  title: React.ReactNode;
  stat: React.ReactNode;
  statCap: string;
  spec: Array<[string, string]>;
  /** Each section opens on one of the archive's real compactions, drawn as context in, summary out. */
  wall: Wall;
  children: React.ReactNode;
}> = ({ id, num, kicker, title, stat, statCap, spec, wall, children }) => {
  const ref = useRef<HTMLElement>(null);
  const [meta, setMeta] = useState<string>('');

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const figs = el.querySelectorAll('figure').length;
    const words = [...el.querySelectorAll('.prose, .caveat p, .figcap')]
      .map((n) => n.textContent ?? '')
      .join(' ')
      .split(/\s+/).length;
    /* Figures take longer than their captions; allow a third of a minute each. */
    const mins = Math.max(1, Math.round(words / 230 + figs / 3));
    setMeta(`${figs} figure${figs === 1 ? '' : 's'} · about ${mins} min`);
  }, []);

  return (
    <PageCtx.Provider value={id}>
      <section className="sec" id={id} aria-labelledby={`${id}-h`} ref={ref}>
        <div
          className="wallbar"
          title="One of the archive’s five real compactions, drawn to scale against the largest"
          style={{ '--r': wall.ratio } as React.CSSProperties}
        >
          <span className="wallbar-track" aria-hidden="true">
            <span className="wallbar-in" />
            <span className="wallbar-out" />
          </span>
          <span className="wallbar-note">{wall.text}</span>
        </div>
        <header className="sec-head">
          <div>
            <p className="sec-num">
              <span>
                {num} / {kicker}
              </span>
              {meta && <span className="sec-meta">{meta}</span>}
            </p>
            <h1 className="h2" id={`${id}-h`} tabIndex={-1}>
              {title}
            </h1>
          </div>
          <div className="sec-stat">
            <b>{stat}</b>
            <p>{statCap}</p>
          </div>
        </header>
        <dl className="spec">
          {spec.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {children}
      </section>
    </PageCtx.Provider>
  );
};

export const FigLabel: React.FC<{ n: number; page?: PageId }> = ({ n, page }) => {
  const here = useContext(PageCtx);
  return (
    <a className="figcap-n" href={figHref(page ?? here, n)} title="Link to this figure">
      Fig. {n}
    </a>
  );
};

export const Fig: React.FC<{
  num: string;
  caption: string;
  aside?: React.ReactNode;
  note?: React.ReactNode;
  /** A caption note that is a legend may run the full width instead of a reading measure. */
  wide?: boolean;
  children: React.ReactNode;
}> = ({ num, caption, aside, note, wide, children }) => {
  const n = Number(num);
  return (
    <figure className="fig" id={`fig-${n}`} data-title={caption}>
      <div className="fig-body">{children}</div>
      <figcaption className={`figcap ${wide ? 'is-wide' : ''}`}>
        <FigLabel n={n} />
        <div>
          <p>
            <span className="figcap-title">{caption}</span>
            {aside ? <> · {aside}</> : null}
          </p>
          {note && <div className="figcap-note">{note}</div>}
        </div>
      </figcaption>
    </figure>
  );
};

/** The page reports where the result is weaker than the headline, in the same place as the headline. */
export const Caveat: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <aside className="caveat" aria-labelledby="caveat-h">
    <span className="caveat-mark" aria-hidden="true">
      †
    </span>
    <div>
      <h2 id="caveat-h">Where this is weaker</h2>
      {children}
    </div>
  </aside>
);
