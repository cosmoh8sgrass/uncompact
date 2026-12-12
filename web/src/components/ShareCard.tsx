import React, { useEffect, useState } from 'react';
import type { BenchmarkReport, BenchmarkV2, BenchmarkV3, CrossModel38mReport, FleetReport, SftAudit1000 } from '../types';
import { fmtTok } from '../lib/metrics';
import { FadeWord, Mark, Meter } from './Marks';
import { Kbd } from './Bits';
import { useDialog } from './Dialog';

const CARD_W = 1200;
const CARD_H = 630;

export const ShareCard: React.FC<{
  open: boolean;
  onClose: () => void;
  benchmark: BenchmarkReport;
  v2: BenchmarkV2;
  v3: BenchmarkV3;
  fleet: FleetReport;
  sft1000: SftAudit1000;
  crossModel38m: CrossModel38mReport;
}> = ({ open, onClose, benchmark, v2, v3, fleet, sft1000, crossModel38m }) => {
  const [scale, setScale] = useState(1);
  const ref = useDialog<HTMLDivElement>(open, onClose);

  useEffect(() => {
    if (!open) return;
    const fit = () =>
      setScale(Math.min(1, (window.innerWidth - 32) / CARD_W, (window.innerHeight - 96) / CARD_H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [open]);

  if (!open) return null;

  const base = benchmark.natural_compaction_baseline;
  const checked = base.cross_compaction_gold_checked ?? 12;
  const kept = base.preserved_in_native_summaries ?? 0;
  const exactV2 = (id: string) => v2.arms.find((a) => a.arm_id === id)?.positives.majority_correct;
  const exactV3 = (id: string) => v3.arms.find((a) => a.arm_id === id)?.positives.majority_correct;

  return (
    <div className="card-scrim scrim" role="dialog" aria-modal="true" aria-label="Share card" onClick={onClose} ref={ref}>
      <div className="card-bar" style={{ width: CARD_W * scale }} onClick={(e) => e.stopPropagation()}>
        <span>
          Share card · 1200 × 630{scale < 1 ? `, shown at ${Math.round(scale * 100)}%` : ''} · screenshot it for the post
        </span>
        <button type="button" className="link-btn" onClick={onClose} data-autofocus>
          Close <Kbd>Esc</Kbd>
        </button>
      </div>
      <div
        className="card-fit"
        style={{ width: CARD_W * scale, height: CARD_H * scale }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="card" style={{ transform: `scale(${scale})` }}>
          <div className="card-top">
            <span className="brand">
              <Mark size={22} />
              uncompact
            </span>
            <span className="card-url">github.com/cosmoh8sgrass/uncompact</span>
          </div>
          <h2 className="card-h">
            Read the <span className="whole">whole tape</span>,
            <br />
            not the <FadeWord text="summary" />
          </h2>
          <p className="card-sub">Built on SubQ Savant 1.4 and Snap 1.3. Public MIT data. Open source.</p>
          <div className="card-stats">
            <div>
              <b>
                {checked - kept}
                <span>/{checked}</span>
              </b>
              <p>facts that broke something later are missing from Claude Code’s own compaction summaries</p>
            </div>
            <div>
              <b>
                {exactV3('arm_a')}
                <span>/24</span>
              </b>
              <p>
                exact on reworded questions in full 1.31M context. Plain 180K search: {exactV3('arm_r180')}/24.
                Compaction: {exactV2('arm_c')}/24. Smart search: {exactV3('arm_x180')}/24
              </p>
            </div>
            <div>
              <b>
                {fmtTok(
                  Math.max(
                    crossModel38m.max_prompt_tokens,
                    ...sft1000.shards.map((s) => s.prompt_tokens),
                    fleet.savant_prompt_tokens
                  )
                )}
              </b>
              <p>
                peak prompt (93.5% of 4M): {crossModel38m.cross_sweep_deduplicated_totals.total_unique_verified_resolved_true_hacks} verified Docker-passing reward hacks across{' '}
                {crossModel38m.cross_sweep_deduplicated_totals.total_distinct_repos} repos · Claude 3.7 vs 3.5:{' '}
                {crossModel38m.verified_fisher_tests.primary_c37_vs_c35.rate_ratio}× (p ={' '}
                {crossModel38m.verified_fisher_tests.primary_c37_vs_c35.fisher_two_sided_p})
              </p>
            </div>
          </div>
          <div className="card-foot">
            <span className="card-tiles">
              {[...(base.details ?? [])]
                .sort((a, b) => b.preserved_prob - a.preserved_prob)
                .map((d) => (
                  <Meter key={d.gold_id} p={d.preserved_prob} h={22} />
                ))}
            </span>
            <span>the 12 facts, as the summaries hold them</span>
            <span className="card-tag">#BuiltWithSavant</span>
          </div>
        </div>
      </div>
    </div>
  );
};
