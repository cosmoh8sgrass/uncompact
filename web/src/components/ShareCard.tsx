import React, { useEffect, useState } from 'react';
import type { BenchmarkReport, FleetReport } from '../types';
import { fmtTok } from '../lib/metrics';
import { Dither, Mark, PixelWord } from './Pixel';

const CARD_W = 1200;
const CARD_H = 630;

export const ShareCard: React.FC<{
  open: boolean;
  onClose: () => void;
  benchmark: BenchmarkReport;
  fleet: FleetReport;
}> = ({ open, onClose, benchmark, fleet }) => {
  const [scale, setScale] = useState(1);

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
  const arm = (id: string) => benchmark.arms.find((a) => a.arm_id === id);
  const full = arm('arm_a_full');
  const chunk = arm('arm_b_chunked');
  const rolling = arm('arm_c_rolling');

  return (
    <div className="card-scrim" role="dialog" aria-modal="true" aria-label="Share card" onClick={onClose}>
      <div className="card-bar" onClick={(e) => e.stopPropagation()}>
        <span className="label">1200 × 630 · screenshot this for the post</span>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          CLOSE <kbd className="kbd">ESC</kbd>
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
            <span className="label">Savant 1.4 + Snap 1.3 · public MIT data · open source</span>
          </div>
          <h2 className="card-h">
            Read the <em>whole tape</em>,
            <br />
            not the <PixelWord text="summary" cell={7} fadeTo={0.22} />
          </h2>
          <div className="card-stats">
            <div>
              <b>
                {checked - kept}
                <span>/{checked}</span>
              </b>
              <p>facts that broke something later are missing from Claude Code's own compaction summaries</p>
            </div>
            <div>
              <b>
                {rolling?.gold_matched_total}
                <span>/{rolling?.gold_total}</span>
              </b>
              <p>
                exact answers from rolling compaction. Full 1.31M context: {full?.gold_matched_total}/24. 180K chunks:{' '}
                {chunk?.gold_matched_total}/24
              </p>
            </div>
            <div>
              <b>{fmtTok(fleet.savant_prompt_tokens)}</b>
              <p>tokens in one prompt: 100 agent runs, and one hardcoded “pass” the benchmark scored as solved</p>
            </div>
          </div>
          <div className="card-foot">
            <span className="card-tiles">
              {(base.details ?? []).map((d) => (
                <Dither key={d.gold_id} p={d.preserved_prob} cols={4} rows={4} cell={5} />
              ))}
            </span>
            <span className="label">the 12 facts, as the summaries hold them</span>
            <span className="label card-url">github.com/cosmoh8sgrass/uncompact · #BuiltWithSavant</span>
          </div>
        </div>
      </div>
    </div>
  );
};
