'use client';

import { useMemo, useState, type ReactNode } from 'react';

export type SearchableRow = { key: string; search: string; cells: ReactNode[] };

/** A table with a client-side text filter. Rows are rendered on the server and passed in. */
export default function SearchableTable({ head, rows, placeholder }: {
  head: string[]; rows: SearchableRow[]; placeholder: string;
}) {
  const [query, setQuery] = useState('');
  const visible = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return terms.length ? rows.filter((row) => terms.every((term) => row.search.includes(term))) : rows;
  }, [query, rows]);
  return (
    <div>
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
        <input
          type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={placeholder}
          aria-label={placeholder}
          className="h-9 w-full max-w-sm rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
        <span className="text-xs text-muted-foreground">{visible.length} of {rows.length}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              {head.map((cell) => <th key={cell} className="whitespace-nowrap px-4 py-2 font-medium">{cell}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y">
            {visible.map((row) => (
              <tr key={row.key} className="hover:bg-muted/40">
                {row.cells.map((cell, index) => <td key={index} className="whitespace-nowrap px-4 py-2.5 align-top">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && <p className="px-4 py-8 text-center text-sm text-muted-foreground">No matches.</p>}
      </div>
    </div>
  );
}
