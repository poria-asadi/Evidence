import { env } from 'cloudflare:workers';
import { FULL_TEXT_PROMPT_VERSION } from '@/lib/llm-providers';
import { fullTextActiveSql } from '@/lib/screening-inclusion';

export type IncludedArticle = {
  id: string;
  title: string | null;
  authors: string | null;
  year: string | null;
  journal: string | null;
  doi: string | null;
  pmid: string | null;
  r2Key: string;
  contentType: string;
};

/**
 * Articles that go to data extraction: the researcher included them at full
 * text, and they are still included at title/abstract (and not removed as
 * duplicates). The detectives' votes alone never send an article here.
 */
export async function includedFullTexts(reviewId: string, ownerId: string) {
  const result = await env.DB.prepare(`SELECT r.id, r.title, r.authors, r.year, r.journal, r.doi, r.pmid,
    f.r2_key AS r2Key, f.content_type AS contentType
    FROM full_text_files f
    JOIN reviews v ON v.id = f.review_id AND v.owner_id = ?
    JOIN "references" r ON r.id = f.reference_id AND r.review_id = f.review_id
    JOIN full_text_decisions d ON d.review_id = f.review_id AND d.reference_id = f.reference_id
    WHERE f.review_id = ? AND f.owner_id = ? AND f.status = 'uploaded'
    AND d.decision = 'include' AND ${fullTextActiveSql('f.review_id', 'f.reference_id')}
    ORDER BY r.title COLLATE NOCASE, r.id`)
    .bind(ownerId, reviewId, ownerId)
    .all<IncludedArticle>();
  return result.results;
}

/**
 * Full-text articles the detectives would include (2 of 3) but the researcher
 * has not decided on yet. They wait outside extraction until confirmed.
 */
export async function fullTextsAwaitingDecision(reviewId: string, ownerId: string) {
  const vote = (provider: string) => `COALESCE((SELECT CASE WHEN a.decision = 'include' THEN 1 ELSE 0 END
    FROM full_text_assessments a WHERE a.review_id = f.review_id AND a.reference_id = f.reference_id
    AND a.provider = '${provider}' AND a.prompt_version = ?1 AND a.status = 'complete'), 0)`;
  const row = await env.DB.prepare(`SELECT COUNT(*) AS count FROM full_text_files f
    WHERE f.review_id = ?2 AND f.owner_id = ?3 AND f.status = 'uploaded'
    AND NOT EXISTS (SELECT 1 FROM full_text_decisions d WHERE d.review_id = f.review_id AND d.reference_id = f.reference_id)
    AND ${vote('gemini')} + ${vote('openai')} + ${vote('zeous')} >= 2
    AND ${fullTextActiveSql('f.review_id', 'f.reference_id')}`)
    .bind(FULL_TEXT_PROMPT_VERSION, reviewId, ownerId)
    .first<{ count: number }>();
  return row?.count ?? 0;
}
export function readableArticleText(value: string, contentType: string) {
  if (!contentType.includes('xml')) return value;
  return value.replace(/<ref-list\b[^>]*>[\s\S]*?<\/ref-list>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ').trim();
}
