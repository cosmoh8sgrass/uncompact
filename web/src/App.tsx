import { useEffect, useMemo, useState } from 'react';
import type { AuditReport, BenchmarkReport, FleetReport, GoldItem } from './types';
import { computeSharedMetrics, fmtInt, fmtTok } from './lib/metrics';
import { Mark, PixelWord } from './components/Pixel';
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
const NAV: Array<[string, string]> = [
  ['erasure', 'Erasure'],
  ['benchmark', 'Benchmark'],
  ['fleet', 'Fleet'],
  ['findings', 'Findings'],
  ['run', 'Run it'],
];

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
  const [here, setHere] = useState<string>('');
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
    const obs = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) setHere(e.target.id);
        });
      },
      { rootMargin: '-30% 0px -60% 0px' }
    );
    NAV.forEach(([id]) => {
      const el = document.getElementById(id);
      if (el) obs.observe(el);
    });
    return () => obs.disconnect();
  }, []);

  const cli = 'uncompact audit ./sessions --dry-run';
  const copyCli = () => {
    navigator.clipboard?.writeText(cli).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const glance: Array<[string, string, string, boolean?]> = [
    ['Kept by Claude Code’s own summaries', `${m.nativeSurvived} / ${m.nativeChecked}`, '#erasure', true],
    ['Pinned down by rolling compaction', `${m.armC?.gold_matched_total} / 24`, '#benchmark', true],
    ['Pinned down by full 1.31M context', `${m.armA?.gold_matched_total} / 24`, '#benchmark'],
    ['Pinned down by 180K chunks + merge', `${m.armB?.gold_matched_total} / 24`, '#benchmark'],
    ['Largest single prompt', `${fmtInt(m.fleetPromptTokens)} tok`, '#fleet'],
    ['Unprompted findings that held up', `${m.snapVerifiedCount} / ${m.proposedCount}`, '#findings'],
  ];

  return (
    <>
      <header className="top">
        <div className="top-in">
          <a className="brand" href="#top" aria-label="Uncompact, back to top">
            <Mark />
            uncompact
          </a>
          <nav className="top-nav" aria-label="Sections">
            {NAV.map(([id, label], i) => (
              <a key={id} href={`#${id}`} className={here === id ? 'is-here' : ''}>
                <span>{String(i + 1).padStart(2, '0')}</span>
                {label}
              </a>
            ))}
          </nav>
          <div className="top-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setCardOpen(true)} title="Open the share card (X)">
              SHARE CARD <kbd className="kbd">X</kbd>
            </button>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => setMode(mode === 'light' ? 'dark' : 'light')}
              title="Switch light and dark (T)"
            >
              {mode === 'light' ? 'DARK' : 'LIGHT'} <kbd className="kbd">T</kbd>
            </button>
            <a className="btn btn-ink" href={REPO} target="_blank" rel="noreferrer">
              GITHUB ↗
            </a>
          </div>
        </div>
      </header>

      <main className="frame" id="top">
        <section className="hero">
          <div className="hero-copy">
            <p className="label">An agent flight recorder · built on SubQ Savant 1.4 and Snap 1.3</p>
            <h1 className="h1">
              Read the <em>whole tape</em>,
              <br />
              not the <PixelWord text="summary" cell={6} fadeTo={0.22} className="h1-pixel" />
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
              <button type="button" className="btn btn-quiet" onClick={copyCli}>
                {copied ? 'COPIED' : 'COPY'}
              </button>
            </div>
          </div>

          <div className="glance">
            <p className="label">Results at a glance · the unflattering ones included</p>
            <ul>
              {glance.map(([what, value, href, bad]) => (
                <li key={what}>
                  <a href={href}>
                    <span>{what}</span>
                    <i aria-hidden="true" />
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

        <Erasure audit={audit} benchmark={benchmark} />
        <Benchmark benchmark={benchmark} goldItems={goldItems} />
        <Fleet fleet={fleet} />
        <Findings audit={audit} />
        <RunIt audit={audit} />

        <footer className="foot">
          <span className="brand">
            <Mark />
            uncompact
          </span>
          <span>Built for the Contextmaxxing Competition · MIT licence</span>
          <a href={REPO} target="_blank" rel="noreferrer">
            github.com/cosmoh8sgrass/uncompact ↗
          </a>
        </footer>
      </main>

      <ShareCard open={cardOpen} onClose={() => setCardOpen(false)} benchmark={benchmark} fleet={fleet} />
    </>
  );
}

export default App;
