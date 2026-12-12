import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { adminRecentEvents, adminReviews, adminUsage, adminUser, requireAdmin } from '@/lib/admin';
import { demoUsage } from '@/lib/demo-access';
import { formatDate, formatNumber, formatUsd, lastActive, requestTime, timeAgo } from '../../format';
import { AdminShell, Cell, Pill, Section, Stat, StatGrid, Table } from '../../ui';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'User — EvidenceFlow admin', robots: { index: false, follow: false } };

export default async function AdminUserPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await requireAdmin(`/admin/users/${encodeURIComponent(id)}`);
  const user = await adminUser(id);
  if (!user) notFound();
  const [reviews, usage, events, demo] = await Promise.all([
    adminReviews(id), adminUsage(id), adminRecentEvents(id), demoUsage(id),
  ]);
  const now = requestTime();
  const quotas = [
    { label: 'Title/abstract screening', ...demo.titleAbstract },
    { label: 'Full-text screening', ...demo.fullText },
    { label: 'Extraction', ...demo.extraction },
  ];

  return (
    <AdminShell
      title={user.displayName}
      subtitle={<>{user.username ? `@${user.username} · ` : ''}{user.email} {user.emailVerifiedAt ? <Pill tone="good">verified</Pill> : <Pill>unverified</Pill>}</>}
      back={{ href: '/admin', label: 'All users' }}
    >
      <StatGrid>
        <Stat label="Plan" value={user.plan ?? 'none'} hint={`Status: ${user.status ?? '—'}`} />
        <Stat label="Wallet" value={`${formatNumber(user.balanceIrt)} IRT`} />
        <Stat label="Reviews" value={formatNumber(user.reviews)} hint={`${formatNumber(user.references)} references`} />
        <Stat label="AI requests" value={formatNumber(user.aiRequests)} hint={`Last: ${timeAgo(user.lastAi, now)}`} />
        <Stat label="AI cost" value={formatUsd(user.aiCostUsdNanos)} />
      </StatGrid>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Profile">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 p-4 text-sm">
            <dt className="text-muted-foreground">Field of study</dt><dd>{user.fieldOfStudy ?? '—'}</dd>
            <dt className="text-muted-foreground">Education level</dt><dd>{user.educationLevel ?? '—'}</dd>
            <dt className="text-muted-foreground">Joined</dt><dd>{formatDate(user.createdAt)}</dd>
            <dt className="text-muted-foreground">Last sign-in</dt><dd>{formatDate(user.lastSignIn)}</dd>
            <dt className="text-muted-foreground">Last active</dt><dd>{timeAgo(lastActive(user.lastSignIn, user.lastAi, user.lastReviewUpdate), now)}</dd>
            <dt className="text-muted-foreground">User ID</dt><dd className="font-mono text-xs">{user.id}</dd>
          </dl>
        </Section>
        <Section title="Demo quota" description={user.status === 'active' ? 'Paid plan — demo limits do not apply.' : 'Free AI runs used so far.'}>
          <div className="space-y-3 p-4">
            {quotas.map((quota) => (
              <div key={quota.label}>
                <div className="flex justify-between text-sm"><span>{quota.label}</span><span className="tabular-nums">{quota.used} / {quota.limit}</span></div>
                <div className="mt-1 h-2 rounded-full bg-muted">
                  <div className="h-2 rounded-full bg-primary" style={{ width: `${Math.min(100, (quota.used / quota.limit) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Section>
      </div>

      <Section title="Reviews">
        <Table head={['Review', 'Stage', 'References', 'Title/abstract decisions', 'Full texts', 'Full-text decisions', 'Extracted', 'Created', 'Updated']} empty={!reviews.length}>
          {reviews.map((review) => (
            <tr key={review.id}>
              <Cell><span className="block max-w-sm truncate font-medium" title={review.title || review.purpose}>{review.title || review.purpose}</span></Cell>
              <Cell><Pill>{review.stage}</Pill></Cell>
              <Cell>{formatNumber(review.references)}</Cell>
              <Cell>{formatNumber(review.screened)}</Cell>
              <Cell>{formatNumber(review.fullTexts)}</Cell>
              <Cell>{formatNumber(review.fullTextDecisions)}</Cell>
              <Cell>{formatNumber(review.extracted)}</Cell>
              <Cell>{formatDate(review.createdAt)}</Cell>
              <Cell>{timeAgo(review.updatedAt, now)}</Cell>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title="AI usage by feature and model">
        <Table head={['Feature', 'Model', 'Requests', 'Failed', 'Cost', 'Last used']} empty={!usage.length}>
          {usage.map((row) => (
            <tr key={`${row.operation}:${row.model}`}>
              <Cell>{row.operation}</Cell>
              <Cell className="text-muted-foreground">{row.model}</Cell>
              <Cell>{formatNumber(row.requests)}</Cell>
              <Cell>{row.failed ? <Pill tone="warn">{formatNumber(row.failed)}</Pill> : '0'}</Cell>
              <Cell>{formatUsd(row.costUsdNanos)}{row.unpriced ? <span className="text-xs text-muted-foreground"> (+{row.unpriced} unpriced)</span> : null}</Cell>
              <Cell>{timeAgo(row.lastAt, now)}</Cell>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title="Recent AI requests" description={`Latest ${events.length} requests.`}>
        <Table head={['Time', 'Feature', 'Model', 'Status', 'Cost']} empty={!events.length}>
          {events.map((event) => (
            <tr key={event.id}>
              <Cell>{formatDate(event.recordedAt)}</Cell>
              <Cell>{event.operation}</Cell>
              <Cell className="text-muted-foreground">{event.model}</Cell>
              <Cell>{event.httpStatus == null ? '—' : event.httpStatus >= 400 ? <Pill tone="warn">{event.httpStatus}</Pill> : event.httpStatus}</Cell>
              <Cell>{event.costUsdNanos == null ? <span className="text-muted-foreground">unpriced</span> : formatUsd(event.costUsdNanos)}</Cell>
            </tr>
          ))}
        </Table>
      </Section>
    </AdminShell>
  );
}
