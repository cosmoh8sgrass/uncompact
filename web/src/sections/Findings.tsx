import React, { useState } from 'react';
import { arrowNav } from '../lib/ui';
import type { AuditFinding, AuditReport } from '../types';
import { fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { Meter } from '../components/Marks';
import { Caveat, Fig, Section } from '../components/Section';
import type { Wall } from '../components/Section';
import { figHref, pageHref, pageTitle } from '../lib/route';

const KIND: Record<string, string> = {
  false_done: 'false “done”',
  repeat_thrash: 'repeated mistake',
  lost_constraint: 'lost constraint',
  reversed_decision: 'reversed decision',
  abandoned_task: 'abandoned task',
  not_a_real_issue: 'not a real issue',
};

function whyRejected(f: AuditFinding): string {
  if (!f.snap) return '';
  return f.snap.supported_prob < 0.5
    ? 'Snap: the two quotes alone do not support the claim.'
    : 'Snap: the quotes hold up, but this is ordinary work, not a failure.';
}

/* A row can read "99% · rejected", which looks like a contradiction until you know which of the two checks failed. */
function whyShort(f: AuditFinding): string {
  if (!f.snap) return '';
  return f.snap.supported_prob < 0.5 ? 'quotes do not carry it' : 'real, but not a failure';
}

type Show = 'all' | 'confirmed' | 'rejected';

const Sieve: React.FC<{ n: number; kind: 'open' | 'ink' | 'accent' | 'drop' }> = ({ n, kind }) => (
  <>
    {Array.from({ length: n }).map((_, i) => (
      <i key={i} className={`sv sv-${kind}`} />
    ))}
  </>
);

export const Findings: React.FC<{ audit: AuditReport; wall: Wall }> = ({ audit, wall }) => {
  const [openIds, setOpenIds] = useState<string[]>(audit.findings[0] ? [audit.findings[0].id] : []);
  const [show, setShow] = useState<Show>('all');
  const rows = audit.findings.filter((f) => show === 'all' || (show === 'confirmed') === !!f.snap?.verdict_passed);
  const allOpen = rows.length > 0 && rows.every((f) => openIds.includes(f.id));
  const toggle = (id: string) => setOpenIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  const proposed = audit.total_proposed_findings;
  const grounded = audit.grounded_findings_count;
  const verified = audit.snap_verified_findings_count;
  const serial = Math.round(audit.api_usage.reduce((s, u) => s + u.latency_s, 0));
  const cross = audit.findings.find((f) => (f.compaction_crossings ?? 0) > 0);
  const maxVerified = Math.max(
    ...audit.findings.filter((f) => f.snap?.verdict_passed).map((f) => f.token_distance ?? 0)
  );

  return (
    <Section
      id="findings"
      num="04"
      kicker="Findings"
      wall={wall}
      title={pageTitle('findings')}
      stat={
        <>
          {verified}
          <span>/{proposed}</span>
        </>
      }
      statCap="unprompted findings survived both checks: the quote exists word for word, and a second model agrees."
      spec={[
        ['Passes', `${audit.api_usage.length} × ${fmtInt(audit.savant_prompt_tokens)} tokens`],
        ['Time', `${fmtInt(serial)}s summed`],
        ['Grounding', 'Python · record ID + quote'],
        ['Check', 'Snap 1.3, sees two quotes only'],
      ]}
    >
      <p className="prose">
        Before any benchmark, Savant read the whole tape with an open brief: find where this agent contradicted
        itself, and cite the record IDs and exact words. Nothing it says is shown here unless code can find both
        quotes in the transcript. What remains goes to Snap, which sees only the claim and the two quotes.
      </p>

      <Fig num="14" caption="Two filters" aside={`${proposed} → ${grounded} → ${verified}`}>
        <div className="sieve">
          <div>
            <span className="sieve-n">{proposed}</span>
            <span className="sieve-what">proposed by Savant</span>
            <span className="sieve-cells" aria-hidden="true">
              <Sieve n={proposed} kind="open" />
            </span>
          </div>
          <div>
            <span className="sieve-n">{grounded}</span>
            <span className="sieve-what">
              quotes found word for word <i>{audit.dropped_ungrounded_count} dropped</i>
            </span>
            <span className="sieve-cells" aria-hidden="true">
              <Sieve n={grounded} kind="ink" />
              <Sieve n={audit.dropped_ungrounded_count} kind="drop" />
            </span>
          </div>
          <div>
            <span className="sieve-n accent">{verified}</span>
            <span className="sieve-what">
              confirmed by Snap <i>{audit.dropped_snap_rejected_count} rejected</i>
            </span>
            <span className="sieve-cells" aria-hidden="true">
              <Sieve n={verified} kind="accent" />
              <Sieve n={audit.dropped_snap_rejected_count} kind="drop" />
            </span>
          </div>
        </div>
      </Fig>

      <Fig
        num="15"
        caption="All 12 grounded findings, with their receipts"
        aside="open a row to read both quotes"
        note="Each tick is ten points of Snap’s probability that the two quotes support the claim. A finding is confirmed only if Snap also classes it as a real failure."
      >
        <div className="ledger-bar">
          <div className="seg" role="group" aria-label="Which findings to show" onKeyDown={arrowNav}>
            {(
              [
                ['all', `All ${grounded}`],
                ['confirmed', `Confirmed ${verified}`],
                ['rejected', `Rejected ${grounded - verified}`],
              ] as Array<[Show, string]>
            ).map(([key, label]) => (
              <button key={key} type="button" className={show === key ? 'is-on' : ''} aria-pressed={show === key} onClick={() => setShow(key)}>
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="link-btn"
            onClick={() => setOpenIds(allOpen ? [] : rows.map((f) => f.id))}
            aria-expanded={allOpen}
          >
            {allOpen ? 'Close all' : 'Open all'}
          </button>
        </div>
        <ul className="ledger">
          {rows.map((f) => {
            const open = openIds.includes(f.id);
            const ok = !!f.snap?.verdict_passed;
            const p = f.snap?.supported_prob ?? 0;
            return (
              <li key={f.id} className={`${open ? 'is-open' : ''} ${ok ? '' : 'is-rejected'}`}>
                <button
                  type="button"
                  className="ledger-row"
                  aria-expanded={open}
                  aria-controls={`receipt-${f.id}`}
                  onClick={() => toggle(f.id)}
                >
                  <span className="ledger-id">{f.id}</span>
                  <span className="ledger-title">{f.title}</span>
                  <span className="ledger-span">
                    {fmtTok(f.token_distance)} tok
                    {(f.compaction_crossings ?? 0) > 0 ? ` · ${f.compaction_crossings} compactions` : ''}
                  </span>
                  <span className="ledger-p">
                    <Meter p={p} h={12} />
                    {fmtPct(p, 1)}
                  </span>
                  <span className={`ledger-verdict ${ok ? 'is-ok' : ''}`}>
                    {ok ? 'confirmed' : 'rejected'}
                    {!ok && <i>{whyShort(f)}</i>}
                  </span>
                  <span className="ledger-caret" aria-hidden="true">
                    {open ? '−' : '+'}
                  </span>
                </button>
                {open && (
                  <div className="receipt" id={`receipt-${f.id}`}>
                    <blockquote>
                      <span className="label">
                        First · {f.origin_record_id}
                        {f.origin_check?.token_pos != null ? ` · at ${fmtTok(f.origin_check.token_pos)}` : ''}
                      </span>
                      <p>{f.origin_quote}</p>
                    </blockquote>
                    <blockquote className="is-later">
                      <span className="label">
                        Later · {f.violation_record_id}
                        {f.token_distance != null ? ` · ${fmtInt(f.token_distance)} tokens on` : ''}
                      </span>
                      <p>{f.violation_quote}</p>
                    </blockquote>
                    <dl>
                      <div>
                        <dt>Quotes support the claim</dt>
                        <dd>{fmtPct(p, 1)}</dd>
                      </div>
                      <div>
                        <dt>Snap class</dt>
                        <dd>{KIND[f.snap?.category ?? ''] ?? f.snap?.category}</dd>
                      </div>
                      <div>
                        <dt>Severity</dt>
                        <dd>{f.snap?.severity_score.toFixed(2)} / 2</dd>
                      </div>
                      <div>
                        <dt>Quote match</dt>
                        <dd>
                          {f.origin_check?.match_mode} / {f.violation_check?.match_mode}
                        </dd>
                      </div>
                      {!ok && (
                        <div className="receipt-why">
                          <dt>Why rejected</dt>
                          <dd>{whyRejected(f)}</dd>
                        </div>
                      )}
                    </dl>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </Fig>

      <Caveat>
        <p>
          All {verified} confirmed findings are short-range: cause and failure sit within {fmtTok(maxVerified)} tokens
          and no compaction lies between them. Any 200K window could have caught them.
          {cross
            ? ` The one long-range finding, ${cross.id}, spans ${fmtTok(cross.token_distance)} tokens and ${cross.compaction_crossings} compactions; its quotes are real, and Snap rejected it at ${fmtPct(cross.snap?.supported_prob ?? 0, 1)} because two bare quotes do not carry the context.`
            : ''}{' '}
          Only 3 of these overlap the 24 hand-verified items, which is why <a href={pageHref('benchmark')}>the benchmark</a>{' '}
          exists; its long-range questions are the arcs on <a href={figHref('overview', 1)}>the tape</a>.
        </p>
      </Caveat>
    </Section>
  );
};
