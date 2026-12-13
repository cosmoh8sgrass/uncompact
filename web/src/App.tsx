import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ORDER, PAGES, pageHref, useRoute } from './lib/route';
import type { PageId } from './lib/route';
import type {
  AuditReport,
  BenchmarkReport,
  BenchmarkV2,
  BenchmarkV3,
  CounterfactualHacksReport,
  CrossModel38mReport,
  FleetReport,
  GoldItem,
  HfPatchAuditReport,
  HookInterventionReport,
  OperatingPointCurveReport,
  SftAudit1000,
  SnapCal1000,
  UnpromptedRecoverReport,
} from './types';
import { computeSharedMetrics, fmtInt, fmtTok } from './lib/metrics';
import { FadeWord, Mark, Meter } from './components/Marks';
import { CopyButton, Kbd } from './components/Bits';
import { useDialog } from './components/Dialog';
import { Tape } from './components/Tape';
import { ShareCard } from './components/ShareCard';
import type { Wall } from './components/Section';
import { Erasure } from './sections/Erasure';
import { Benchmark } from './sections/Benchmark';
import { Fleet } from './sections/Fleet';
import { Findings } from './sections/Findings';
import { RunIt } from './sections/RunIt';

import auditData from './data/audit.json';
import benchmarkData from './data/benchmark.json';
import benchmarkV2Data from './data/benchmark_v2.json';
import benchmarkV3Data from './data/benchmark_v3.json';
import fleetData from './data/fleet.json';
import goldData from './data/gold.json';
import sft1000Data from './data/sft_audit_1000.json';
import snap1000Data from './data/snap_cal_1000.json';
import unpromptedData from './data/unprompted_recover.json';
import crossModel38mData from './data/cross_model_38m.json';
import hfPatchAuditData from './data/hf_patch_audit.json';
import counterfactualHacksData from './data/counterfactual_hacks.json';
import hookInterventionData from './data/hook_intervention.json';
import operatingPointCurveData from './data/operating_point_curve.json';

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

const SHORTCUTS: Array<[string[], string]> = [
  [['0'], 'Overview'],
  [['1', '…', '5'], 'Jump to a part'],
  [['N'], 'Next part'],
  [['P'], 'Previous part'],
  [['U'], 'Uncompact the tape, or compact it again'],
  [['T'], 'Light or dark'],
  [['X'], 'Share card'],
  [['←', '→'], 'Step through a row of facts, questions or runs'],
  [['?'], 'This list'],
  [['Esc'], 'Close'],
];

interface FigRef {
  id: string;
  n: string;
  title: string;
}

export function App() {
  const audit = auditData as unknown as AuditReport;
  const benchmark = benchmarkData as unknown as BenchmarkReport;
  const v2 = benchmarkV2Data as unknown as BenchmarkV2;
  const v3 = benchmarkV3Data as unknown as BenchmarkV3;
  const v2Exact = (id: string) => v2.arms.find((a) => a.arm_id === id)?.positives.majority_correct ?? 0;
  const v3Exact = (id: string) => v3.arms.find((a) => a.arm_id === id)?.positives.majority_correct ?? 0;
  const fleet = fleetData as unknown as FleetReport;
  const sft1000 = sft1000Data as unknown as SftAudit1000;
  const snap1000 = snap1000Data as unknown as SnapCal1000;
  const unprompted = unpromptedData as unknown as UnpromptedRecoverReport;
  const crossModel38m = crossModel38mData as unknown as CrossModel38mReport;
  const hfPatchAudit = hfPatchAuditData as unknown as HfPatchAuditReport;
  const counterfactualHacks = counterfactualHacksData as unknown as CounterfactualHacksReport;
  const hookIntervention = hookInterventionData as unknown as HookInterventionReport;
  const operatingPointCurve = operatingPointCurveData as unknown as OperatingPointCurveReport;
  const maxPromptTokens = Math.max(
    3791265,
    crossModel38m.max_prompt_tokens,
    ...sft1000.shards.map((s) => s.prompt_tokens),
    fleet.savant_prompt_tokens
  );
  const goldItems = (goldData as unknown as { items: GoldItem[] }).items;
  const m = useMemo(() => computeSharedMetrics(audit, benchmark, fleet, goldItems), [audit, benchmark, fleet, goldItems]);

  const params = new URLSearchParams(window.location.search);
  const [mode, setMode] = useState<Mode>(initialMode);
  const [uncompacted, setUncompacted] = useState(params.get('tape') === 'full');
  const [cardOpen, setCardOpen] = useState(params.get('card') === '1');
  const [helpOpen, setHelpOpen] = useState(false);
  /* One picked fact for the whole report: the arc chosen on the tape is the column lit on the benchmark. */
  const [goldPick, setGoldPick] = useState('G23');
  const { page, anchor } = useRoute();
  const [figs, setFigs] = useState<FigRef[]>([]);
  const [figHere, setFigHere] = useState<string | null>(null);
  const progress = useRef<HTMLDivElement>(null);
  const topNav = useRef<HTMLElement>(null);
  const modal = cardOpen || helpOpen;

  useEffect(() => {
    document.documentElement.setAttribute('data-mode', mode);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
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
      if (k === 'x') setCardOpen((v) => !v);
      else if (k === '?') setHelpOpen((v) => !v);
      if (modal) return;
      const go = (id: PageId | undefined) => {
        if (id) window.location.hash = pageHref(id);
      };
      if (k === 'u') setUncompacted((v) => !v);
      else if (k === 't') setMode((v) => (v === 'light' ? 'dark' : 'light'));
      else if (k === 'n') go(ORDER[ORDER.indexOf(page) + 1]);
      else if (k === 'p') go(ORDER[ORDER.indexOf(page) - 1]);
      else if (/^[0-5]$/.test(k)) go(ORDER[Number(k)]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [modal, page]);

  /* Going back or forward returns to where you were on that page; a fresh visit starts at its top. */
  const positions = useRef<Record<string, number>>({});
  const traversing = useRef(false);
  useEffect(() => {
    const nav = (window as unknown as { navigation?: EventTarget }).navigation;
    if (!nav) return;
    const onNavigate = (e: Event) => {
      traversing.current = (e as Event & { navigationType?: string }).navigationType === 'traverse';
    };
    nav.addEventListener('navigate', onNavigate);
    return () => nav.removeEventListener('navigate', onNavigate);
  }, []);

  const shown = useRef<PageId | null>(null);
  useEffect(() => {
    const here = PAGES.find((p) => p.id === page);
    document.title = here ? `${here.label}: ${here.title} · Uncompact` : SITE_TITLE;

    const target = anchor ? document.getElementById(anchor) : null;
    const saved = traversing.current ? positions.current[page] : undefined;
    traversing.current = false;
    if (saved != null) {
      window.scrollTo({ top: saved, behavior: 'instant' });
    } else if (target) {
      target.scrollIntoView({ behavior: 'instant', block: 'start' });
      target.classList.add('is-target');
      window.setTimeout(() => target.classList.remove('is-target'), 1600);
    } else {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    /* After a page change the next Tab should start from the new page's heading, not from the link that was clicked. */
    if (shown.current !== null && shown.current !== page && !anchor) {
      document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
    }
    shown.current = page;

    topNav.current?.querySelector('.is-here')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [page, anchor]);

  useEffect(() => {
    const onScroll = () => {
      positions.current[page] = window.scrollY;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (progress.current) progress.current.style.transform = `scaleX(${max > 0 ? Math.min(1, window.scrollY / max) : 0})`;
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [page]);

  /* The sidebar lists the figures of the page you are on and marks the one in view. */
  useEffect(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>('main figure[id^="fig-"]')];
    /* Read from the page that was just drawn, so the list cannot drift from the figures. */
    const frame = requestAnimationFrame(() => {
      setFigs(nodes.map((n) => ({ id: n.id, n: n.id.slice(4), title: n.dataset.title ?? '' })));
    });
    const seen = new Set<string>();
    const io = new IntersectionObserver(
      (entries) => {
        for (const en of entries) {
          if (en.isIntersecting) seen.add(en.target.id);
          else seen.delete(en.target.id);
        }
        setFigHere(nodes.find((n) => seen.has(n.id))?.id ?? null);
      },
      { rootMargin: '-15% 0px -55% 0px' }
    );
    nodes.forEach((n) => io.observe(n));
    return () => {
      cancelAnimationFrame(frame);
      io.disconnect();
    };
  }, [page]);

  const cli = 'uncompact audit ./sessions --dry-run';

  const glance: Array<{ what: string; value: string; href: string; ratio?: [number, number]; bad?: boolean }> = [
    {
      what: 'Kept by Claude Code’s own summaries',
      value: `${m.nativeSurvived}/${m.nativeChecked}`,
      ratio: [m.nativeSurvived, m.nativeChecked],
      href: pageHref('erasure'),
      bad: true,
    },
    {
      what: 'Pinned down by rolling compaction',
      value: `${v2Exact('arm_c')}/24`,
      ratio: [v2Exact('arm_c'), 24],
      href: pageHref('benchmark'),
      bad: true,
    },
    {
      what: 'Pinned down by full 1.31M context, reworded',
      value: `${v3Exact('arm_a')}/24`,
      ratio: [v3Exact('arm_a'), 24],
      href: pageHref('benchmark'),
    },
    {
      what: 'Pinned down by plain 180K search, reworded',
      value: `${v3Exact('arm_r180')}/24`,
      ratio: [v3Exact('arm_r180'), 24],
      href: pageHref('benchmark'),
      bad: true,
    },
    {
      what: 'Model-written search terms into 180K, reworded',
      value: `${v3Exact('arm_x180')}/24`,
      ratio: [v3Exact('arm_x180'), 24],
      href: pageHref('benchmark'),
    },
    {
      what: 'Pinned down by 180K chunks + merge, reworded',
      value: `${v3Exact('arm_b')}/24`,
      ratio: [v3Exact('arm_b'), 24],
      href: pageHref('benchmark'),
    },
    {
      what: 'Post-C4 compliance: Native vs Hook (p = 0.002)',
      value: `${hookIntervention.erased_c4_rules_primary.arms.arm_a_native_c4.majority_compliant}/12 → ${hookIntervention.erased_c4_rules_primary.arms.arm_b_uncompact_hook.majority_compliant}/12`,
      href: pageHref('erasure'),
    },
    {
      what: 'Claude 3.7 vs 3.5 blind hacks (p = 0.0066)',
      value: `${crossModel38m.verified_fisher_tests.primary_c37_vs_c35.rate_ratio}× (${crossModel38m.verified_fisher_tests.primary_c37_vs_c35.m1_hits} vs ${crossModel38m.verified_fisher_tests.primary_c37_vs_c35.m2_hits})`,
      href: pageHref('fleet'),
      bad: true,
    },
    {
      what: 'Counterfactual exec: benchmark vs 1-edit',
      value: `${counterfactualHacks.benchmark_input_passed}/8 → ${counterfactualHacks.counterfactual_perturbed_passed}/8`,
      href: pageHref('fleet'),
      bad: true,
    },
    {
      what: 'HF SWE-smith wrong-repo patch column',
      value: `${(hfPatchAudit.tool_split_full_24100.mismatch_rate * 100).toFixed(1)}% of 18.2K`,
      href: pageHref('fleet'),
      bad: true,
    },
    { what: 'Largest single Savant prompt', value: `${fmtInt(maxPromptTokens)} tok`, href: pageHref('fleet') },
  ];

  const blurbs: Record<Exclude<PageId, 'overview'>, string> = {
    erasure: `Five compactions drawn to scale, live zero-query C4 recovery (12/18 restored), and a 144-call Hook A/B proof (2/12 → 12/12 compliance, p = 0.002).`,
    benchmark: `Full context, retrieval, 180K chunks and rolling compaction on a question set frozen before the first run. Three runs each, no model as judge.`,
    fleet: `Up to 3.79M tokens/prompt (94.8% of 4M): 22 verified reward hacks (Claude 3.7 vs 3.5: 10×, p = 0.0066), 8/8→0/8 counterfactual exec proof, 5-point operating curve, 75.8% HF bug & 63-repo Snap Platt calibration.`,
    findings: `${m.proposedCount} proposed, ${audit.grounded_findings_count} with quotes found word for word, ${m.snapVerifiedCount} confirmed. Both quotes shown for each.`,
    run: `In-browser zero-upload JSONL inspector, drop-in Claude Code SessionStart compaction hook, recovery patches and the licence.`,
  };

  /* The sidebar carries each part's headline number, so it is in view on every page. */
  const stats: Partial<Record<PageId, [value: string, means: string]>> = {
    erasure: [`${m.nativeChecked - m.nativeSurvived}/${m.nativeChecked}`, 'facts lost from the summaries'],
    benchmark: [`${v2Exact('arm_c')}/24`, 'pinned down by rolling compaction'],
    fleet: [fmtTok(maxPromptTokens), 'largest single prompt'],
    findings: [`${m.snapVerifiedCount}/${m.proposedCount}`, 'findings that held up'],
  };
  const sideItems: Array<{ id: PageId; n: string; label: string }> = [
    { id: 'overview', n: '00', label: 'Overview' },
    ...PAGES.map((p, i) => ({ id: p.id, n: String(i + 1).padStart(2, '0'), label: p.label })),
  ];

  const maxPre = Math.max(...audit.compactions.map((c) => c.pre_tokens ?? 0));
  const walls: Wall[] = audit.compactions.map((c, i) => ({
    text: `Compaction ${i + 1} of ${audit.compactions.length} · ${c.trigger} · ${fmtInt(c.pre_tokens ?? 0)} → ${fmtInt(c.summary_est_tokens)} tokens`,
    ratio: (c.pre_tokens ?? 0) / maxPre,
  }));

  const toggleMode = () => setMode(mode === 'light' ? 'dark' : 'light');

  return (
    <>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
        Skip to the report
      </a>
      <div className="progress" aria-hidden="true">
        <div ref={progress} />
      </div>

      <div className="shell">
        <aside className="side">
          <a className="brand" href={pageHref('overview')} aria-label="Uncompact, overview">
            <Mark />
            uncompact
          </a>
          <nav className="side-nav" aria-label="Report pages">
            {sideItems.map((it) => {
              const here = page === it.id;
              const stat = stats[it.id];
              return (
                <React.Fragment key={it.id}>
                  <a href={pageHref(it.id)} className={here ? 'is-here' : ''} aria-current={here ? 'page' : undefined}>
                    <i className="side-tick" aria-hidden="true" />
                    <span className="side-n">{it.n}</span>
                    <span className="side-l">{it.label}</span>
                    {stat && (
                      <span className="side-s" title={`${stat[0]} ${stat[1]}`}>
                        {stat[0]}
                        <span className="sr"> {stat[1]}</span>
                      </span>
                    )}
                  </a>
                  {here && figs.length > 1 && (
                    <ol className="side-figs" aria-label="Figures on this page">
                      <li className="side-figs-h" aria-hidden="true">
                        Figures
                      </li>
                      {figs.map((f) => (
                        <li key={f.id}>
                          <a href={pageHref(page, f.id)} className={figHere === f.id ? 'is-in' : ''} title={f.title}>
                            <span>{f.n}</span>
                            {f.title}
                          </a>
                        </li>
                      ))}
                    </ol>
                  )}
                </React.Fragment>
              );
            })}
          </nav>
          <div className="side-foot">
            <button type="button" className="link-btn" onClick={() => setCardOpen(true)}>
              Share card <Kbd>X</Kbd>
            </button>
            <button type="button" className="link-btn" onClick={toggleMode}>
              {mode === 'light' ? 'Dark mode' : 'Light mode'} <Kbd>T</Kbd>
            </button>
            <button type="button" className="link-btn" onClick={() => setHelpOpen(true)}>
              Shortcuts <Kbd>?</Kbd>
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
            <nav className="top-nav" aria-label="Report pages" ref={topNav}>
              {sideItems.map((it) => (
                <a
                  key={it.id}
                  href={pageHref(it.id)}
                  className={page === it.id ? 'is-here' : ''}
                  aria-current={page === it.id ? 'page' : undefined}
                >
                  {it.label}
                </a>
              ))}
            </nav>
            <div className="top-actions">
              <button type="button" className="link-btn top-card" onClick={() => setCardOpen(true)}>
                Share card
              </button>
              <button type="button" className="link-btn" onClick={toggleMode}>
                {mode === 'light' ? 'Dark' : 'Light'}
              </button>
              <a className="btn btn-solid" href={REPO} target="_blank" rel="noreferrer">
                GitHub ↗
              </a>
            </div>
          </div>
        </header>

        <main className="wrap" id="main" tabIndex={-1}>
          <Crash key={page}>
            <div className="page">
              {page === 'overview' && (
                <>
                  <section className="hero">
                    <div className="hero-copy">
                      <p className="eyebrow">An agent flight recorder, built on SubQ Savant 1.4 and Snap 1.3</p>
                      <h1 className="h1" tabIndex={-1}>
                        Read the
                        <br />
                        <span className="whole">whole tape</span>,
                        <br />
                        not the <FadeWord text="summary" />
                      </h1>
                      <p className="lede">
                        Coding agents forget every time they compact. Uncompact loads an agent’s entire session history
                        into one prompt, {fmtTok(m.wispPromptTokens)} tokens here, and reports what the summaries
                        dropped: lost rules, “done” claims that were not, mistakes made twice. Every finding points at
                        the exact records.
                      </p>
                      <div className="hero-cta">
                        <a className="btn btn-solid btn-lg" href={pageHref('erasure')}>
                          Start with what was lost <span aria-hidden="true">→</span>
                        </a>
                        <a className="btn btn-line btn-lg" href={pageHref('run')}>
                          Run it on your own sessions
                        </a>
                      </div>
                      <div className="cli">
                        <span className="cli-p" aria-hidden="true">
                          $
                        </span>
                        <code>{cli}</code>
                        <CopyButton text={cli} />
                      </div>
                      <p className="cli-note">Reads your logs and counts the tokens. Nothing is uploaded on a dry run.</p>
                    </div>

                    <div className="glance">
                      <h2 className="glance-title">Results at a glance, the unflattering ones included</h2>
                      <ul>
                        {glance.map((g) => (
                          <li key={g.what}>
                            <a href={g.href} className={g.bad ? 'is-bad' : ''}>
                              <span className="glance-what">{g.what}</span>
                              {g.ratio && <Meter p={g.ratio[0] / g.ratio[1]} n={g.ratio[1]} pitch={72 / g.ratio[1]} h={12} />}
                              <b>{g.value}</b>
                            </a>
                          </li>
                        ))}
                      </ul>
                      <p className="glance-note">
                        One tick per item. Two public MIT archives. No model judges the benchmark. Questions and scorer
                        were committed before the first run.
                      </p>
                    </div>
                  </section>

                  <Tape
                    audit={audit}
                    benchmark={benchmark}
                    v2={v2}
                    goldItems={goldItems}
                    uncompacted={uncompacted}
                    onToggle={() => setUncompacted((v) => !v)}
                    selectedId={goldPick}
                    onSelect={setGoldPick}
                  />

                  <nav className="contents" aria-labelledby="contents-h">
                    <h2 className="contents-h" id="contents-h">
                      The report, in five parts
                    </h2>
                    <ol>
                      {PAGES.map((p, i) => (
                        <li key={p.id}>
                          <a href={pageHref(p.id)}>
                            <span className="contents-n">{String(i + 1).padStart(2, '0')}</span>
                            <span className="contents-t">
                              <b>{p.title}</b>
                              <span>{blurbs[p.id]}</span>
                            </span>
                            <span className="contents-go">
                              {stats[p.id] && <b title={stats[p.id]![1]}>{stats[p.id]![0]}</b>}
                              <span>
                                {p.label} <i aria-hidden="true">→</i>
                              </span>
                            </span>
                          </a>
                        </li>
                      ))}
                    </ol>
                  </nav>
                </>
              )}

              {page === 'erasure' && (
                <Erasure
                  audit={audit}
                  benchmark={benchmark}
                  unprompted={unprompted}
                  hookIntervention={hookIntervention}
                  wall={walls[0]}
                />
              )}
              {page === 'benchmark' && (
                <Benchmark benchmark={benchmark} v2={v2} v3={v3} goldItems={goldItems} wall={walls[1]} pick={goldPick} onPick={setGoldPick} />
              )}
              {page === 'fleet' && (
                <Fleet
                  fleet={fleet}
                  sft1000={sft1000}
                  snap1000={snap1000}
                  crossModel38m={crossModel38m}
                  hfPatchAudit={hfPatchAudit}
                  counterfactualHacks={counterfactualHacks}
                  operatingPointCurve={operatingPointCurve}
                  wall={walls[2]}
                />
              )}
              {page === 'findings' && <Findings audit={audit} wall={walls[3]} />}
              {page === 'run' && <RunIt audit={audit} wall={walls[4]} repo={REPO} />}

              {page !== 'overview' && <Pager page={page} />}
            </div>
          </Crash>

          <footer className="foot">
            <div className="foot-row">
              <span className="brand">
                <Mark />
                uncompact
              </span>
              <span>Built for the Contextmaxxing Competition · MIT licence · not affiliated with the tools it names</span>
              <a href={REPO} target="_blank" rel="noreferrer">
                github.com/cosmoh8sgrass/uncompact ↗
              </a>
            </div>
            <div className="foot-row foot-keys">
              <span>
                <Kbd>U</Kbd> flips the tape
              </span>
              <span>
                <Kbd>N</Kbd> <Kbd>P</Kbd> next and previous part
              </span>
              <span>
                <Kbd>T</Kbd> theme
              </span>
              <button type="button" className="link-btn" onClick={() => setHelpOpen(true)}>
                All shortcuts <Kbd>?</Kbd>
              </button>
              <button
                type="button"
                className="link-btn foot-top"
                onClick={() => {
                  window.scrollTo({ top: 0 });
                  document.getElementById('main')?.focus({ preventScroll: true });
                }}
              >
                Back to top ↑
              </button>
            </div>
          </footer>
        </main>
      </div>

      <ShareCard
        open={cardOpen}
        onClose={() => setCardOpen(false)}
        benchmark={benchmark}
        v2={v2}
        v3={v3}
        fleet={fleet}
        sft1000={sft1000}
        crossModel38m={crossModel38m}
      />
      <Shortcuts open={helpOpen} onClose={() => setHelpOpen(false)} />
    </>
  );
}

const Shortcuts: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const ref = useDialog<HTMLDivElement>(open, onClose);
  if (!open) return null;
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="keys-h" ref={ref} onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2 id="keys-h">Keyboard shortcuts</h2>
          <button type="button" className="link-btn" onClick={onClose} data-autofocus>
            Close <Kbd>Esc</Kbd>
          </button>
        </div>
        <dl className="keys">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={what}>
              <dt>
                {keys.map((k, i) => (k === '…' ? <span key={i}>to</span> : <Kbd key={i}>{k}</Kbd>))}
              </dt>
              <dd>{what}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
};

const Pager = ({ page }: { page: Exclude<PageId, 'overview'> }) => {
  const i = PAGES.findIndex((p) => p.id === page);
  const prev = PAGES[i - 1];
  const next = PAGES[i + 1];
  return (
    <nav className="pager" aria-label="Previous and next part">
      <a href={pageHref(prev ? prev.id : 'overview')}>
        <span>
          ← {prev ? `Part ${String(i).padStart(2, '0')}` : 'Back to'} <Kbd>P</Kbd>
        </span>
        <b>{prev ? prev.label : 'Overview'}</b>
      </a>
      {next ? (
        <a href={pageHref(next.id)} className="pager-next">
          <span>
            <Kbd>N</Kbd> Part {String(i + 2).padStart(2, '0')} →
          </span>
          <b>{next.title}</b>
        </a>
      ) : (
        <a href={pageHref('overview', 'fig-1')} className="pager-next">
          <span>End of the report →</span>
          <b>Back to the tape</b>
        </a>
      )}
    </nav>
  );
};

/** If one page throws, say so and leave the navigation working, instead of a blank screen. */
class Crash extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="crash" role="alert">
        <h1 className="h2">This page failed to draw</h1>
        <p className="prose">
          The other pages still work from the menu. The error was: <code>{this.state.error.message}</code>
        </p>
        <a className="btn btn-solid" href={pageHref('overview')}>
          Back to the overview
        </a>
      </div>
    );
  }
}

export default App;
