import { useSyncExternalStore } from 'react';

/* Hash routes, so the built report works from any static host or straight off disk with no rewrite rules. */

export const PAGES = [
  { id: 'erasure', label: 'Erasure', title: 'What the summaries dropped' },
  { id: 'benchmark', label: 'Benchmark', title: 'Same 32 questions, three ways to remember' },
  { id: 'fleet', label: 'Fleet', title: 'One hundred agent runs in a single prompt' },
  { id: 'findings', label: 'Findings', title: 'What it found without being asked' },
  { id: 'run', label: 'Run it', title: 'Point it at your own sessions' },
] as const;

export type PageId = 'overview' | (typeof PAGES)[number]['id'];

export const pageHref = (id: PageId) => (id === 'overview' ? '#/' : `#/${id}`);

export const pageTitle = (id: Exclude<PageId, 'overview'>) => PAGES.find((p) => p.id === id)!.title;

function current(): PageId {
  const slug = window.location.hash.replace(/^#\/?/, '');
  return PAGES.find((p) => p.id === slug)?.id ?? 'overview';
}

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function useRoute(): PageId {
  return useSyncExternalStore(subscribe, current);
}
