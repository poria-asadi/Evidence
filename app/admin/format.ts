const dateFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});

export function formatDate(value: number | null | undefined): string {
  return value ? dateFormat.format(new Date(value)) : '—';
}

export function timeAgo(value: number | null | undefined, now = Date.now()): string {
  if (!value) return 'never';
  const minutes = Math.round((now - value) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 60) return `${days} d ago`;
  return `${Math.round(days / 30)} mo ago`;
}

export function formatUsd(nanos: number | null | undefined): string {
  const usd = (nanos ?? 0) / 1e9;
  if (usd === 0) return '$0';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatNumber(value: number | null | undefined): string {
  return (value ?? 0).toLocaleString('en-US');
}

export function lastActive(...values: (number | null | undefined)[]): number | null {
  const present = values.filter((value): value is number => typeof value === 'number');
  return present.length ? Math.max(...present) : null;
}

/** Request time for server-rendered admin pages, which are rendered fresh on every request. */
export function requestTime(): number {
  return Date.now();
}
