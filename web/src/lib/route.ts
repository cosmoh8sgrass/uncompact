import { useMemo, useSyncExternalStore } from 'react';

/* Hash routes, so the built report works from any static host or straight off disk with no rewrite rules.
   A second segment names a figure on the page: #/erasure/fig-3. */

export const PAGES = [
  { id: 'erasure', label: 'Erasure', title: 'What the summaries dropped' },
  { id: 'benchmark', label: 'Benchmark', title: 'Same 32 questions, three ways to remember' },
  { id: 'fleet', label: 'Fleet', title: 'One hundred agent runs in a single prompt' },
  { id: 'findings', label: 'Findings', title: 'What it found without being asked' },
  { id: 'run', label: 'Run it', title: 'Point it at your own sessions' },
] as const;

export type PageId = 'overview' | (typeof PAGES)[number]['id'];

export const ORDER: PageId[] = ['overview', ...PAGES.map((p) => p.id)];

export const pageHref = (id: PageId, anchor?: string) =>
  id === 'overview' ? (anchor ? `#/overview/${anchor}` : '#/') : `#/${id}${anchor ? `/${anchor}` : ''}`;

export const pageTitle = (id: Exclude<PageId, 'overview'>) => PAGES.find((p) => p.id === id)!.title;

export const figHref = (page: PageId, num: number) => pageHref(page, `fig-${num}`);

function parse(hash: string): { page: PageId; anchor: string | null } {
  const [slug, anchor] = hash.replace(/^#\/?/, '').split('/');
  return { page: PAGES.find((p) => p.id === slug)?.id ?? 'overview', anchor: anchor || null };
}

const snapshot = () => window.location.hash;

function subscribe(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function useRoute(): { page: PageId; anchor: string | null } {
  const hash = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => parse(hash), [hash]);
}
