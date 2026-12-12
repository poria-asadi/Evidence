'use client';

import { useEffect, useState } from 'react';
import { GitMerge, RotateCcw, Search, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

type RecordStatus = 'unique' | 'kept' | 'review' | 'removed';
type LibraryRecord = {
  id: string;
  title: string | null;
  authors: string | null;
  year: string | null;
  journal: string | null;
  doi: string | null;
  pmid: string | null;
  source: string;
  fileName: string;
  status: RecordStatus;
  pairId: string | null;
  keptTitle: string | null;
  keptSource: string | null;
  copySources: string[];
};
type Library = {
  records: LibraryRecord[];
  statusCounts: Partial<Record<RecordStatus, number>>;
  sources: { source: string; count: number }[];
  pagination: { page: number; count: number; totalPages: number };
};

const STATUS: Record<RecordStatus, { label: string; filter: string; style: string }> = {
  unique: {
    label: 'Unique · no duplicate found',
    filter: 'Unique',
    style: 'bg-slate-100 text-slate-700 hover:bg-slate-100 dark:bg-slate-800 dark:text-slate-200',
  },
  kept: {
    label: 'Kept',
    filter: 'Kept, has duplicates',
    style: 'bg-emerald-100 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300',
  },
  review: {
    label: 'Possible duplicate · needs your review',
    filter: 'Needs review',
    style: 'bg-amber-100 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/40 dark:text-amber-300',
  },
  removed: {
    label: 'Removed as duplicate',
    filter: 'Removed',
    style: 'bg-rose-100 text-rose-800 hover:bg-rose-100 dark:bg-rose-950/40 dark:text-rose-300',
  },
};

export const sourceLabel = (source: string | null | undefined) =>
  !source || source === 'Unknown' ? 'Source not identified' : source;

export default function RecordLibrary({
  reviewId,
  refreshKey,
  restore,
  showReview,
  onChanged,
}: {
  reviewId: string;
  /** Changes whenever duplicates were recalculated or decided elsewhere. */
  refreshKey: string;
  restore: (pairId: string) => void;
  showReview: () => void;
  onChanged: () => Promise<void>;
}) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [status, setStatus] = useState<RecordStatus | ''>('');
  const [source, setSource] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<LibraryRecord[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const timer = setTimeout(() => {
      setQuery(search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), status, source, q: query });
    fetch(`/api/reviews/${reviewId}/records?${params}`, { signal: controller.signal })
      .then(async (response) => {
        const data = (await response.json()) as Library & { error?: string };
        if (!response.ok) throw new Error(data.error || 'Records could not be loaded.');
        setLibrary(data);
        setError('');
      })
      .catch((cause) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : 'Records could not be loaded.');
      });
    return () => controller.abort();
  }, [reviewId, refreshKey, page, status, source, query]);

  function toggle(record: LibraryRecord) {
    setSelected((current) =>
      current.some((item) => item.id === record.id)
        ? current.filter((item) => item.id !== record.id)
        : [...current, record].slice(-2),
    );
  }

  async function markDuplicate(keep: LibraryRecord, remove: LibraryRecord) {
    setSaving(true);
    setError('');
    try {
      const response = await fetch(`/api/reviews/${reviewId}/duplicates`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'mark', keepId: keep.id, removeId: remove.id }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(data.error || 'The records could not be marked as duplicates.');
      setSelected([]);
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The records could not be marked as duplicates.');
    } finally {
      setSaving(false);
    }
  }

  const total = Object.values(library?.statusCounts ?? {}).reduce((sum, count) => sum + count, 0);
  const pagination = library?.pagination;

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4 shadow-sm sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search records"
            className="h-10 pl-9"
            placeholder="Search title, author, DOI or PMID"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <select
          aria-label="Filter by status"
          className="h-10 rounded-xl border bg-card px-3 text-sm"
          value={status}
          onChange={(event) => {
            setStatus(event.target.value as RecordStatus | '');
            setPage(1);
          }}
        >
          <option value="">All statuses · {total}</option>
          {(Object.keys(STATUS) as RecordStatus[]).map((key) => (
            <option key={key} value={key}>
              {STATUS[key].filter} · {library?.statusCounts[key] ?? 0}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by source"
          className="h-10 rounded-xl border bg-card px-3 text-sm"
          value={source}
          onChange={(event) => {
            setSource(event.target.value);
            setPage(1);
          }}
        >
          <option value="">All sources</option>
          {library?.sources.map((item) => (
            <option key={item.source} value={item.source}>
              {sourceLabel(item.source)} · {item.count}
            </option>
          ))}
        </select>
      </div>

      <p className="px-1 text-sm text-muted-foreground">
        Know two records are the same article? Tick both to mark them as duplicates yourself.
      </p>
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}</p>
      )}

      {selected.length > 0 && (
        <div className="sticky top-16 z-10 rounded-2xl border border-primary/30 bg-card p-4 shadow-lg">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold">
              {selected.length === 1 ? 'Tick the other copy of this article' : 'Which record do you want to keep?'}
            </p>
            <Button variant="ghost" size="sm" onClick={() => setSelected([])}>
              <X /> Clear
            </Button>
          </div>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {selected.map((record, index) => (
              <div key={record.id} className="flex min-w-0 items-center justify-between gap-3 rounded-xl border bg-muted/30 p-3">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{record.title || 'Untitled reference'}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{sourceLabel(record.source)} · {record.year ?? 'No year'}</p>
                </div>
                {selected.length === 2 && (
                  <Button size="sm" disabled={saving} onClick={() => void markDuplicate(record, selected[1 - index])}>
                    <GitMerge /> Keep this
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <ul className="surface-card divide-y overflow-hidden">
        {library?.records.map((record) => {
          const removed = record.status === 'removed';
          return (
            <li key={record.id} className="flex gap-3 px-4 py-4 sm:px-5">
              <Checkbox
                className="mt-1"
                aria-label={`Select ${record.title || 'untitled reference'}`}
                disabled={removed}
                checked={selected.some((item) => item.id === record.id)}
                onCheckedChange={() => toggle(record)}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge className="bg-primary text-primary-foreground">{sourceLabel(record.source)}</Badge>
                  <Badge className={STATUS[record.status].style}>
                    {STATUS[record.status].label}
                    {record.status === 'kept' &&
                      ` · ${record.copySources.length} duplicate${record.copySources.length === 1 ? '' : 's'} removed`}
                  </Badge>
                </div>
                <p className={`mt-2 text-sm font-semibold leading-6 ${removed ? 'text-muted-foreground' : ''}`}>
                  {record.title || 'Untitled reference'}
                </p>
                <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                  {[record.authors || 'Authors not supplied', record.year, record.journal].filter(Boolean).join(' · ')}
                </p>
                <p className="mt-1 break-words text-xs text-muted-foreground">
                  {[record.doi && `DOI ${record.doi}`, record.pmid && `PMID ${record.pmid}`, record.fileName].filter(Boolean).join(' · ')}
                </p>
                {record.copySources.length > 0 && (
                  <p className="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    Also found in: {[...new Set(record.copySources.map(sourceLabel))].join(', ')}
                  </p>
                )}
                {removed && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Kept instead: {record.keptTitle || 'Untitled reference'} ({sourceLabel(record.keptSource)})
                  </p>
                )}
              </div>
              {removed && record.pairId && (
                <Button variant="outline" size="sm" className="shrink-0 self-center" onClick={() => restore(record.pairId!)}>
                  <RotateCcw /> Restore
                </Button>
              )}
              {record.status === 'review' && (
                <Button variant="outline" size="sm" className="shrink-0 self-center" onClick={showReview}>
                  Review
                </Button>
              )}
            </li>
          );
        })}
        {library && !library.records.length && (
          <li className="p-8 text-center text-sm text-muted-foreground">No records match these filters.</li>
        )}
        {!library && !error && (
          <li className="p-8 text-center text-sm text-muted-foreground">Loading records…</li>
        )}
      </ul>

      {pagination && (
        <div className="flex items-center justify-between rounded-2xl border bg-card px-4 py-3 text-sm">
          <span className="text-muted-foreground">
            {pagination.count} record{pagination.count === 1 ? '' : 's'} · page {pagination.page} of {pagination.totalPages}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button variant="outline" disabled={page >= pagination.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        </div>
      )}
    </div>
  );
}
