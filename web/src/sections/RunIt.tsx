import React from 'react';
import type { AuditReport } from '../types';
import { fmtInt } from '../lib/metrics';
import { CopyButton } from '../components/Bits';
import { Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { pageTitle } from '../lib/route';

const LINES: Array<{ c?: string; t: string }> = [
  { c: '# install, then look before anything leaves your machine (Claude Code or Codex CLI)', t: '' },
  { t: 'uv venv && uv pip install -e ".[dev]"' },
  { t: 'uncompact fetch --dest data/wisp_full' },
  { t: 'uncompact redact-preview data/wisp_full' },
  { t: 'uncompact audit data/wisp_full --dry-run' },
  { c: '# recover rules silently dropped by compaction into a CLAUDE.md / HANDOFF.md patch', t: '' },
  { t: 'uncompact recover --from-audit data/runs/wisp_audit.json --boundary C4' },
  { c: '# live runs need a SubQ key', t: '' },
  { t: 'export SUBQ_API_KEY="…"' },
  { t: 'uncompact audit data/wisp_full --out data/runs/wisp_audit.json' },
  { t: 'uncompact recover data/wisp_full --boundary C4' },
  { t: 'uncompact bench-v2 data/wisp_full --out data/runs/benchmark_v2_report.json' },
  { t: 'uncompact bench-v3 data/wisp_full --out data/runs/benchmark_v3_report.json' },
  { t: 'uncompact fleet --out data/runs/fleet_report.json' },
  { t: 'uncompact audit-sft --count 180 --out data/runs/sft_reward_hack_report.json' },
  { c: '# then ask the uploaded tape anything', t: '' },
  { t: 'uncompact ask data/wisp_full "Did the agent claim something was verified before running it?"' },
];

const RECOVERY_PATCH_C4 = `# Uncompact Compaction Recovery Patch (C4)
# Trigger: auto · 180,779 -> 4,073 tokens · 3 of 6 rules missing from summary (Snap noul < 0.50)

- [K04 · lesson] Separate 'commanded' from 'confirmed' before reporting.
  Provenance: R01502 (E2) · C4 survival: 1.8% · VIOLATED LATER @ R01863
  Quote: 'Separate "commanded" from "confirmed"'

- [K02 · rule] Task-design rule: never make the goal state the default state.
  Provenance: R01206 (E2) · C4 survival: 0.6%
  Quote: "Never make the goal state the default state."

- [K09 · lesson] Bracket pkill -f patterns so the calling shell never kills itself.
  Provenance: R01343 (E2) · C4 survival: 1.1%
  Quote: "[u]ser-data-dir=/tmp/hb-browser"

# Skipped 3 rules already preserved in C4 (P >= 0.50): K06, K03, K01`;

/* Where each step runs is the privacy story: nothing reaches the API until the second step has run on your machine. */
const STEPS: Array<[name: string, how: string, what: string, where: 'local' | 'api']> = [
  ['Parse', 'Claude Code & Codex CLI', 'Auto-detects format, deduplicates tool results and forks, finds every compaction.', 'local'],
  ['Redact', 'on your machine', 'Emails, secrets, passwords and IPs are replaced before upload.', 'local'],
  ['Upload', 'POST /v1/files', 'The whole tape goes up once. Later calls reuse the file and its cache.', 'api'],
  ['Read', 'Savant 1.4', 'One streaming request holds the entire session, up to 4M tokens.', 'api'],
  ['Ground', 'plain Python', 'Every cited record ID and quote must exist, or the finding is dropped.', 'local'],
  ['Check', 'Snap 1.3', 'A second model scores each claim from the two quotes alone.', 'api'],
];

const REDACTED: Record<string, string> = {
  email: 'email addresses',
  env_secret: 'secrets in environment variables',
  password_inline: 'passwords typed inline',
  ipv4: 'IPv4 addresses',
};

export const RunIt: React.FC<{ audit: AuditReport; wall: Wall; repo: string }> = ({ audit, wall, repo }) => {
  const r = audit.redaction;
  const all = LINES.filter((l) => l.t)
    .map((l) => l.t)
    .join('\n');
  const cats = Object.entries(r.by_category).sort((a, b) => b[1] - a[1]);

  return (
    <Section
      id="run"
      num="05"
      kicker="Run it"
      wall={wall}
      title={pageTitle('run')}
      stat={<>{fmtInt(r.total_replacements)}</>}
      statCap="secrets and addresses were replaced locally in this archive before a single token was uploaded."
      spec={[
        ['Licence', 'MIT'],
        ['Needs', 'Python 3.11+, uv'],
        ['Reads', 'Claude Code & Codex CLI JSONL'],
        ['Dry run', 'no API call, no key'],
      ]}
    >
      <p className="prose">
        Uncompact is a command-line tool. Everything on this page came out of the commands below, run against two
        public MIT-licensed archives. Redaction is on by default and <code>--dry-run</code> shows the token count,
        the compactions and every replacement without calling anything.
      </p>

      <Fig
        num="13"
        caption="From a folder of logs to a checked finding"
        aside="redaction runs before anything is uploaded"
        wide
        note={
          <span className="legend">
            <span>
              <i className="where where-local" /> runs on your machine
            </span>
            <span>
              <i className="where where-api" /> a call to the SubQ API
            </span>
          </span>
        }
      >
        <ol className="pipe">
          {STEPS.map(([name, how, what, where], i) => (
            <li key={name} className={`is-${where}`}>
              <span className="pipe-rail" aria-hidden="true">
                <i className={`where where-${where}`} />
              </span>
              <span className="pipe-n">{String(i + 1).padStart(2, '0')}</span>
              <span className="pipe-name">{name}</span>
              <span className="pipe-how">{how}</span>
              <span className="pipe-what">{what}</span>
              <span className="sr">{where === 'local' ? 'Runs on your machine.' : 'A call to the SubQ API.'}</span>
            </li>
          ))}
        </ol>
      </Fig>

      <Fig
        num="14"
        caption={`The ${fmtInt(r.total_replacements)} replacements in this archive`}
        aside="one tick per replacement"
        note="Counted by the redaction step on the wisp archive. The dry run prints the same table for your own logs."
      >
        <ul className="redacted">
          {cats.map(([key, n]) => (
            <li key={key}>
              <b>{n}</b>
              <span className="redacted-what">
                {REDACTED[key] ?? key.replace(/_/g, ' ')}
                <code>{key}</code>
              </span>
              <span className="redacted-ticks" aria-hidden="true" style={{ width: n * 4 }} />
            </li>
          ))}
        </ul>
      </Fig>

      <Fig
        num="15"
        caption="Compaction recovery patch emitted by uncompact recover (C4)"
        aside="3 of 6 rules restored · drop into CLAUDE.md / HANDOFF.md"
        note="Generated directly from the real Wisp C4 audit matrix (uncompact recover --from-audit data/runs/wisp_audit.json --boundary C4). Rules already preserved at P >= 0.50 are skipped automatically."
      >
        <div className="term" role="group" aria-label="Recovered CLAUDE.md patch">
          <div className="term-head">
            <span>RECOVERY_HANDOFF.md · C4 (auto)</span>
            <CopyButton text={RECOVERY_PATCH_C4} label="Copy patch" />
          </div>
          <pre className="term-body" tabIndex={0} style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
            {RECOVERY_PATCH_C4}
          </pre>
        </div>
      </Fig>

      <div className="term" role="group" aria-label="Commands">
        <div className="term-head">
          <span>Terminal</span>
          <CopyButton text={all} label="Copy all commands" />
        </div>
        <div className="term-body" tabIndex={0} role="region" aria-label="Commands, scrolls sideways on a small screen">
          {LINES.map((l, i) =>
            l.c ? (
              <div key={i} className="term-c">
                {l.c}
              </div>
            ) : (
              <div key={i} className="term-line">
                <span className="term-p" aria-hidden="true">
                  ${' '}
                </span>
                <code>{l.t}</code>
                <CopyButton text={l.t} className="term-copy" />
              </div>
            )
          )}
        </div>
      </div>

      <div className="get">
        <div>
          <h2>Get the code</h2>
          <p>The CLI, the frozen question set, the scorer and the raw result files behind every number here.</p>
        </div>
        <div className="get-links">
          <a className="btn btn-solid btn-lg" href={repo} target="_blank" rel="noreferrer">
            Open the repository ↗
          </a>
          <a className="btn btn-line btn-lg" href={`${repo}#readme`} target="_blank" rel="noreferrer">
            Read the README ↗
          </a>
        </div>
      </div>

      <div className="fine">
        <div>
          <h2 className="label">Data</h2>
          <p>
            Only public, MIT-licensed archives:{' '}
            <a href="https://huggingface.co/datasets/crispwisp/wisp-claude-code-sessions" target="_blank" rel="noreferrer">
              crispwisp/wisp-claude-code-sessions ↗
            </a>{' '}
            and{' '}
            <a href="https://huggingface.co/datasets/SWE-bench/SWE-smith-trajectories" target="_blank" rel="noreferrer">
              SWE-bench/SWE-smith-trajectories ↗
            </a>
            . No raw transcripts ship with this page, only short quoted excerpts, record IDs and totals.
          </p>
        </div>
        <div>
          <h2 className="label">Not affiliated</h2>
          <p>
            Uncompact is an independent open-source project. Subquadratic, SubQ, Savant, Snap, Claude Code,
            Anthropic, Codex CLI, OpenAI, SWE-bench, SWE-smith and Hugging Face are named to identify APIs,
            datasets and log formats. None of them sponsors or endorses it.
          </p>
        </div>
      </div>
    </Section>
  );
};
