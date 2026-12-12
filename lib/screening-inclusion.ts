import { PROMPT_VERSION } from '@/lib/llm-providers';

// The prompt version is a code constant, inlined so the condition can be
// dropped into any query without shifting its bound parameters.
if (!/^[\w.-]+$/.test(PROMPT_VERSION)) throw new Error('Unexpected prompt version format.');

/**
 * SQL condition: the reference is currently included at title/abstract
 * screening. The researcher's decision wins (include → yes; exclude or
 * "needs decision" → no); without one, at least two of the three detectives
 * must have voted include. Used to keep full-text screening and extraction in
 * step with later changes to title/abstract decisions.
 */
export function tiabIncludedSql(reviewIdExpr: string, referenceIdExpr: string) {
  const vote = (provider: string) => `COALESCE((SELECT CASE WHEN a.decision = 'include' THEN 1 ELSE 0 END
      FROM screening_assessments a WHERE a.review_id = ${reviewIdExpr} AND a.reference_id = ${referenceIdExpr}
      AND a.provider = '${provider}' AND a.prompt_version = '${PROMPT_VERSION}' AND a.status = 'complete'), 0)`;
  return `COALESCE(
    (SELECT CASE WHEN s.decision = 'include' THEN 1 ELSE 0 END FROM screening_decisions s
      WHERE s.review_id = ${reviewIdExpr} AND s.reference_id = ${referenceIdExpr}),
    CASE WHEN ${vote('gemini')} + ${vote('openai')} + ${vote('zeous')} >= 2 THEN 1 ELSE 0 END
  ) = 1`;
}

/**
 * SQL condition: the reference still belongs in full-text screening and
 * extraction — included at title/abstract and not removed as a duplicate.
 */
export function fullTextActiveSql(reviewIdExpr: string, referenceIdExpr: string) {
  return `(${tiabIncludedSql(reviewIdExpr, referenceIdExpr)}
    AND NOT EXISTS (SELECT 1 FROM duplicate_pairs dp WHERE dp.review_id = ${reviewIdExpr}
      AND dp.right_reference_id = ${referenceIdExpr} AND dp.status = 'confirmed_duplicate'))`;
}
