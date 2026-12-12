import { env } from 'cloudflare:workers';
import { requireApiUser } from '@/lib/current-user';
import { keptRecord, loadRemovals, realignPairs } from '@/lib/duplicate-store';

/**
 * Researcher decision on any duplicate pair, including ones the system
 * resolved automatically:
 * - confirmed_duplicate: remove record B, keep record A
 * - keep_other: remove record A, keep record B (the records swap sides)
 * - keep_both: not duplicates — both records stay (restores a removed record)
 */
const DECISIONS = ['confirmed_duplicate', 'keep_other', 'keep_both'] as const;

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string; pairId: string }> }) {
  const user = await requireApiUser();
  if (!user) return Response.json({ error: 'Sign in required.' }, { status: 401 });
  const { id, pairId } = await params;
  const body = (await request.json().catch(() => ({}))) as { decision?: string };
  const decision = DECISIONS.find((value) => value === body.decision);
  if (!decision) return Response.json({ error: 'Choose duplicate, keep the other record, or keep both.' }, { status: 400 });
  const swap = decision === 'keep_other';
  const status = decision === 'keep_both' ? 'keep_both' : 'confirmed_duplicate';
  if (status === 'confirmed_duplicate') {
    const pair = await env.DB.prepare(`SELECT d.left_reference_id AS leftId, d.right_reference_id AS rightId
      FROM duplicate_pairs d JOIN reviews v ON v.id = d.review_id
      WHERE d.id = ? AND d.review_id = ? AND v.owner_id = ?`)
      .bind(pairId, id, user.userId).first<{ leftId: string; rightId: string }>();
    if (!pair) return Response.json({ error: 'Duplicate pair not found.' }, { status: 404 });
    const [keepId, removeId] = swap ? [pair.rightId, pair.leftId] : [pair.leftId, pair.rightId];
    // Removing in a circle (A into B, B into A) would lose the article.
    if (keptRecord(await loadRemovals(id, pairId), keepId) === removeId)
      return Response.json({ error: 'The record you want to keep was already removed as a duplicate of the other one. Restore it first.' }, { status: 409 });
  }
  // SQLite evaluates every right-hand side against the old row, so this swaps.
  const result = await env.DB.prepare(`UPDATE duplicate_pairs SET status = ?, resolved_by = 'researcher', updated_at = ?,
      left_reference_id = CASE WHEN ? THEN right_reference_id ELSE left_reference_id END,
      right_reference_id = CASE WHEN ? THEN left_reference_id ELSE right_reference_id END
    WHERE id = ? AND review_id = ?
    AND EXISTS (SELECT 1 FROM reviews WHERE reviews.id = duplicate_pairs.review_id AND reviews.owner_id = ?)`)
    .bind(status, Date.now(), swap ? 1 : 0, swap ? 1 : 0, pairId, id, user.userId).run();
  if (!result.meta.changes) return Response.json({ error: 'Duplicate pair not found.' }, { status: 404 });
  if (status === 'confirmed_duplicate') await realignPairs(id);
  return Response.json({ id: pairId, status });
}
