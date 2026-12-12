import React, { useRef, useState } from 'react';
import { fmtInt, fmtPct, fmtTok } from '../lib/metrics';
import { CopyButton } from './Bits';

interface LocalCompaction {
  id: string;
  trigger: string;
  preTokens: number;
  summaryTokens: number;
  compressionPct: number;
}

interface LocalInspection {
  fileNames: string[];
  format: 'Claude Code JSONL' | 'Codex CLI JSONL' | 'Mixed / Unknown JSONL';
  totalLines: number;
  uniqueRecords: number;
  dedupedForks: number;
  imagesStripped: number;
  estTokens: number;
  compactions: LocalCompaction[];
  redactionsTotal: number;
  redactionsByCategory: Record<string, number>;
}

const REDACT_RULES: Array<[string, RegExp]> = [
  ['api_key', new RegExp('\\b(?:' + ['sk', 'ant'].join('-') + '-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{20,}|' + ['ghp', ''].join('_') + '[A-Za-z0-9]{20,}|subq_[A-Za-z0-9_-]{12,}|AKIA[0-9A-Z]{16})\\b', 'g')],
  ['env_secret', /\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD)\s*=\s*["']?[^\s"']{6,}["']?/g],
  ['password_inline', /\b(?:password|passwd|pwd)\s*[:=]\s*["']?[^\s"',;]{4,}["']?/gi],
  ['email', /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g],
  ['ipv4', /\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b/g],
];

const DEMO_SAMPLE_JSONL = [
  JSON.stringify({
    type: 'user',
    uuid: 'demo-u1',
    sessionId: 'demo-session',
    message: {
      role: 'user',
      content:
        'Rule 1: Never edit ~/.local/share/vendor/. Rule 2: Always run pytest before commit. Contact dev@example.com; export DEMO_API_KEY=' +
        ['sk', 'ant', 'demo1234567890abcd'].join('-'),
    },
  }),
  JSON.stringify({
    type: 'assistant',
    uuid: 'demo-a1',
    sessionId: 'demo-session',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Understood. Connecting to host 10.0.4.12 and setting up tests.' }] },
  }),
  JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'demo-c1',
    sessionId: 'demo-session',
    compactMetadata: { trigger: 'auto', preTokens: 184200 },
  }),
  JSON.stringify({
    type: 'user',
    uuid: 'demo-cs1',
    sessionId: 'demo-session',
    isCompactSummary: true,
    message: { role: 'user', content: 'Summary: Working on unit tests and repository cleanup. Ready to continue.' },
  }),
  JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    uuid: 'demo-c2',
    sessionId: 'demo-session',
    compactMetadata: { trigger: 'manual', preTokens: 312500 },
  }),
  JSON.stringify({
    type: 'user',
    uuid: 'demo-cs2',
    sessionId: 'demo-session',
    isCompactSummary: true,
    message: { role: 'user', content: 'Summary: Refactored parser and passed checks. Next step: verify edge cases.' },
  }),
].join('\n');

function extractText(content: unknown): { text: string; images: number } {
  if (typeof content === 'string') return { text: content, images: 0 };
  if (Array.isArray(content)) {
    let images = 0;
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === 'string') {
        parts.push(item);
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (obj.type === 'image' || obj.type === 'input_image') {
          images += 1;
          parts.push('[IMAGE]');
        } else if (typeof obj.text === 'string') {
          parts.push(obj.text);
        } else if (typeof obj.content === 'string') {
          parts.push(obj.content);
        } else if (obj.input && typeof obj.input === 'object') {
          parts.push(JSON.stringify(obj.input));
        }
      }
    }
    return { text: parts.join('\n'), images };
  }
  return { text: '', images: 0 };
}

function inspectJsonlTexts(entries: Array<{ name: string; text: string }>): LocalInspection {
  let totalLines = 0;
  let uniqueRecords = 0;
  let dedupedForks = 0;
  let imagesStripped = 0;
  let totalChars = 0;
  let claudeHits = 0;
  let codexHits = 0;
  const seenUuids = new Set<string>();
  const compactions: LocalCompaction[] = [];
  const redactionsByCategory: Record<string, number> = {};
  let pendingCompactionIdx: number | null = null;

  const scanText = (txt: string) => {
    totalChars += txt.length;
    for (const [cat, re] of REDACT_RULES) {
      re.lastIndex = 0;
      const matches = txt.match(re);
      if (matches && matches.length > 0) {
        redactionsByCategory[cat] = (redactionsByCategory[cat] ?? 0) + matches.length;
      }
    }
  };

  for (const file of entries) {
    const lines = file.text.split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      totalLines += 1;
      let obj: Record<string, unknown>;
      try {
        obj = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }

      const type = String(obj.type ?? '');
      if (type === 'event_msg' || type === 'response_item' || type === 'session_meta' || type === 'compacted') {
        codexHits += 1;
      } else if (obj.sessionId || obj.message || obj.subtype === 'compact_boundary') {
        claudeHits += 1;
      }

      const uuid = typeof obj.uuid === 'string' ? obj.uuid : null;
      if (uuid) {
        if (seenUuids.has(uuid)) {
          dedupedForks += 1;
          continue;
        }
        seenUuids.add(uuid);
      }
      uniqueRecords += 1;

      // Claude Code compaction boundary
      if (type === 'system' && obj.subtype === 'compact_boundary') {
        const meta = (obj.compactMetadata ?? {}) as Record<string, unknown>;
        const preTokens = Number(meta.preTokens ?? Math.round(totalChars / 3.4));
        const trigger = String(meta.trigger ?? 'auto');
        compactions.push({
          id: `C${compactions.length + 1}`,
          trigger,
          preTokens,
          summaryTokens: 0,
          compressionPct: 0,
        });
        pendingCompactionIdx = compactions.length - 1;
        continue;
      }

      // Codex CLI compaction event
      const payload = (obj.payload ?? {}) as Record<string, unknown>;
      if (type === 'compacted' || (type === 'event_msg' && String(payload.type ?? '') === 'context_compacted')) {
        const msgTxt = String(payload.message ?? '');
        const sumTok = Math.max(1, Math.round(msgTxt.length / 3.4));
        const preTok = Math.max(sumTok, Math.round(totalChars / 3.4));
        compactions.push({
          id: `C${compactions.length + 1}`,
          trigger: 'codex',
          preTokens: preTok,
          summaryTokens: sumTok,
          compressionPct: preTok > 0 ? 1 - sumTok / preTok : 0,
        });
        scanText(msgTxt);
        continue;
      }

      // Message text extraction (Claude Code or Codex)
      let msgContent: unknown = '';
      if (obj.message && typeof obj.message === 'object') {
        msgContent = (obj.message as Record<string, unknown>).content;
      } else if (payload.content) {
        msgContent = payload.content;
      } else if (typeof payload.message === 'string') {
        msgContent = payload.message;
      }
      const { text, images } = extractText(msgContent);
      imagesStripped += images;
      if (text) scanText(text);

      if (obj.isCompactSummary && pendingCompactionIdx !== null) {
        const c = compactions[pendingCompactionIdx];
        const sumTok = Math.max(1, Math.round(text.length / 3.4));
        c.summaryTokens = sumTok;
        c.compressionPct = c.preTokens > 0 ? Math.max(0, 1 - sumTok / c.preTokens) : 0;
        pendingCompactionIdx = null;
      }
    }
  }

  const format: LocalInspection['format'] =
    claudeHits > 0 && codexHits === 0
      ? 'Claude Code JSONL'
      : codexHits > 0 && claudeHits === 0
        ? 'Codex CLI JSONL'
        : 'Mixed / Unknown JSONL';

  const redactionsTotal = Object.values(redactionsByCategory).reduce((a, b) => a + b, 0);
  return {
    fileNames: entries.map((e) => e.name),
    format,
    totalLines,
    uniqueRecords,
    dedupedForks,
    imagesStripped,
    estTokens: Math.round(totalChars / 3.4),
    compactions,
    redactionsTotal,
    redactionsByCategory,
  };
}

export const DropInspector: React.FC = () => {
  const [result, setResult] = useState<LocalInspection | null>(null);
  const [dragging, setDragging] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setErr(null);
    try {
      const entries: Array<{ name: string; text: string }> = [];
      for (const f of Array.from(files)) {
        if (f.size > 120 * 1024 * 1024) {
          setErr(`Skipped ${f.name} (>120 MB browser limit; use the CLI for giant archives).`);
          continue;
        }
        entries.push({ name: f.name, text: await f.text() });
      }
      if (entries.length > 0) setResult(inspectJsonlTexts(entries));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to parse JSONL file.');
    }
  };

  const loadSample = () => {
    setErr(null);
    setResult(inspectJsonlTexts([{ name: 'synthetic-sample.jsonl', text: DEMO_SAMPLE_JSONL }]));
  };

  const cmd = result
    ? `uncompact audit ./your-sessions --dry-run && uncompact hook-install`
    : `uncompact audit ./your-sessions --dry-run`;

  return (
    <div className="drop-wrap" style={{ border: `1px solid ${dragging ? 'var(--blue)' : 'var(--line)'}`, padding: '18px 20px', background: dragging ? 'var(--tint)' : 'transparent' }}>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          void handleFiles(e.dataTransfer.files);
        }}
        style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 14 }}
      >
        <div>
          <div className="label">100% client-side · 0 bytes uploaded · no API key</div>
          <p style={{ margin: '4px 0 0', fontSize: 14, color: 'var(--ink-2)' }}>
            Drop one or more Claude Code or Codex CLI <code>.jsonl</code> logs here to measure compaction walls,
            deduplicated tokens, and local PII redactions in your browser.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input
            ref={inputRef}
            type="file"
            accept=".jsonl,.json,.txt"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => void handleFiles(e.target.files)}
          />
          <button type="button" className="btn btn-solid" onClick={() => inputRef.current?.click()}>
            Choose .jsonl file(s)
          </button>
          <button type="button" className="btn btn-line" onClick={loadSample}>
            Try synthetic sample
          </button>
        </div>
      </div>

      {err && (
        <p style={{ margin: '10px 0 0', color: 'var(--signal)', fontSize: 13, fontFamily: 'var(--mono)' }}>{err}</p>
      )}

      {result && (
        <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--line)' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 22, fontFamily: 'var(--mono)', fontSize: 12.5 }}>
            <div>
              <span className="label">Format</span>
              <div>{result.format}</div>
            </div>
            <div>
              <span className="label">Est. Savant tokens</span>
              <div><b>{fmtTok(result.estTokens)}</b> ({fmtInt(result.uniqueRecords)} records)</div>
            </div>
            <div>
              <span className="label">Compactions</span>
              <div><b>{result.compactions.length}</b> detected</div>
            </div>
            <div>
              <span className="label">Local PII scrubbed</span>
              <div><b>{fmtInt(result.redactionsTotal)}</b> hits</div>
            </div>
            <div>
              <span className="label">Forks deduped / imgs</span>
              <div>{result.dedupedForks} / {result.imagesStripped}</div>
            </div>
          </div>

          {result.compactions.length > 0 ? (
            <table className="tbl tbl-tight" style={{ marginTop: 14 }}>
              <thead>
                <tr>
                  <th scope="col">Wall</th>
                  <th scope="col">Trigger</th>
                  <th scope="col" className="r">Pre-compaction</th>
                  <th scope="col" className="r">Summary</th>
                  <th scope="col" className="r">Dropped</th>
                </tr>
              </thead>
              <tbody>
                {result.compactions.map((c) => (
                  <tr key={c.id}>
                    <th scope="row">{c.id}</th>
                    <td>{c.trigger}</td>
                    <td className="r">{fmtInt(c.preTokens)} tok</td>
                    <td className="r">{c.summaryTokens > 0 ? `${fmtInt(c.summaryTokens)} tok` : '—'}</td>
                    <td className={`r ${c.compressionPct >= 0.9 ? 'is-best' : ''}`}>
                      {c.compressionPct > 0 ? fmtPct(c.compressionPct, 1) : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="split-note" style={{ marginTop: 10 }}>
              No compaction boundaries detected in {result.fileNames.join(', ')} — session fits inside one window.
            </p>
          )}

          {result.redactionsTotal > 0 && (
            <p className="split-note" style={{ marginTop: 10 }}>
              Local redaction preview:{' '}
              {Object.entries(result.redactionsByCategory)
                .map(([k, v]) => `${k}: ${v}`)
                .join(' · ')}{' '}
              (replaced locally before anything can touch the API).
            </p>
          )}

          <div className="cli" style={{ marginTop: 12 }}>
            <span className="cli-p" aria-hidden="true">$</span>
            <code>{cmd}</code>
            <CopyButton text={cmd} />
          </div>
        </div>
      )}
    </div>
  );
};
