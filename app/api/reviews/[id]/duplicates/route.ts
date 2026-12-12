import { env } from 'cloudflare:workers';
import { requireApiUser } from '@/lib/current-user';
import { planDuplicates, type DedupRecord } from '@/lib/deduplication';
import {
  DEDUP_COLUMNS,
  ensureRecordSources,
  insertPlannedPair,
  loadLockedReferenceIds,
  loadPairState,
  loadRemovals,
  realignPairs,
  runBatches,
  type DedupRow,
} from '@/lib/duplicate-store';
import { reparseIdentifiers } from '@/lib/reference-parser';

async function ownedReview(id: string, ownerId: string) {
  return env.DB.prepare('SELECT id FROM reviews WHERE id = ? AND owner_id = ?')
    .bind(id, ownerId)
    .first();
}

/**
 * POST { action: 'recheck' } re-runs duplicate detection for the whole review
 * with the current rules. Identifiers are re-read from each stored raw record
 * first, researcher decisions are kept, and every automatic or pending pair is
 * recomputed — so records wrongly removed by older rules come back.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiUser();
  if (!user)
    return Response.json({ error: 'Sign in required.' }, { status: 401 });
  const { id } = await params;
  if (!(await ownedReview(id, user.userId)))
    return Response.json({ error: 'Review not found.' }, { status: 404 });
  const body = (await request.json().catch(() => ({}))) as {
    action?: string;
    keepId?: unknown;
    removeId?: unknown;
  };
  if (body.action === 'mark') return markDuplicate(id, body.keepId, body.removeId);
  if (body.action !== 'recheck')
    return Response.json({ error: 'Unknown duplicate action.' }, { status: 400 });

  const now = Date.now();
  const references = await env.DB.prepare(`SELECT ${DEDUP_COLUMNS}, r.raw_source AS rawSource
    FROM "references" r WHERE r.review_id = ? ORDER BY r.created_at, r.rowid`)
    .bind(id)
    .all<DedupRow & { rawSource: string }>();
  const identifierUpdates: D1PreparedStatement[] = [];
  const records: DedupRecord[] = references.results.map((row) => {
    let { doi, pmid } = row;
    const reread = reparseIdentifiers(row.rawSource);
    if (reread && (reread.doi !== doi || reread.pmid !== pmid)) {
      ({ doi, pmid } = reread);
      identifierUpdates.push(
        env.DB.prepare('UPDATE "references" SET doi = ?, pmid = ? WHERE id = ? AND review_id = ?')
          .bind(doi, pmid, row.id, id),
      );
    }
    return {
      id: row.id,
      title: row.title,
      authors: row.authors,
      year: row.year,
      journal: row.journal,
      doi,
      pmid,
      abstract: row.abstract,
      hasAbstract: Boolean(row.hasAbstract),
    };
  });

  // Researcher decisions are the fixed points everything else is built around.
  const decided = await loadPairState(id, { researcherOnly: true });
  const locked = await loadLockedReferenceIds(id, { includeAutoKeepers: false });
  const planned = planDuplicates({
    library: [],
    incoming: records,
    locked,
    confirmed: decided.confirmed,
    forbidden: decided.forbidden,
    known: decided.known,
  });

  const statements = [
    ...identifierUpdates,
    env.DB.prepare(`DELETE FROM duplicate_pairs
      WHERE review_id = ? AND (resolved_by IS NULL OR resolved_by = 'auto')`).bind(id),
    ...planned.map((pair) => insertPlannedPair(id, pair, now)),
  ];
  try {
    await runBatches(statements);
    await realignPairs(id);
  } catch (error) {
    console.error('Duplicate re-check failed', error);
    return Response.json(
      { error: 'Duplicate re-check could not be saved. Please run it again.' },
      { status: 500 },
    );
  }
  return Response.json({
    identifiersCorrected: identifierUpdates.length,
    autoConfirmed: planned.filter((pair) => pair.status === 'confirmed_duplicate').length,
    needsReview: planned.filter((pair) => pair.status === 'suggested').length,
    researcherDecisionsKept: decided.count,
  });
}

/** The researcher marks two records as copies of one article. */
async function markDuplicate(reviewId: string, keepId: unknown, removeId: unknown) {
  if (typeof keepId !== 'string' || typeof removeId !== 'string' || keepId === removeId)
    return Response.json({ error: 'Choose two different records.' }, { status: 400 });
  const found = await env.DB.prepare(
    'SELECT COUNT(*) AS count FROM "references" WHERE review_id = ? AND id IN (?, ?)',
  )
    .bind(reviewId, keepId, removeId)
    .first<{ count: number }>();
  if (found?.count !== 2)
    return Response.json({ error: 'Record not found.' }, { status: 404 });
  const removals = await loadRemovals(reviewId);
  if (removals.has(keepId) || removals.has(removeId))
    return Response.json(
      { error: 'One of these records is already removed as a duplicate. Choose two records that are still in the library.' },
      { status: 409 },
    );
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM duplicate_pairs WHERE review_id = ?1
      AND ((left_reference_id = ?2 AND right_reference_id = ?3) OR (left_reference_id = ?3 AND right_reference_id = ?2))`)
      .bind(reviewId, keepId, removeId),
    env.DB.prepare(`INSERT INTO duplicate_pairs (id, review_id, left_reference_id, right_reference_id,
        match_type, confidence, status, reasons, resolved_by, updated_at, created_at)
      VALUES (?, ?, ?, ?, 'manual', 100, 'confirmed_duplicate', ?, 'researcher', ?, ?)`)
      .bind(crypto.randomUUID(), reviewId, keepId, removeId, JSON.stringify(['Marked as duplicates by you']), now, now),
  ]);
  await realignPairs(reviewId);
  return Response.json({ keepId, removeId });
}

const FILTERS: Record<string, string> = {
  review: "d.status = 'suggested'",
  auto: "d.status = 'confirmed_duplicate' AND d.resolved_by = 'auto'",
  decided: "d.resolved_by = 'researcher'",
  all: '1 = 1',
};

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiUser();
  if (!user)
    return Response.json({ error: 'Sign in required.' }, { status: 401 });
  const { id } = await params;
  if (!(await ownedReview(id, user.userId)))
    return Response.json({ error: 'Review not found.' }, { status: 404 });

  await ensureRecordSources(id);

  const url = new URL(request.url);
  const requestedPage = Number(url.searchParams.get('page'));
  const page = Number.isInteger(requestedPage) && requestedPage > 0
    ? requestedPage
    : 1;
  const filter = FILTERS[url.searchParams.get('filter') ?? ''] ? url.searchParams.get('filter')! : 'all';
  const where = FILTERS[filter];
  const pageSize = 100;

  const [pairs, summary, filtered] = await Promise.all([
    env.DB.prepare(`SELECT d.id, d.match_type AS matchType, d.confidence, d.status,
      d.reasons, d.resolved_by AS resolvedBy,
      l.title AS leftTitle, l.authors AS leftAuthors, l.year AS leftYear, l.doi AS leftDoi, l.pmid AS leftPmid,
      l.journal AS leftJournal, (l.abstract IS NOT NULL AND trim(l.abstract) != '') AS leftHasAbstract,
      COALESCE(l.source_database, lu.source_database) AS leftSource,
      lu.file_name AS leftFileName,
      r.title AS rightTitle, r.authors AS rightAuthors, r.year AS rightYear, r.doi AS rightDoi, r.pmid AS rightPmid,
      r.journal AS rightJournal, (r.abstract IS NOT NULL AND trim(r.abstract) != '') AS rightHasAbstract,
      COALESCE(r.source_database, ru.source_database) AS rightSource,
      ru.file_name AS rightFileName
      FROM duplicate_pairs d
      JOIN "references" l ON l.id = d.left_reference_id
      JOIN uploads lu ON lu.id = l.upload_id
      JOIN "references" r ON r.id = d.right_reference_id
      JOIN uploads ru ON ru.id = r.upload_id
      WHERE d.review_id = ? AND ${where}
      ORDER BY CASE WHEN d.status = 'suggested' THEN 0 ELSE 1 END,
        d.confidence DESC, d.created_at DESC LIMIT ? OFFSET ?`)
      .bind(id, pageSize, (page - 1) * pageSize)
      .all<Record<string, unknown>>(),
    env.DB.prepare(`SELECT
      COUNT(*) AS totalCandidates,
      COALESCE(SUM(CASE WHEN status = 'confirmed_duplicate' AND resolved_by = 'auto' THEN 1 ELSE 0 END), 0) AS autoResolved,
      COALESCE(SUM(CASE WHEN status = 'suggested' THEN 1 ELSE 0 END), 0) AS needsReview,
      COALESCE(SUM(CASE WHEN resolved_by = 'researcher' THEN 1 ELSE 0 END), 0) AS researcherResolved
      FROM duplicate_pairs WHERE review_id = ?`)
      .bind(id)
      .first(),
    env.DB.prepare(`SELECT COUNT(*) AS count FROM duplicate_pairs d WHERE d.review_id = ? AND ${where}`)
      .bind(id)
      .first<{ count: number }>(),
  ]);
  const safeSummary = summary ?? {
    totalCandidates: 0,
    autoResolved: 0,
    needsReview: 0,
    researcherResolved: 0,
  };
  const filteredCount = Number(filtered?.count ?? 0);
  return Response.json({
    pairs: pairs.results.map((pair) => ({
      ...pair,
      reasons: parseReasons(pair.reasons),
      leftHasAbstract: Boolean(pair.leftHasAbstract),
      rightHasAbstract: Boolean(pair.rightHasAbstract),
    })),
    summary: safeSummary,
    filter,
    pagination: {
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(filteredCount / pageSize)),
      totalCandidates: filteredCount,
    },
  });
}

function parseReasons(value: unknown): string[] {
  if (typeof value !== 'string') return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}
