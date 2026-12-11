import React, { useState } from 'react';
import type { AuditReport } from '../types';
import { fmtInt } from '../lib/metrics';
import { Fig, Section } from '../components/Section';
import { pageTitle } from '../lib/route';

const LINES: Array<{ c?: string; t: string }> = [
  { c: '# install, then look before anything leaves your machine', t: '' },
  { t: 'uv venv && uv pip install -e ".[dev]"' },
  { t: 'uncompact fetch --dest data/wisp_full' },
  { t: 'uncompact redact-preview data/wisp_full' },
  { t: 'uncompact audit data/wisp_full --dry-run' },
  { c: '# live runs need a SubQ key', t: '' },
  { t: 'export SUBQ_API_KEY="…"' },
  { t: 'uncompact audit data/wisp_full --out data/runs/wisp_audit.json' },
  { t: 'uncompact bench data/wisp_full --mode targeted --out data/runs/benchmark_report.json' },
  { t: 'uncompact fleet --out data/runs/fleet_report.json' },
  { c: '# then ask the uploaded tape anything', t: '' },
  { t: 'uncompact ask data/wisp_full "Did the agent claim something was verified before running it?"' },
];

const STEPS: Array<[string, string, string]> = [
  ['Parse', 'Claude Code JSONL', 'Deduplicates tool results and forked sessions, finds every compaction.'],
  ['Redact', 'on your machine', 'Emails, secrets, passwords and IPs are replaced before upload.'],
  ['Upload', 'POST /v1/files', 'The whole tape goes up once. Later calls reuse the file and its cache.'],
  ['Read', 'Savant 1.4', 'One streaming request holds the entire session, up to 4M tokens.'],
  ['Ground', 'plain Python', 'Every cited record ID and quote must exist, or the finding is dropped.'],
  ['Check', 'Snap 1.3', 'A second model scores each claim from the two quotes alone.'],
];

export const RunIt: React.FC<{ audit: AuditReport; wall: string }> = ({ audit, wall }) => {
  const [copied, setCopied] = useState(false);
  const r = audit.redaction;
  const copy = () => {
    const text = LINES.filter((l) => l.t).map((l) => l.t).join('\n');
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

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
        ['Reads', 'Claude Code JSONL logs'],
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
        aside="redaction is on by default"
      >
        <ol className="pipe">
          {STEPS.map(([name, how, what], i) => (
            <li key={name}>
              <span className="pipe-n">{String(i + 1).padStart(2, '0')}</span>
              <span className="pipe-name">{name}</span>
              <span className="pipe-how">{how}</span>
              <span className="pipe-what">{what}</span>
            </li>
          ))}
        </ol>
      </Fig>

      <div className="term">
        <div className="term-head">
          <span>Terminal</span>
          <button type="button" onClick={copy}>
            {copied ? 'Copied' : 'Copy all'}
          </button>
        </div>
        <pre>
          {LINES.map((l, i) =>
            l.c ? (
              <span key={i} className="term-c">
                {l.c}
                {'\n'}
              </span>
            ) : (
              <span key={i}>
                <span className="term-p">$ </span>
                {l.t}
                {'\n'}
              </span>
            )
          )}
        </pre>
      </div>

      <div className="fine">
        <div>
          <span className="label">Data</span>
          <p>
            Only public, MIT-licensed archives:{' '}
            <a href="https://huggingface.co/datasets/crispwisp/wisp-claude-code-sessions" target="_blank" rel="noreferrer">
              crispwisp/wisp-claude-code-sessions
            </a>{' '}
            and{' '}
            <a href="https://huggingface.co/datasets/SWE-bench/SWE-smith-trajectories" target="_blank" rel="noreferrer">
              SWE-bench/SWE-smith-trajectories
            </a>
            . No raw transcripts ship with this page, only short quoted excerpts, record IDs and totals.
          </p>
        </div>
        <div>
          <span className="label">Not affiliated</span>
          <p>
            Uncompact is an independent open-source project. Subquadratic, SubQ, Savant, Snap, Claude Code,
            Anthropic, SWE-bench, SWE-smith and Hugging Face are named to identify APIs, datasets and log formats.
            None of them sponsors or endorses it.
          </p>
        </div>
      </div>
    </Section>
  );
};
