import { useEffect, useMemo, useState } from 'react';
import { PAGES, pageHref, useRoute } from './lib/route';
import type { PageId } from './lib/route';
import type { AuditReport, BenchmarkReport, FleetReport, GoldItem } from './types';
import { computeSharedMetrics, fmtInt, fmtTok } from './lib/metrics';
import { FadeWord, Mark } from './components/Marks';
import { Tape } from './components/Tape';
import { ShareCard } from './components/ShareCard';
import { Erasure } from './sections/Erasure';
import { Benchmark } from './sections/Benchmark';
import { Fleet } from './sections/Fleet';
import { Findings } from './sections/Findings';
import { RunIt } from './sections/RunIt';

import auditData from './data/audit.json';
import benchmarkData from './data/benchmark.json';
import fleetData from './data/fleet.json';
import goldData from './data/gold.json';

type Mode = 'light' | 'dark';

const REPO = 'https://github.com/cosmoh8sgrass/uncompact';
const SITE_TITLE = 'Uncompact — read the whole tape, not the summary';

function initialMode(): Mode {
  const q = new URLSearchParams(window.location.search).get('mode');
  if (q === 'light' || q === 'dark') return q;
  try {
    const saved = window.localStorage.getItem('uncompact-mode');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    /* storage can be blocked; the page still works */
  }
  return 'light';
}

export function App() {
  const audit = auditData as unknown as AuditReport;
  const benchmark = benchmarkData as unknown as BenchmarkReport;
  const fleet = fleetData as unknown as FleetReport;
  const goldItems = (goldData as unknown as { items: GoldItem[] }).items;
  const m = useMemo(() => computeSharedMetrics(audit, benchmark, fleet, goldItems), [audit, benchmark, fleet, goldItems]);

  const params = new URLSearchParams(window.location.search);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [uncompacted, setUncompacted] = useState(params.get('tape') === 'full');
  const [cardOpen, setCardOpen] = useState(params.get('card') === '1');
  const page = useRoute();
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.documentElement.setAttribute('data-mode', mode);
    try {
      window.localStorage.setItem('uncompact-mode', mode);
    } catch {
      /* ignore */
    }
  }, [mode]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === 'escape') setCardOpen(false);
      else if (k === 'u') setUncompacted((v) => !v);
      else if (k === 't') setMode((v) => (v === 'light' ? 'dark' : 'light'));
      else if (k === 'x') setCardOpen((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'instant' });
    const here = PAGES.find((p) => p.id === page);
    document.title = here ? `${here.label} · Uncompact` : SITE_TITLE;
  }, [page]);

  const cli = 'uncompact audit ./sessions --dry-run';
  const copyCli = () => {
    navigator.clipboard?.writeText(cli).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const glance: Array<[string, string, string, boolean?]> = [
    ['Kept by Claude Code’s own summaries', `${m.nativeSurvived} / ${m.nativeChecked}`, pageHref('erasure'), true],
    ['Pinned down by rolling compaction', `${m.armC?.gold_matched_total} / 24`, pageHref('benchmark'), true],
    ['Pinned down by full 1.31M context', `${m.armA?.gold_matched_total} / 24`, pageHref('benchmark')],
    ['Pinned down by 180K chunks + merge', `${m.armB?.gold_matched_total} / 24`, pageHref('benchmark')],
    ['Largest single prompt', `${fmtInt(m.fleetPromptTokens)} tok`, pageHref('fleet')],
    ['Unprompted findings that held up', `${m.snapVerifiedCount} / ${m.proposedCount}`, pageHref('findings')],
  ];

  const blurbs: Record<Exclude<PageId, 'overview'>, string> = {
    erasure: `Five compactions drawn to scale, ${audit.compaction_loss_matrix.length} tracked rules scored against every later summary, and the ${m.nativeChecked} facts that mattered again.`,
    benchmark: `Full context, 180K chunks and rolling compaction on a question set frozen before the first run. No model as judge.`,
    fleet: `A ${fmtTok(m.fleetPromptTokens)}-token prompt, a hardcoded “pass” the benchmark scored as solved, and how far to trust Snap's confidence.`,
    findings: `${m.proposedCount} proposed, ${audit.grounded_findings_count} with quotes found word for word, ${m.snapVerifiedCount} confirmed. Both quotes shown for each.`,
    run: `The pipeline, the commands, the data and the licence.`,
  };

  /* The sidebar carries each part's headline number, so it is in view on every page. */
  const stats: Partial<Record<PageId, string>> = {
    erasure: `${m.nativeChecked - m.nativeSurvived}/${m.nativeChecked}`,
    benchmark: `${m.armC?.gold_matched_total}/${m.armC?.gold_total}`,
    fleet: fmtTok(m.fleetPromptTokens),
    findings: `${m.snapVerifiedCount}/${m.proposedCount}`,
  };
  const sideItems: Array<{ id: PageId; n: string; label: string; stat?: string }> = [
    { id: 'overview', n: '00', label: 'Overview' },
    ...PAGES.map((p, i) => ({ id: p.id, n: String(i + 1).padStart(2, '0'), label: p.label, stat: stats[p.id] })),
  ];

  const walls = audit.compactions.map(
    (c, i) =>
      `Compaction ${i + 1} of ${audit.compactions.length} · ${c.trigger} · ${fmtInt(c.pre_tokens ?? 0)} → ${fmtInt(c.summary_est_tokens)} tokens`
  );

  return (
    <>
      <div className="shell">
        <aside className="side">
          <a className="brand" href={pageHref('overview')} aria-label="Uncompact, overview">
            <Mark />
            uncompact
          </a>
          <nav className="side-nav" aria-label="Report pages">
            {sideItems.map((it) => (
              <a
                key={it.id}
                href={pageHref(it.id)}
                className={page === it.id ? 'is-here' : ''}
                aria-current={page === it.id ? 'page' : undefined}
              >
                <i className="side-tick" aria-hidden="true" />
                <span className="side-n">{it.n}</span>
                <span className="side-l">{it.label}</span>
                {it.stat && <span className="side-s">{it.stat}</span>}
              </a>
            ))}
          </nav>
          <div className="side-foot">
            <button type="button" className="link-btn" onClick={() => setCardOpen(true)}>
              Share card
            </button>
            <button type="button" className="link-btn" onClick={() => setMode(mode === 'light' ? 'dark' : 'light')}>
              {mode === 'light' ? 'Dark mode' : 'Light mode'}
            </button>
            <a className="link-btn" href={REPO} target="_blank" rel="noreferrer">
              GitHub ↗
            </a>
          </div>
        </aside>

        <header className="top">
          <div className="top-in">
            <a className="brand" href={pageHref('overview')} aria-label="Uncompact, overview">
              <Mark />
              uncompact
            </a>
            <nav className="top-nav" aria-label="Sections">
              <a href={pageHref('overview')} className={page === 'overview' ? 'is-here' : ''}>
                Overview
              </a>
              {PAGES.map((p) => (
                <a key={p.id} href={pageHref(p.id)} className={page === p.id ? 'is-here' : ''} aria-current={page === p.id ? 'page' : undefined}>
                  {p.label}
                </a>
              ))}
            </nav>
            <div className="top-actions">
              <button type="button" className="link-btn top-card" onClick={() => setCardOpen(true)}>
                Share card
              </button>
              <button type="button" className="link-btn" onClick={() => setMode(mode === 'light' ? 'dark' : 'light')}>
                {mode === 'light' ? 'Dark' : 'Light'}
              </button>
              <a className="btn btn-solid" href={REPO} target="_blank" rel="noreferrer">
                GitHub ↗
              </a>
            </div>
          </div>
        </header>

        <main className="wrap">
          {page === 'overview' && (
            <>
              <section className="hero">
                <div className="hero-copy">
                  <p className="eyebrow">An agent flight recorder, built on SubQ Savant 1.4 and Snap 1.3</p>
                  <h1 className="h1">
                    Read the
                    <br />
                    <span className="whole">whole tape</span>,
                    <br />
                    not the <FadeWord text="summary" />
                  </h1>
                  <p className="lede">
                    Coding agents forget every time they compact. Uncompact loads an agent's entire session history into one
                    prompt, {fmtTok(m.wispPromptTokens)} tokens here, and reports what the summaries
                    dropped: lost rules, “done” claims that were not, mistakes made twice. Every finding points at the exact
                    records.
                  </p>
                  <div className="cli">
                    <span className="cli-p">$</span>
                    <code>{cli}</code>
                    <button type="button" onClick={copyCli}>
                      {copied ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>

                <div className="glance">
                  <p className="glance-title">Results at a glance, the unflattering ones included</p>
                  <ul>
                    {glance.map(([what, value, href, bad]) => (
                      <li key={what}>
                        <a href={href}>
                          <span>{what}</span>
                          <b className={bad ? 'crit' : ''}>{value}</b>
                        </a>
                      </li>
                    ))}
                  </ul>
                  <p className="glance-note">
                    Two public MIT archives. No model judges the benchmark. Questions and scorer were committed before the
                    first run.
                  </p>
                </div>
              </section>

              <Tape
                audit={audit}
                benchmark={benchmark}
                goldItems={goldItems}
                uncompacted={uncompacted}
                onToggle={() => setUncompacted((v) => !v)}
              />

              <nav className="contents" aria-label="The report">
                <h2 className="contents-h">The report, in five parts</h2>
                <ol>
                  {PAGES.map((p, i) => (
                    <li key={p.id}>
                      <a href={pageHref(p.id)}>
                        <span className="contents-n">{String(i + 1).padStart(2, '0')}</span>
                        <span className="contents-t">
                          <b>{p.title}</b>
                          <span>{blurbs[p.id]}</span>
                        </span>
                        <span className="contents-go" aria-hidden="true">
                          {p.label} →
                        </span>
                      </a>
                    </li>
                  ))}
                </ol>
              </nav>
            </>
          )}

          {page === 'erasure' && <Erasure audit={audit} benchmark={benchmark} wall={walls[0]} />}
          {page === 'benchmark' && <Benchmark benchmark={benchmark} goldItems={goldItems} wall={walls[1]} />}
          {page === 'fleet' && <Fleet fleet={fleet} wall={walls[2]} />}
          {page === 'findings' && <Findings audit={audit} wall={walls[3]} />}
          {page === 'run' && <RunIt audit={audit} wall={walls[4]} />}

          {page !== 'overview' && <Pager page={page} />}

          <footer className="foot">
            <span className="brand">
              <Mark />
              uncompact
            </span>
            <span>Built for the Contextmaxxing Competition · MIT licence</span>
            <span>Keys: U flips the tape · T theme · X share card</span>
            <a href={REPO} target="_blank" rel="noreferrer">
              github.com/cosmoh8sgrass/uncompact ↗
            </a>
          </footer>
        </main>
      </div>

      <ShareCard open={cardOpen} onClose={() => setCardOpen(false)} benchmark={benchmark} fleet={fleet} />
    </>
  );
}

const Pager = ({ page }: { page: Exclude<PageId, 'overview'> }) => {
  const i = PAGES.findIndex((p) => p.id === page);
  const prev = PAGES[i - 1];
  const next = PAGES[i + 1];
  return (
    <nav className="pager" aria-label="Previous and next part">
      <a href={pageHref(prev ? prev.id : 'overview')}>
        <span>← {prev ? `Part ${String(i).padStart(2, '0')}` : 'Back to'}</span>
        <b>{prev ? prev.label : 'Overview'}</b>
      </a>
      {next ? (
        <a href={pageHref(next.id)} className="pager-next">
          <span>Part {String(i + 2).padStart(2, '0')} →</span>
          <b>{next.title}</b>
        </a>
      ) : (
        <a href={pageHref('overview')} className="pager-next">
          <span>End of the report →</span>
          <b>Back to the tape</b>
        </a>
      )}
    </nav>
  );
};

export default App;
