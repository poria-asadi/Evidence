'use client';

import { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';

const FILTERS = [
  ['all', 'All articles'],
  ['include', 'Included'],
  ['exclude', 'Excluded'],
  ['conflict', 'Needs decision'],
  ['pending', 'Not yet screened'],
] as const;

type Filter = (typeof FILTERS)[number][0];

export default function ScreeningRisExport({
  reviewId,
  stage,
}: {
  reviewId: string | null;
  stage: 'title_abstract' | 'full_text';
}) {
  const [filter, setFilter] = useState<Filter>('include');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selectId = `ris-export-filter-${stage}`;

  async function download() {
    if (!reviewId) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(
        `/api/reviews/${reviewId}/screening/export-ris?stage=${stage}&filter=${filter}`,
      );
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(data?.error || 'The RIS export could not be created.');
      }
      const disposition = response.headers.get('content-disposition') || '';
      const name =
        disposition.match(/filename="([^"]+)"/)?.[1] || 'screening.ris';
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'The RIS export could not be created.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={selectId} className="sr-only">
          Articles to export
        </label>
        <NativeSelect
          id={selectId}
          value={filter}
          onChange={(event) => setFilter(event.target.value as Filter)}
          disabled={!reviewId || busy}
          className="[&_select]:h-11 [&_select]:rounded-xl [&_select]:bg-card [&_select]:pl-3"
        >
          {FILTERS.map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button
          variant="outline"
          className="h-11 rounded-xl px-4"
          onClick={download}
          disabled={!reviewId || busy}
        >
          {busy ? <Loader2 className="animate-spin" /> : <Download />}
          Export RIS
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}
