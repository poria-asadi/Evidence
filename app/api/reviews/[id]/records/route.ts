import { env } from 'cloudflare:workers';
import { requireApiUser } from '@/lib/current-user';
import { ensureRecordSources } from '@/lib/duplicate-store';

const PAGE_SIZE = 50;
const STATUSES = ['unique', 'kept', 'review', 'removed'];

// ?1 is the review id in every query that uses this.
const RECORDS = `WITH records AS (
  SELECT r.id, r.title, r.authors, r.year, r.journal, r.doi, r.pmid,
    COALESCE(r.source_database, 'Unknown') AS source, u.file_name AS fileName,
    CASE
      WHEN EXISTS (SELECT 1 FROM duplicate_pairs d WHERE d.right_reference_id = r.id AND d.status = 'confirmed_duplicate') THEN 'removed'
      WHEN EXISTS (SELECT 1 FROM duplicate_pairs d WHERE d.right_reference_id = r.id AND d.status = 'suggested')
        OR EXISTS (SELECT 1 FROM duplicate_pairs d WHERE d.left_reference_id = r.id AND d.status = 'suggested') THEN 'review'
      WHEN EXISTS (SELECT 1 FROM duplicate_pairs d WHERE d.left_reference_id = r.id AND d.status = 'confirmed_duplicate') THEN 'kept'
      ELSE 'unique' END AS status
  FROM "references" r JOIN uploads u ON u.id = r.upload_id
  WHERE r.review_id = ?1)`;

/** Every imported record with its source and what deduplication did with it. */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiUser();
  if (!user)
    return Response.json({ error: 'Sign in required.' }, { status: 401 });
  const { id } = await params;
  const owned = await env.DB.prepare('SELECT id FROM reviews WHERE id = ? AND owner_id = ?')
    .bind(id, user.userId)
    .first();
  if (!owned)
    return Response.json({ error: 'Review not found.' }, { status: 404 });
  await ensureRecordSources(id);

  const query = new URL(request.url).searchParams;
  const requestedPage = Number(query.get('page'));
  const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const status = STATUSES.includes(query.get('status') ?? '') ? query.get('status')! : '';
  const source = (query.get('source') ?? '').slice(0, 80);
  const search = (query.get('q') ?? '').trim().slice(0, 200);
  const like = `%${search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
  const where = `(?2 = '' OR status = ?2) AND (?3 = '' OR source = ?3)
    AND (?4 = '%%' OR title LIKE ?4 ESCAPE '\\' OR authors LIKE ?4 ESCAPE '\\' OR doi LIKE ?4 ESCAPE '\\' OR pmid LIKE ?4 ESCAPE '\\')`;

  const [rows, filtered, statuses, sources] = await Promise.all([
    env.DB.prepare(`${RECORDS}
      SELECT records.*,
        (SELECT d.id FROM duplicate_pairs d WHERE d.right_reference_id = records.id AND d.status = 'confirmed_duplicate' LIMIT 1) AS pairId,
        (SELECT k.title FROM duplicate_pairs d JOIN "references" k ON k.id = d.left_reference_id
          WHERE d.right_reference_id = records.id AND d.status = 'confirmed_duplicate' LIMIT 1) AS keptTitle,
        (SELECT COALESCE(k.source_database, 'Unknown') FROM duplicate_pairs d JOIN "references" k ON k.id = d.left_reference_id
          WHERE d.right_reference_id = records.id AND d.status = 'confirmed_duplicate' LIMIT 1) AS keptSource,
        (SELECT json_group_array(COALESCE(c.source_database, 'Unknown')) FROM duplicate_pairs d
          JOIN "references" c ON c.id = d.right_reference_id
          WHERE d.left_reference_id = records.id AND d.status = 'confirmed_duplicate') AS copySources
      FROM records WHERE ${where}
      ORDER BY title IS NULL, ltrim(title, '["'' ') COLLATE NOCASE, status = 'removed', id
      LIMIT ?5 OFFSET ?6`)
      .bind(id, status, source, like, PAGE_SIZE, (page - 1) * PAGE_SIZE)
      .all<Record<string, unknown> & { copySources: string }>(),
    env.DB.prepare(`${RECORDS} SELECT COUNT(*) AS count FROM records WHERE ${where}`)
      .bind(id, status, source, like)
      .first<{ count: number }>(),
    env.DB.prepare(`${RECORDS} SELECT status, COUNT(*) AS count FROM records GROUP BY status`)
      .bind(id)
      .all<{ status: string; count: number }>(),
    env.DB.prepare(`${RECORDS} SELECT source, COUNT(*) AS count FROM records GROUP BY source ORDER BY count DESC, source`)
      .bind(id)
      .all<{ source: string; count: number }>(),
  ]);
  const count = filtered?.count ?? 0;
  return Response.json({
    records: rows.results.map((row) => ({
      ...row,
      copySources: JSON.parse(row.copySources) as string[],
    })),
    statusCounts: Object.fromEntries(statuses.results.map((row) => [row.status, row.count])),
    sources: sources.results,
    pagination: { page, count, totalPages: Math.max(1, Math.ceil(count / PAGE_SIZE)) },
  });
}
