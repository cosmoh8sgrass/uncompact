import React from 'react';

export const Section: React.FC<{
  id: string;
  num: string;
  kicker: string;
  title: React.ReactNode;
  stat: React.ReactNode;
  statCap: string;
  spec: Array<[string, string]>;
  children: React.ReactNode;
}> = ({ id, num, kicker, title, stat, statCap, spec, children }) => (
  <section className="sec" id={id} aria-labelledby={`${id}-h`}>
    <aside className="sec-aside">
      <div className="sec-aside-inner">
        <div className="sec-num">
          <span>{num}</span>
          <span className="label">{kicker}</span>
        </div>
        <div className="sec-stat">{stat}</div>
        <p className="sec-stat-cap">{statCap}</p>
        <dl className="spec">
          {spec.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </aside>
    <div className="sec-main">
      <h2 className="h2" id={`${id}-h`}>
        {title}
      </h2>
      {children}
    </div>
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
    <div className="fig-head">
      <figcaption className="cap">
        <b>FIG. {num}</b> — {caption}
      </figcaption>
      {aside && <div className="cap cap-aside">{aside}</div>}
    </div>
    <div className="fig-body">{children}</div>
    {note && <p className="fig-note">{note}</p>}
  </figure>
);

/** The page reports where the result is weaker than the headline, in the same place as the headline. */
export const Caveat: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="caveat">
    <span className="label">Where this is weaker</span>
    <div>{children}</div>
  </div>
);
