import React from 'react';
import type { AuditReport } from '../types';
import { fmtInt } from '../lib/metrics';
import { CopyButton } from '../components/Bits';
import { DropInspector } from '../components/DropInspector';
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
  { c: '# wire auto-recovery into Claude Code SessionStart (compact) hook', t: '' },
  { t: 'uncompact hook-install --dry-run' },
  { t: 'uncompact hook-install' },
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

const RECOVERY_PATCH_C4 = `# Uncompact Live Compaction Recovery Patch (C4 · zero hand-picked rules)
# Trigger: auto · 180,779 -> 4,073 tokens · 12 of 18 Arm A consensus rules missing (Snap noul < 0.50)

- [P67 · user_rule] Record the real model slug, never a vague label like 'claude (subscription)'.
  Provenance: R01797 (E2) · C4 survival: 1.5% · VIOLATED LATER @ R01927
  Quote: "claude (subscription) isnt a valid model you need the slug."

- [P27 · user_rule] Generate passwords with a generator and store them only on this desktop.
  Provenance: R00437 (E1) · C4 survival: 0.5%
  Quote: "Use a pw generator and store the pw on this desktop. This is damage control."

- [P68 · architecture] Keep fixed generous timeout floors; never scale timeouts per model.
  Provenance: R01639 (E2) · C4 survival: 1.1%
  Quote: "a per-model --timeout-scale would make pass-rates incomparable and smuggle speed into correctness"

- [P46 · lesson] Give every helper a contract self-test; unexecuted code is a hypothesis, not code.
  Provenance: R01404 (E2) · C4 survival: 1.9%
  Quote: "a helper nothing executes is not code, it is a hypothesis"

- [P54 · scope] Never modify anything under ~/.local/share/omarchy/; it is read-only Omarchy source.
  Provenance: R00025 (E0) · C4 survival: 3.3%
  Quote: "For end-user customization tasks, NEVER modify anything in ~/.local/share/omarchy/"

- [P45 · lesson] Force a non-goal start state so the noop cannot pass by default.
  Provenance: R01206 (E2) · C4 survival: 8.3%
  Quote: "Never make the goal state the default state."

# (+ 6 more restored rules: P60, P04, P51, P21, P42, P64 · skipped 6 preserved rules at P >= 0.50)`;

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
        Uncompact is a command-line tool and drop-in Claude Code compaction hook. Everything on this page came out of
        the commands below, run against two public MIT-licensed archives. Redaction is on by default,{' '}
        <code>--dry-run</code> shows the token count, compactions and every replacement without calling anything, and{' '}
        <code>uncompact hook-install</code> wires <code>uncompact hook-run</code> into Claude Code’s{' '}
        <code>SessionStart</code> (<code>matcher: "compact"</code>) hook so erased rules are injected back into the
        session automatically after compaction.
      </p>

      <div className="rerun" style={{ marginTop: 28, marginBottom: 28 }}>
        <h2 className="rerun-h">Inspect your own session in the browser (0 bytes uploaded)</h2>
        <DropInspector />
      </div>

      <Fig
        num="18"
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
        num="19"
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
        num="20"
        caption="Live compaction recovery patch emitted by uncompact recover (C4)"
        aside="12 of 18 consensus rules restored · zero hand-picked rules · drop into CLAUDE.md / HANDOFF.md"
        note="Excerpt of the live un-handpicked C4 recovery patch generated by Arm A full-context Savant consensus + Snap 1.3 survival scoring (data/runs/unprompted_recover_bench/live_patches/RECOVERY_C4.md). Rules preserved at P >= 0.50 are skipped automatically."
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
