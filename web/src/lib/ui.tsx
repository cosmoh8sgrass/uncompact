import React, { useCallback, useEffect, useRef, useState } from 'react';

/** Transcript text keeps its backticks; show what is between them as code instead of printing the marks. */
export function withCode(text: string): React.ReactNode {
  const parts = text.split('`');
  if (parts.length < 3) return text;
  return parts.map((p, i) => (i % 2 ? <code key={i}>{p}</code> : p));
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* No clipboard permission, or the page was opened from disk in a browser that blocks it there. */
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** Reports what really happened: "Copied" only after the clipboard took it. */
export function useCopy(): [state: 'idle' | 'done' | 'failed', copy: (text: string) => void] {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback((text: string) => {
    void writeClipboard(text).then((ok) => {
      setState(ok ? 'done' : 'failed');
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState('idle'), 1800);
    });
  }, []);
  return [state, copy];
}

/** Left and right arrow keys walk a row of sibling buttons, so a long row is one Tab stop away from the rest. */
export function arrowNav(e: React.KeyboardEvent<HTMLElement>) {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
  const group = e.currentTarget;
  const items = [...group.querySelectorAll<HTMLElement>('button:not([disabled])')];
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  const next =
    e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + items.length) % items.length;
  e.preventDefault();
  e.stopPropagation();
  items[next].focus();
  items[next].click();
}
