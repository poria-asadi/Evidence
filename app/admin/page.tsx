import type { Metadata } from 'next';
import Link from 'next/link';
import { adminOverview, adminReviews, adminUsage, adminUsers, requireAdmin } from '@/lib/admin';
import { formatDate, formatNumber, formatUsd, lastActive, requestTime, timeAgo } from './format';
import SearchableTable from './searchable-table';
import { AdminShell, Cell, Pill, Section, Stat, StatGrid, Table } from './ui';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Admin — EvidenceFlow', robots: { index: false, follow: false } };

export default async function AdminPage() {
  await requireAdmin('/admin');
  const [overview, users, reviews, usage] = await Promise.all([
    adminOverview(), adminUsers(), adminReviews(), adminUsage(),
  ]);
  const now = requestTime();

  return (
    <AdminShell title="Admin panel" subtitle={`All times are Tehran time. Updated ${formatDate(now)}.`}>
      <StatGrid>
        <Stat label="Users" value={formatNumber(overview.users)}
          hint={`+${overview.newUsers7d} this week · +${overview.newUsers30d} in 30 days`} />
        <Stat label="Active users (7 days)" value={formatNumber(overview.activeUsers7d)}
          hint="Signed in, ran AI, or edited a review" />
        <Stat label="Reviews" value={formatNumber(overview.reviews)}
          hint={`${formatNumber(overview.references)} references imported`} />
        <Stat label="AI requests" value={formatNumber(overview.aiRequests)}
          hint={overview.unpricedRequests ? `${formatNumber(overview.unpricedRequests)} without a recorded cost` : 'All priced'} />
        <Stat label="AI cost" value={formatUsd(overview.aiCostUsdNanos)}
          hint={`${formatUsd(overview.aiCost30dUsdNanos)} in the last 30 days`} />
      </StatGrid>

      <Section title="Users" description="Click a name to see that user's reviews and AI usage.">
        <SearchableTable
          placeholder="Search name, username, email, field…"
          head={['Name', 'Username', 'Email', 'Field / level', 'Plan', 'Joined', 'Last active', 'Reviews', 'References', 'AI requests', 'AI cost']}
          rows={users.map((user) => ({
            key: user.id,
            search: [user.displayName, user.username, user.email, user.fieldOfStudy, user.educationLevel, user.plan]
              .filter(Boolean).join(' ').toLowerCase(),
            cells: [
              <Link key="name" href={`/admin/users/${user.id}`} className="font-medium text-primary hover:underline">{user.displayName}</Link>,
              user.username ?? '—',
              <span key="email">{user.email} {user.emailVerifiedAt ? <Pill tone="good">verified</Pill> : <Pill>unverified</Pill>}</span>,
              <span key="field" className="text-muted-foreground">{[user.fieldOfStudy, user.educationLevel].filter(Boolean).join(' · ') || '—'}</span>,
              <Pill key="plan" tone={user.status === 'active' ? 'good' : 'neutral'}>{user.plan ?? 'none'}</Pill>,
              <span key="joined" title={formatDate(user.createdAt)}>{timeAgo(user.createdAt, now)}</span>,
              timeAgo(lastActive(user.lastSignIn, user.lastAi, user.lastReviewUpdate), now),
              formatNumber(user.reviews),
              formatNumber(user.references),
              formatNumber(user.aiRequests),
              formatUsd(user.aiCostUsdNanos),
            ],
          }))}
        />
      </Section>

      <Section title="Reviews" description="Every review, most recently updated first.">
        <SearchableTable
          placeholder="Search title, owner, stage…"
          head={['Review', 'Owner', 'Stage', 'References', 'Title/abstract decisions', 'Full texts', 'Full-text decisions', 'Extracted', 'Created', 'Updated']}
          rows={reviews.map((review) => ({
            key: review.id,
            search: [review.title, review.purpose, review.ownerName, review.ownerUsername, review.stage]
              .filter(Boolean).join(' ').toLowerCase(),
            cells: [
              <span key="title" className="block max-w-xs truncate font-medium" title={review.title || review.purpose}>{review.title || review.purpose}</span>,
              <Link key="owner" href={`/admin/users/${review.ownerId}`} className="text-primary hover:underline">{review.ownerUsername ?? review.ownerName}</Link>,
              <Pill key="stage">{review.stage}</Pill>,
              formatNumber(review.references),
              formatNumber(review.screened),
              formatNumber(review.fullTexts),
              formatNumber(review.fullTextDecisions),
              formatNumber(review.extracted),
              formatDate(review.createdAt),
              timeAgo(review.updatedAt, now),
            ],
          }))}
        />
      </Section>

      <Section title="AI usage by feature and model" description="Across all users.">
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
    </AdminShell>
  );
}
