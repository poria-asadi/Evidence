import { env } from 'cloudflare:workers';
import { requireApiUser } from '@/lib/current-user';
import {
  ADJUDICATOR_PROMPT_VERSION,
  FULL_TEXT_ADJUDICATOR_PROMPT_VERSION,
  FULL_TEXT_PROMPT_VERSION,
  PROMPT_VERSION,
} from '@/lib/llm-providers';
import {
  RIS_CONTENT_TYPE,
  RIS_REFERENCE_COLUMNS,
  safeFileName,
  toRis,
  type RisExtra,
  type RisReference,
} from '@/lib/ris';

// Exports screening results as RIS, filtered by the same final category the
// workspace shows: a researcher decision wins; otherwise two of three
// detectives must agree; split votes are conflicts; incomplete runs pending.

const PAGE_SIZE = 250;
const STAGES = ['title_abstract', 'full_text'] as const;
const FILTERS = ['all', 'include', 'exclude', 'conflict', 'pending'] as const;
type Stage = (typeof STAGES)[number];
type Filter = (typeof FILTERS)[number];
type Category = Exclude<Filter, 'all'>;

type Row = RisReference & {
  category: Category;
  researcherDecision: string | null;
  researcherNotes: string | null;
  marpleDecision: string | null;
  marpleReason: string | null;
  poirotDecision: string | null;
  poirotReason: string | null;
  zeousDecision: string | null;
  zeousReason: string | null;
  sherlockDecision: string | null;
  sherlockReason: string | null;
  fullTextFile?: string | null;
};

const votes = (prefix: string, decision: string) =>
  `((CASE WHEN ${prefix}ga.decision = '${decision}' THEN 1 ELSE 0 END) + (CASE WHEN ${prefix}oa.decision = '${decision}' THEN 1 ELSE 0 END) + (CASE WHEN ${prefix}za.decision = '${decision}' THEN 1 ELSE 0 END))`;

const tiabCategory = `CASE
  WHEN s.decision = 'include' THEN 'include'
  WHEN s.decision = 'exclude' THEN 'exclude'
  WHEN s.decision = 'unclear' THEN 'conflict'
  WHEN ga.id IS NULL OR oa.id IS NULL OR za.id IS NULL THEN 'pending'
  WHEN ${votes('', 'include')} >= 2 THEN 'include'
  WHEN ${votes('', 'exclude')} >= 2 THEN 'exclude'
  ELSE 'conflict' END`;

const fullTextCategory = `CASE
  WHEN fd.decision = 'include' THEN 'include'
  WHEN fd.decision = 'exclude' THEN 'exclude'
  WHEN fd.decision = 'unclear' THEN 'conflict'
  WHEN f.id IS NULL THEN 'pending'
  WHEN fga.id IS NULL OR foa.id IS NULL OR fza.id IS NULL
    OR fga.decision IS NULL OR foa.decision IS NULL OR fza.decision IS NULL THEN 'pending'
  WHEN ${votes('f', 'include')} >= 2 THEN 'include'
  WHEN ${votes('f', 'exclude')} >= 2 THEN 'exclude'
  ELSE 'conflict' END`;

const tiabJoins = `LEFT JOIN screening_decisions s ON s.review_id = r.review_id AND s.reference_id = r.id
  LEFT JOIN screening_assessments ga ON ga.review_id = r.review_id AND ga.reference_id = r.id AND ga.provider = 'gemini' AND ga.prompt_version = ?1 AND ga.status = 'complete'
  LEFT JOIN screening_assessments oa ON oa.review_id = r.review_id AND oa.reference_id = r.id AND oa.provider = 'openai' AND oa.prompt_version = ?1 AND oa.status = 'complete'
  LEFT JOIN screening_assessments za ON za.review_id = r.review_id AND za.reference_id = r.id AND za.provider = 'zeous' AND za.prompt_version = ?1 AND za.status = 'complete'`;

const notDuplicate = `NOT EXISTS (SELECT 1 FROM duplicate_pairs d
  WHERE d.review_id = r.review_id AND d.right_reference_id = r.id AND d.status = 'confirmed_duplicate')`;

// ?1 TiAb prompt, ?2 TiAb adjudicator prompt, ?3 review id, ?4 filter, ?5 limit, ?6 offset
const tiabQuery = `SELECT * FROM (
  SELECT ${RIS_REFERENCE_COLUMNS},
    s.decision AS researcherDecision, s.notes AS researcherNotes,
    ga.decision AS marpleDecision, ga.reason AS marpleReason,
    oa.decision AS poirotDecision, oa.reason AS poirotReason,
    za.decision AS zeousDecision, za.reason AS zeousReason,
    ja.decision AS sherlockDecision, ja.reason AS sherlockReason,
    ${tiabCategory} AS category, r.created_at AS createdAt
  FROM "references" r
  JOIN uploads u ON u.id = r.upload_id
  ${tiabJoins}
  LEFT JOIN screening_assessments ja ON ja.review_id = r.review_id AND ja.reference_id = r.id AND ja.provider = 'adjudicator' AND ja.prompt_version = ?2 AND ja.status = 'complete'
  WHERE r.review_id = ?3 AND ${notDuplicate}
) WHERE ?4 = 'all' OR category = ?4
ORDER BY createdAt ASC, id ASC LIMIT ?5 OFFSET ?6`;

// The full-text stage holds every article currently included at
// title/abstract. A PDF uploaded before the article was excluded there does
// not keep it in the stage.
// ?1 TiAb prompt, ?2 full-text prompt, ?3 full-text adjudicator prompt,
// ?4 review id, ?5 filter, ?6 limit, ?7 offset
const fullTextQuery = `SELECT * FROM (
  SELECT ${RIS_REFERENCE_COLUMNS},
    fd.decision AS researcherDecision, fd.notes AS researcherNotes,
    fga.decision AS marpleDecision, fga.reason AS marpleReason,
    foa.decision AS poirotDecision, foa.reason AS poirotReason,
    fza.decision AS zeousDecision, fza.reason AS zeousReason,
    fja.decision AS sherlockDecision, fja.reason AS sherlockReason,
    f.file_name AS fullTextFile,
    ${fullTextCategory} AS category, r.created_at AS createdAt,
    ${tiabCategory} AS tiabCategory
  FROM "references" r
  JOIN uploads u ON u.id = r.upload_id
  ${tiabJoins}
  LEFT JOIN full_text_files f ON f.review_id = r.review_id AND f.reference_id = r.id AND f.status = 'uploaded'
  LEFT JOIN full_text_decisions fd ON fd.review_id = r.review_id AND fd.reference_id = r.id
  LEFT JOIN full_text_assessments fga ON fga.review_id = r.review_id AND fga.reference_id = r.id AND fga.provider = 'gemini' AND fga.prompt_version = ?2 AND fga.status = 'complete'
  LEFT JOIN full_text_assessments foa ON foa.review_id = r.review_id AND foa.reference_id = r.id AND foa.provider = 'openai' AND foa.prompt_version = ?2 AND foa.status = 'complete'
  LEFT JOIN full_text_assessments fza ON fza.review_id = r.review_id AND fza.reference_id = r.id AND fza.provider = 'zeous' AND fza.prompt_version = ?2 AND fza.status = 'complete'
  LEFT JOIN full_text_assessments fja ON fja.review_id = r.review_id AND fja.reference_id = r.id AND fja.provider = 'adjudicator' AND fja.prompt_version = ?3 AND fja.status = 'complete'
  WHERE r.review_id = ?4 AND ${notDuplicate}
) WHERE tiabCategory = 'include'
  AND (?5 = 'all' OR category = ?5)
ORDER BY createdAt ASC, id ASC LIMIT ?6 OFFSET ?7`;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await requireApiUser();
  if (!user)
    return Response.json({ error: 'Sign in required.' }, { status: 401 });
  const { id } = await params;
  const url = new URL(request.url);
  const stage = url.searchParams.get('stage') as Stage | null;
  const filter = (url.searchParams.get('filter') || 'all') as Filter;
  if (!stage || !STAGES.includes(stage) || !FILTERS.includes(filter))
    return Response.json(
      { error: 'Choose a screening stage and a valid filter.' },
      { status: 400 },
    );

  const review = await env.DB.prepare(
    'SELECT id, title FROM reviews WHERE id = ? AND owner_id = ?',
  )
    .bind(id, user.userId)
    .first<{ id: string; title: string | null }>();
  if (!review)
    return Response.json({ error: 'Review not found.' }, { status: 404 });

  const fetchPage = async (offset: number) => {
    const statement =
      stage === 'title_abstract'
        ? env.DB.prepare(tiabQuery).bind(
            PROMPT_VERSION,
            ADJUDICATOR_PROMPT_VERSION,
            id,
            filter,
            PAGE_SIZE,
            offset,
          )
        : env.DB.prepare(fullTextQuery).bind(
            PROMPT_VERSION,
            FULL_TEXT_PROMPT_VERSION,
            FULL_TEXT_ADJUDICATOR_PROMPT_VERSION,
            id,
            filter,
            PAGE_SIZE,
            offset,
          );
    return (await statement.all<Row>()).results;
  };

  const first = await fetchPage(0);
  if (!first.length)
    return Response.json(
      { error: 'No articles match this export filter yet.' },
      { status: 404 },
    );

  const encoder = new TextEncoder();
  const serialize = (rows: Row[]) =>
    rows.map((row) => toRis(row, screeningNotes(row, stage))).join('\r\n');
  let offset = first.length;
  let pending: Row[] | null = first;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (pending) {
          controller.enqueue(encoder.encode(`﻿${serialize(pending)}`));
          const done = pending.length < PAGE_SIZE;
          pending = null;
          if (done) controller.close();
          return;
        }
        const page = await fetchPage(offset);
        if (!page.length) return controller.close();
        offset += page.length;
        controller.enqueue(encoder.encode(`\r\n${serialize(page)}`));
        if (page.length < PAGE_SIZE) controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });

  const name = safeFileName(review.title || 'systematic-review');
  const stageName = stage === 'title_abstract' ? 'title-abstract' : 'full-text';
  const filterName = FILE_LABELS[filter];
  return new Response(stream, {
    headers: {
      'content-type': RIS_CONTENT_TYPE,
      'content-disposition': `attachment; filename="${name}-${stageName}-${filterName}.ris"`,
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}

const FILE_LABELS: Record<Filter, string> = {
  all: 'all',
  include: 'included',
  exclude: 'excluded',
  conflict: 'needs-decision',
  pending: 'not-screened',
};

const CATEGORY_LABELS: Record<Category, string> = {
  include: 'Include',
  exclude: 'Exclude',
  conflict: 'Needs decision',
  pending: 'Not yet screened',
};

const DECISION_LABELS: Record<string, string> = {
  include: 'Include',
  exclude: 'Exclude',
  unclear: 'Needs decision',
};

function screeningNotes(row: Row, stage: Stage): RisExtra[] {
  const stageLabel =
    stage === 'title_abstract' ? 'title/abstract' : 'full-text';
  const basis = row.researcherDecision
    ? 'researcher decision'
    : row.category === 'pending'
      ? stage === 'full_text' && !row.fullTextFile
        ? 'full text not uploaded'
        : 'AI screening incomplete'
      : row.category === 'conflict'
        ? 'screening detectives disagree'
        : 'majority of screening detectives';
  const notes: RisExtra[] = [
    ['KW', `EvidenceFlow ${stageLabel}: ${CATEGORY_LABELS[row.category]}`],
    [
      'N1',
      `EvidenceFlow ${stageLabel} screening: ${CATEGORY_LABELS[row.category]} (${basis})`,
    ],
    ['N1', row.researcherNotes && `Researcher notes: ${row.researcherNotes}`],
  ];
  if (stage === 'full_text')
    notes.push([
      'N1',
      row.fullTextFile
        ? `Full-text PDF: ${row.fullTextFile}`
        : 'Full-text PDF: not uploaded',
    ]);
  for (const [name, decision, reason] of [
    ['Miss Marple', row.marpleDecision, row.marpleReason],
    ['Poirot', row.poirotDecision, row.poirotReason],
    ['Murdoch', row.zeousDecision, row.zeousReason],
    ['Sherlock Holmes (conflict review)', row.sherlockDecision, row.sherlockReason],
  ] as const) {
    if (!decision) continue;
    const label = DECISION_LABELS[decision] ?? decision;
    notes.push(['N1', `${name}, ${stageLabel}: ${label}${reason ? ` — ${reason}` : ''}`]);
  }
  return notes;
}
