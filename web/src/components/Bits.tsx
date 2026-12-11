import React, { useEffect, useRef, useState } from 'react';
import { useCopy } from '../lib/ui';

export const Kbd: React.FC<{ children: React.ReactNode }> = ({ children }) => <kbd className="kbd">{children}</kbd>;

export const CopyButton: React.FC<{ text: string; label?: string; className?: string }> = ({
  text,
  label = 'Copy',
  className,
}) => {
  const [state, copy] = useCopy();
  return (
    <button type="button" className={`copy ${state !== 'idle' ? `is-${state}` : ''} ${className ?? ''}`} onClick={() => copy(text)}>
      <span aria-live="polite">{state === 'done' ? 'Copied' : state === 'failed' ? 'Select and copy by hand' : label}</span>
    </button>
  );
};

/** A sideways-scrolling region that shows a fade on whichever edge still has content behind it. */
export const ScrollX: React.FC<{ className?: string; label: string; children: React.ReactNode }> = ({
  className,
  label,
  children,
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 2;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
      setEdge((e) => (e.left === left && e.right === right ? e : { left, right }));
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', measure);
      ro.disconnect();
    };
  }, []);

  const scrolls = edge.left || edge.right;
  return (
    <div className={`scroll-wrap ${edge.left ? 'has-left' : ''} ${edge.right ? 'has-right' : ''} ${className ?? ''}`}>
      <div
        className="scroll-x"
        ref={ref}
        /* Only a region that actually scrolls needs to be a keyboard stop. */
        tabIndex={scrolls ? 0 : undefined}
        role={scrolls ? 'region' : undefined}
        aria-label={scrolls ? `${label}, scrolls sideways` : undefined}
      >
        {children}
      </div>
      {edge.right && !edge.left && (
        <span className="scroll-hint" aria-hidden="true">
          scroll →
        </span>
      )}
    </div>
  );
};
