import React from 'react';

export const Section: React.FC<{
  id: string;
  num: string;
  kicker: string;
  title: React.ReactNode;
  stat: React.ReactNode;
  statCap: string;
  spec: Array<[string, string]>;
  /** Each section opens on one of the archive's real compactions, drawn as context in, summary out. */
  wall: string;
  children: React.ReactNode;
}> = ({ id, num, kicker, title, stat, statCap, spec, wall, children }) => (
  <section className="sec" id={id} aria-labelledby={`${id}-h`}>
    <div className="wallbar" title="One of the archive's five real compactions">
      <span className="wallbar-in" aria-hidden="true" />
      <span className="wallbar-out" aria-hidden="true" />
      <span className="wallbar-note">{wall}</span>
    </div>
    <header className="sec-head">
      <div>
        <p className="sec-num">
          {num} / {kicker}
        </p>
        <h2 className="h2" id={`${id}-h`}>
          {title}
        </h2>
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
);

export const Fig: React.FC<{
  num: string;
  caption: React.ReactNode;
  aside?: React.ReactNode;
  note?: React.ReactNode;
  children: React.ReactNode;
}> = ({ num, caption, aside, note, children }) => (
  <figure className="fig">
    <div className="fig-body">{children}</div>
    <figcaption className="figcap">
      <b>Fig. {Number(num)}</b>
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

/** The page reports where the result is weaker than the headline, in the same place as the headline. */
export const Caveat: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="caveat">
    <span className="caveat-mark" aria-hidden="true">
      †
    </span>
    <div>
      <h3>Where this is weaker</h3>
      {children}
    </div>
  </div>
);
