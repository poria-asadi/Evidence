import { env } from 'cloudflare:workers';
import { requireApiUser } from '@/lib/current-user';
import {
  RIS_CONTENT_TYPE,
  RIS_REFERENCE_COLUMNS,
  safeFileName,
  toRis,
  type RisReference,
} from '@/lib/ris';

const PAGE_SIZE = 250;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiUser();
  if (!user)
    return Response.json({ error: 'Sign in required.' }, { status: 401 });

  const { id } = await params;
  const review = await env.DB.prepare(
    'SELECT id, title FROM reviews WHERE id = ? AND owner_id = ?',
  )
    .bind(id, user.userId)
    .first<{ id: string; title: string | null }>();
  if (!review)
    return Response.json({ error: 'Review not found.' }, { status: 404 });

  const unresolved = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM duplicate_pairs WHERE review_id = ? AND status = 'suggested'",
  )
    .bind(id)
    .first<{ count: number }>();
  if (Number(unresolved?.count ?? 0) > 0)
    return Response.json(
      {
        error:
          'Resolve all possible duplicate pairs before exporting the retained library.',
      },
      { status: 409 },
    );

  const encoder = new TextEncoder();
  let offset = 0;
  let firstChunk = true;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const page = await env.DB.prepare(`SELECT ${RIS_REFERENCE_COLUMNS}
          FROM "references" r
          JOIN uploads u ON u.id = r.upload_id
          WHERE r.review_id = ?
          AND NOT EXISTS (
            SELECT 1 FROM duplicate_pairs d
            WHERE d.review_id = r.review_id
              AND d.right_reference_id = r.id
              AND d.status = 'confirmed_duplicate'
          )
          ORDER BY r.created_at ASC, r.id ASC
          LIMIT ? OFFSET ?`)
          .bind(id, PAGE_SIZE, offset)
          .all<RisReference>();

        if (!page.results.length) {
          controller.close();
          return;
        }
        offset += page.results.length;
        const prefix = firstChunk ? '\uFEFF' : '';
        firstChunk = false;
        controller.enqueue(
          encoder.encode(`${prefix}${page.results.map((reference) => toRis(reference)).join('\r\n')}`),
        );
      } catch (error) {
        controller.error(error);
      }
    },
  });

  const name = safeFileName(review.title || 'systematic-review');
  return new Response(stream, {
    headers: {
      'content-type': RIS_CONTENT_TYPE,
      'content-disposition': `attachment; filename="${name}-deduplicated.ris"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
