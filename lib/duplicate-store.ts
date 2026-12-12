import { env } from 'cloudflare:workers';
import {
  ABSTRACT_OPENING,
  pairKey,
  type DedupRecord,
  type PlannedPair,
} from '@/lib/deduplication';
import { countSources, detectRecordSource, fileSource } from '@/lib/record-source';

/** The columns duplicate detection needs from a `"references" r` row. */
export const DEDUP_COLUMNS = `r.id, r.title, r.authors, r.year, r.journal, r.doi, r.pmid,
  substr(r.abstract, 1, ${ABSTRACT_OPENING}) AS abstract,
  (r.abstract IS NOT NULL AND trim(r.abstract) != '') AS hasAbstract`;
export type DedupRow = Omit<DedupRecord, 'hasAbstract'> & { hasAbstract: number };

type PairRow = {
  id: string;
  leftId: string;
  rightId: string;
  status: string;
  resolvedBy: string | null;
};

function loadPairs(reviewId: string) {
  return env.DB.prepare(`SELECT id, left_reference_id AS leftId, right_reference_id AS rightId,
      status, resolved_by AS resolvedBy
    FROM duplicate_pairs WHERE review_id = ? ORDER BY created_at, rowid`)
    .bind(reviewId)
    .all<PairRow>();
}

/**
 * Every reference in the review, including removed copies: a new record that
 * matches a removed copy has to lead to the record that was kept for it.
 */
export async function loadLibrary(reviewId: string): Promise<DedupRecord[]> {
  const rows = await env.DB.prepare(`SELECT ${DEDUP_COLUMNS} FROM "references" r
    WHERE r.review_id = ? ORDER BY r.created_at, r.rowid`)
    .bind(reviewId)
    .all<DedupRow>();
  return rows.results.map((row) => ({ ...row, hasAbstract: Boolean(row.hasAbstract) }));
}

/** Existing decisions, in the shape planDuplicates expects. */
export async function loadPairState(
  reviewId: string,
  { researcherOnly = false }: { researcherOnly?: boolean } = {},
) {
  const rows = (await loadPairs(reviewId)).results.filter(
    (pair) => !researcherOnly || pair.resolvedBy === 'researcher',
  );
  return {
    confirmed: rows
      .filter((pair) => pair.status === 'confirmed_duplicate')
      .map((pair) => ({ keepId: pair.leftId, removeId: pair.rightId })),
    forbidden: new Set(
      rows
        .filter((pair) => pair.status === 'keep_both')
        .map((pair) => pairKey(pair.leftId, pair.rightId)),
    ),
    known: new Set(rows.map((pair) => pairKey(pair.leftId, pair.rightId))),
    count: rows.length,
  };
}

/**
 * References that must not be removed automatically: they already carry
 * screening, full-text or extraction work, or they are the kept record of a
 * confirmed duplicate group.
 */
export async function loadLockedReferenceIds(
  reviewId: string,
  { includeAutoKeepers = true }: { includeAutoKeepers?: boolean } = {},
) {
  // Separate statements: D1 caps the number of terms in a compound SELECT.
  const select = (table: string) =>
    env.DB.prepare(`SELECT DISTINCT reference_id AS id FROM ${table} WHERE review_id = ?`).bind(reviewId);
  const results = await env.DB.batch<{ id: string }>([
    select('screening_decisions'),
    select('screening_assessments'),
    select('full_text_files'),
    select('full_text_decisions'),
    select('extraction_records'),
    env.DB.prepare(`SELECT DISTINCT left_reference_id AS id FROM duplicate_pairs
      WHERE review_id = ? AND status = 'confirmed_duplicate' AND (? = 1 OR resolved_by = 'researcher')`)
      .bind(reviewId, includeAutoKeepers ? 1 : 0),
  ]);
  return new Set(results.flatMap((result) => result.results.map((row) => row.id)));
}

export function insertPlannedPair(
  reviewId: string,
  pair: PlannedPair,
  now: number,
) {
  return env.DB.prepare(`INSERT INTO duplicate_pairs (id, review_id, left_reference_id, right_reference_id,
      match_type, confidence, status, reasons, resolved_by, updated_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
    crypto.randomUUID(),
    reviewId,
    pair.keepId,
    pair.removeId,
    pair.matchType,
    pair.confidence,
    pair.status,
    JSON.stringify(pair.reasons),
    pair.status === 'confirmed_duplicate' ? 'auto' : null,
    now,
    now,
  );
}

/** Follows removals to the record that is actually kept. */
export function keptRecord(
  removedInto: Map<string, string>,
  id: string,
) {
  const seen = new Set<string>();
  let current = id;
  while (removedInto.has(current) && !seen.has(current)) {
    seen.add(current);
    current = removedInto.get(current)!;
  }
  return current;
}

/** Map of removed record → the record it was merged into. */
export async function loadRemovals(reviewId: string, exceptPairId?: string) {
  const removedInto = new Map<string, string>();
  for (const pair of (await loadPairs(reviewId)).results)
    if (
      pair.status === 'confirmed_duplicate' &&
      pair.id !== exceptPairId &&
      !removedInto.has(pair.rightId)
    )
      removedInto.set(pair.rightId, pair.leftId);
  return removedInto;
}

/**
 * Keeps groups consistent after a removal. Pairs that pointed at a record that
 * has just been removed now point at the kept record, so an open question
 * about a removed copy is asked about its group instead of being lost.
 */
export async function realignPairs(reviewId: string) {
  const [pairs, removedInto] = await Promise.all([
    loadPairs(reviewId),
    loadRemovals(reviewId),
  ]);
  const taken = new Set(
    pairs.results
      .filter((pair) => pair.status !== 'suggested')
      .map((pair) => pairKey(pair.leftId, pair.rightId)),
  );
  const statements: D1PreparedStatement[] = [];
  for (const pair of pairs.results) {
    if (pair.status === 'keep_both') continue;
    const left = keptRecord(removedInto, pair.leftId);
    const right =
      pair.status === 'suggested' ? keptRecord(removedInto, pair.rightId) : pair.rightId;
    if (pair.status === 'suggested') {
      const key = pairKey(left, right);
      if (left === right || taken.has(key)) {
        statements.push(env.DB.prepare('DELETE FROM duplicate_pairs WHERE id = ?').bind(pair.id));
        continue;
      }
      taken.add(key);
    }
    if (left !== right && (left !== pair.leftId || right !== pair.rightId))
      statements.push(
        env.DB.prepare('UPDATE duplicate_pairs SET left_reference_id = ?, right_reference_id = ? WHERE id = ?')
          .bind(left, right, pair.id),
      );
  }
  await runBatches(statements);
}

export async function runBatches(statements: D1PreparedStatement[]) {
  for (let index = 0; index < statements.length; index += 80)
    await env.DB.batch(statements.slice(index, index + 80));
}

/**
 * Fills in the source of records imported before it was stored per record,
 * and corrects the label of their files.
 */
export async function ensureRecordSources(reviewId: string) {
  let changed = false;
  for (;;) {
    const rows = await env.DB.prepare(`SELECT r.id, r.raw_source AS rawSource, u.file_name AS fileName
      FROM "references" r JOIN uploads u ON u.id = r.upload_id
      WHERE r.review_id = ? AND r.source_database IS NULL LIMIT 500`)
      .bind(reviewId)
      .all<{ id: string; rawSource: string; fileName: string }>();
    if (!rows.results.length) break;
    changed = true;
    const bySource = new Map<string, string[]>();
    for (const row of rows.results) {
      const source = detectRecordSource(row.rawSource, row.fileName);
      bySource.set(source, [...(bySource.get(source) ?? []), row.id]);
    }
    await env.DB.batch(
      [...bySource].map(([source, ids]) =>
        env.DB.prepare(`UPDATE "references" SET source_database = ?
          WHERE review_id = ? AND id IN (SELECT value FROM json_each(?))`)
          .bind(source, reviewId, JSON.stringify(ids)),
      ),
    );
  }
  if (!changed) return;
  const uploads = await loadUploadSources(reviewId);
  await runBatches(
    [...uploads].map(([uploadId, counts]) =>
      env.DB.prepare('UPDATE uploads SET source_database = ? WHERE id = ? AND review_id = ?')
        .bind(fileSource(counts), uploadId, reviewId),
    ),
  );
}

/** Records per source for each uploaded file. */
export async function loadUploadSources(reviewId: string) {
  const rows = await env.DB.prepare(`SELECT upload_id AS uploadId, COALESCE(source_database, 'Unknown') AS source,
      COUNT(*) AS count FROM "references" WHERE review_id = ? GROUP BY 1, 2`)
    .bind(reviewId)
    .all<{ uploadId: string; source: string; count: number }>();
  const uploads = new Map<string, ReturnType<typeof countSources>>();
  for (const { uploadId, source, count } of rows.results)
    uploads.set(uploadId, [...(uploads.get(uploadId) ?? []), { source, count }]);
  for (const counts of uploads.values()) counts.sort((a, b) => b.count - a.count);
  return uploads;
}
