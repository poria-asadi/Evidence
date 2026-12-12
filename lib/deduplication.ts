/**
 * Duplicate detection for imported references, in three steps:
 *
 * 1. Candidates — records that share an identifier, an abstract opening, rare
 *    title words, or first author and year are compared (findCandidatePairs).
 * 2. Scoring — each pair gets a 0–100 confidence from separate evidence
 *    (identifiers, title, abstract, authors, year, record type) plus
 *    human-readable reasons (assessPair).
 * 3. Grouping — copies of one article form a group with a single kept record
 *    (planDuplicates). Links between groups that are not certain are always
 *    suggested to the researcher, never dropped.
 *
 * A record is removed automatically only when the evidence agrees (confidence
 * ≥ AUTO_CONFIRM_THRESHOLD and no conflicting signal). Identifier matches
 * alone are never trusted: they must be backed by the metadata.
 */

export type DedupRecord = {
  id: string;
  title: string | null;
  authors: string | null;
  year: string | null;
  journal?: string | null;
  doi: string | null;
  pmid: string | null;
  hasAbstract?: boolean;
  /** The abstract, or just its opening; only the first words are compared. */
  abstract?: string | null;
};

export type MatchType =
  | 'doi'
  | 'pmid'
  | 'normalized_title'
  | 'title_author_year'
  | 'title_similarity'
  | 'abstract';

export type PairAssessment = {
  matchType: MatchType;
  confidence: number;
  autoConfirm: boolean;
  reasons: string[];
};

export type PlannedPair = {
  keepId: string;
  removeId: string;
  matchType: MatchType;
  confidence: number;
  status: 'confirmed_duplicate' | 'suggested';
  reasons: string[];
};

/** Pairs at or above this score, with no conflicting evidence, are removed automatically. */
export const AUTO_CONFIRM_THRESHOLD = 95;
/** Pairs at or above this score are shown for a researcher decision. */
export const REVIEW_THRESHOLD = 70;
/** Title similarity below this is not considered a match on metadata alone. */
const MIN_TITLE_SIMILARITY = 0.75;

type AuthorAgreement = 'strong' | 'first' | 'partial' | 'conflict' | 'unknown';
type YearAgreement = 'same' | 'adjacent' | 'conflict' | 'unknown';
type IdAgreement = 'match' | 'conflict' | 'unknown';

type Prepared = {
  record: DedupRecord;
  title: string;
  titleUsable: boolean;
  authors: string[];
  year: number | null;
  doi: string | null;
  pmid: string | null;
  notice: string | null;
  protocol: boolean;
  words: string[];
  numbers: string;
  abstractWords: string[];
  shingles: Set<string> | null;
};

// ---------------------------------------------------------------- scoring

export function assessPair(
  left: DedupRecord,
  right: DedupRecord,
): PairAssessment | null {
  return scorePrepared(prepare(left), prepare(right));
}

function scorePrepared(a: Prepared, b: Prepared): PairAssessment | null {
  const doi = compareId(a.doi, b.doi);
  const pmid = compareId(a.pmid, b.pmid);
  const title =
    a.titleUsable && b.titleUsable ? titleSimilarity(a.title, b.title) : null;
  const abstract = compareAbstracts(a, b);
  const authors = compareAuthors(a.authors, b.authors);
  const year = compareYear(a.year, b.year);
  const idMatch = doi === 'match' || pmid === 'match';
  const idConflict = doi === 'conflict' || pmid === 'conflict';
  const reasons: string[] = [];

  if (doi === 'match') reasons.push('Same DOI');
  if (pmid === 'match') reasons.push('Same PubMed ID');
  if (title !== null)
    reasons.push(
      title === 1
        ? 'Identical titles'
        : `Titles ${Math.round(title * 100)}% similar`,
    );
  else reasons.push('Title missing or too short to compare');
  reasons.push(AUTHOR_REASON[authors]);
  reasons.push(yearReason(year, a.record.year, b.record.year));
  if (abstract === 'same') reasons.push('Abstracts match');

  // ---- Identifier route: a shared DOI/PMID, checked against the metadata.
  if (idMatch) {
    const matchType: MatchType = doi === 'match' ? 'doi' : 'pmid';
    if (idConflict) {
      reasons.push(
        doi === 'conflict'
          ? 'But the DOIs differ — one database probably has a wrong identifier'
          : 'But the PubMed IDs differ — one database probably has a wrong identifier',
      );
      return { matchType, confidence: 75, autoConfirm: false, reasons };
    }
    const metadataAgrees =
      authors !== 'conflict' && year !== 'conflict';
    let confidence: number;
    if (title !== null && title >= 0.9) confidence = 100;
    else if (title !== null && title >= 0.7 && metadataAgrees)
      confidence = 98;
    else if (title === null && metadataAgrees) confidence = 97;
    // Translated or reworded titles: the abstract confirms the identifier.
    else if (abstract === 'same' && metadataAgrees) confidence = 98;
    else {
      reasons.push(
        'Identifier matches but the metadata disagrees — likely an identifier error, or an erratum/comment linked to the article',
      );
      confidence = REVIEW_THRESHOLD + Math.round((title ?? 0) * 10);
      return { matchType, confidence, autoConfirm: false, reasons };
    }
    return { matchType, confidence, autoConfirm: true, reasons };
  }

  // ---- Metadata route: no shared identifier, so the title must carry it.
  // Errata, retraction notices, comments and replies often repeat the
  // original title but are different records.
  if (a.notice !== b.notice) return null;
  if (title === null || title < MIN_TITLE_SIMILARITY) {
    // The same abstract under another title is usually a translated,
    // shortened or mistyped title, so the researcher should see it.
    if (abstract !== 'same' || authors === 'conflict' || year === 'conflict')
      return null;
    return {
      matchType: 'abstract',
      confidence: authors === 'strong' || authors === 'first' ? 88 : 78,
      autoConfirm: false,
      reasons,
    };
  }

  const blockers: string[] = [];
  let score = title * 100;
  score += AUTHOR_ADJUSTMENT[authors];
  score += YEAR_ADJUSTMENT[year];
  if (abstract === 'same') {
    score += 6;
    if (
      (authors === 'strong' || authors === 'first') &&
      (year === 'same' || year === 'adjacent')
    )
      score = Math.max(score, 96);
  } else if (abstract === 'different') {
    score -= 8;
    blockers.push(
      'Abstracts are different — may be a conference abstract and the full article, or two articles',
    );
  }
  if (a.numbers !== b.numbers) {
    score -= 5;
    blockers.push(
      'Titles contain different numbers — may be parts or editions of a series',
    );
  }
  if (idConflict) {
    score -= 10;
    blockers.push(
      doi === 'conflict'
        ? 'Different DOIs — may be a preprint and its published version, or two different articles'
        : 'Different PubMed IDs — may be two different articles',
    );
  }
  if (a.protocol !== b.protocol) {
    score -= 12;
    blockers.push(
      'Only one record is a protocol/design paper — protocol and results papers are separate records',
    );
  }
  if (authors === 'conflict')
    blockers.push('Same or similar title but different authors');
  if (year === 'conflict')
    blockers.push('Publication years are more than one year apart');

  let confidence = Math.max(0, Math.min(99, Math.round(score)));
  const autoConfirm =
    confidence >= AUTO_CONFIRM_THRESHOLD &&
    (authors === 'strong' || authors === 'first') &&
    (year === 'same' || year === 'adjacent') &&
    blockers.length === 0;
  if (!autoConfirm) confidence = Math.min(confidence, AUTO_CONFIRM_THRESHOLD - 1);
  // Conflicting evidence on an otherwise identical title is still worth a
  // look, so keep it visible at the review threshold.
  if (confidence < REVIEW_THRESHOLD) {
    if (title === 1 && blockers.length) confidence = REVIEW_THRESHOLD;
    else return null;
  }
  reasons.push(...blockers);
  const matchType: MatchType =
    title === 1
      ? 'normalized_title'
      : (authors === 'strong' || authors === 'first') &&
          (year === 'same' || year === 'adjacent')
        ? 'title_author_year'
        : 'title_similarity';
  return { matchType, confidence, autoConfirm, reasons };
}

const AUTHOR_ADJUSTMENT: Record<AuthorAgreement, number> = {
  strong: 0,
  first: -1,
  partial: -6,
  unknown: -8,
  conflict: -30,
};
const YEAR_ADJUSTMENT: Record<YearAgreement, number> = {
  same: 0,
  adjacent: -2,
  unknown: -5,
  conflict: -25,
};
const AUTHOR_REASON: Record<AuthorAgreement, string> = {
  strong: 'Authors match',
  first: 'Same first author',
  partial: 'Some authors in common',
  conflict: 'No authors in common',
  unknown: 'Authors missing on one record',
};
function yearReason(agreement: YearAgreement, a: string | null, b: string | null) {
  if (agreement === 'same') return `Same year (${a})`;
  if (agreement === 'adjacent')
    return `Years differ by one (${a} / ${b}) — usual for online-first vs print`;
  if (agreement === 'conflict') return `Different years (${a} / ${b})`;
  return 'Year missing on one record';
}

const SAME_ABSTRACT = 0.65;
const DIFFERENT_ABSTRACT = 0.15;
/**
 * Compares three-word sequences from the opening of both abstracts. Unrelated
 * papers on one topic share almost none, while copies of one abstract share
 * most of them even when headings or punctuation differ.
 */
function compareAbstracts(a: Prepared, b: Prepared) {
  const left = shingles(a);
  const right = shingles(b);
  if (!left || !right) return 'unknown' as const;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const item of small) if (large.has(item)) shared++;
  const overlap = shared / small.size;
  if (overlap >= SAME_ABSTRACT) return 'same' as const;
  return overlap <= DIFFERENT_ABSTRACT ? ('different' as const) : ('unknown' as const);
}
function shingles(item: Prepared) {
  if (item.abstractWords.length < 25) return null;
  if (!item.shingles) {
    item.shingles = new Set();
    for (let index = 0; index + 2 < item.abstractWords.length; index++)
      item.shingles.add(item.abstractWords.slice(index, index + 3).join(' '));
  }
  return item.shingles;
}
function compareId(a: string | null, b: string | null): IdAgreement {
  if (!a || !b) return 'unknown';
  return a === b ? 'match' : 'conflict';
}
function compareYear(a: number | null, b: number | null): YearAgreement {
  if (a === null || b === null) return 'unknown';
  const gap = Math.abs(a - b);
  return gap === 0 ? 'same' : gap === 1 ? 'adjacent' : 'conflict';
}
function compareAuthors(a: string[], b: string[]): AuthorAgreement {
  if (!a.length || !b.length) return 'unknown';
  const firstMatch = sameSurname(a[0], b[0]);
  const shared = a.filter((name) => b.some((other) => sameSurname(name, other))).length;
  const overlap = shared / Math.min(a.length, b.length);
  if (firstMatch && (overlap >= 0.5 || Math.min(a.length, b.length) === 1))
    return 'strong';
  if (firstMatch) return 'first';
  if (shared > 0) return 'partial';
  return 'conflict';
}
function sameSurname(a: string, b: string) {
  if (a === b) return true;
  // Compound surnames are written differently across databases
  // ("Garcia Lopez" / "Garcia-Lopez" / "Lopez").
  return Math.min(a.length, b.length) >= 4 && (a.includes(b) || b.includes(a));
}

/** Bigram (Dice) similarity, with credit for a dropped subtitle. */
export function titleSimilarity(a: string, b: string) {
  if (a === b) return 1;
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  const subtitleDropped =
    shorter.length >= 30 && longer.startsWith(`${shorter} `) ? 0.92 : 0;
  return Math.max(dice(a, b), subtitleDropped);
}
function dice(left: string, right: string) {
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const pool = new Map<string, number>();
  for (let index = 0; index < right.length - 1; index++) {
    const gram = right.slice(index, index + 2);
    pool.set(gram, (pool.get(gram) ?? 0) + 1);
  }
  let overlap = 0;
  for (let index = 0; index < left.length - 1; index++) {
    const gram = left.slice(index, index + 2);
    const count = pool.get(gram);
    if (count) {
      overlap++;
      pool.set(gram, count - 1);
    }
  }
  return (2 * overlap) / (left.length - 1 + right.length - 1);
}

// ---------------------------------------------------------- normalization

/** Databases write these either as symbols or as words. */
const GREEK: Record<string, string> = {
  α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', κ: 'kappa', μ: 'mu',
};

export function normalizeTitle(value: string | null) {
  return (value ?? '')
    .replace(/<\/?[a-z][^>]*>/gi, ' ')
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+);/gi, ' ')
    .replace(/[αβγδκμ]/gi, (letter) => ` ${GREEK[letter.toLowerCase()]} `)
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    // Keep letters and digits from every script, so non-Latin titles are
    // compared too (they used to normalize to an empty string).
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/(^|\s)(a|an|the)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const GENERIC_TITLE =
  /^(editorial|erratum|errata|correction|corrigendum|letter to editor|letters to editor|conference abstracts?|abstracts?|meeting abstracts?|poster abstracts?|in this issue|table of contents|retraction note|reply|response|commentary|untitled|no title)$/;
const NOTICE =
  /^(erratum|errata|corrigendum|correction|retraction|expression of concern|comment|commentary|reply|response|in reply|author reply|letter|editorial)\b/;
const PROTOCOL = /\b(protocol|rationale and design|study design and rationale)\b/;

function titleIsUsable(title: string) {
  if (GENERIC_TITLE.test(title)) return false;
  // Scripts without Latin letters pack more meaning into fewer characters.
  if (/[^\p{Script=Latin}\d\s]/u.test(title)) return title.length >= 8;
  return title.length >= 20;
}

const NO_AUTHOR =
  /^(anonymous|anon|et al|no authors? listed|no author name available|\[no author name available\])$/i;
const PARTICLES = new Set([
  'van', 'von', 'der', 'den', 'de', 'del', 'della', 'di', 'da', 'dos', 'du',
  'la', 'le', 'el', 'al', 'bin', 'ben', 'ter', 'ten', 'mc',
]);

/** Surname keys for each author, in order. */
export function authorKeys(authors: string | null): string[] {
  if (!authors) return [];
  let parts = authors.split(/\s*;\s*|\n/).filter((part) => part.trim());
  // Scopus CSV: "Smith J., Doe A., Lee K."
  if (parts.length === 1 && /\.,\s/.test(parts[0]))
    parts = parts[0].split(/(?<=\.),\s*/);
  const keys: string[] = [];
  for (const part of parts) {
    const key = surnameKey(part);
    if (key && !keys.includes(key)) keys.push(key);
    if (keys.length >= 40) break;
  }
  return keys;
}
function surnameKey(name: string) {
  const cleaned = name.replace(/\(.*?\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || NO_AUTHOR.test(cleaned)) return null;
  let surname: string;
  if (cleaned.includes(',')) surname = cleaned.split(',')[0];
  else {
    const tokens = cleaned.split(' ');
    const last = tokens[tokens.length - 1].replace(/[-.]/g, '');
    // "Smith JA" / "Smith J.A." put initials last; "John Smith" does not.
    surname =
      tokens.length > 1 && /^\p{Lu}{1,3}$/u.test(last)
        ? tokens.slice(0, -1).join(' ')
        : tokens[tokens.length - 1];
  }
  const words = surname
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\s-]/gu, ' ')
    .split(/[\s-]+/)
    .filter((word) => word && !PARTICLES.has(word));
  const key = words.join('');
  return key.length >= 2 ? key : null;
}

const ROMAN: Record<string, string> = {
  i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9',
};
/** Characters of an abstract that are loaded and compared. */
export const ABSTRACT_OPENING = 800;

function prepare(record: DedupRecord): Prepared {
  const title = normalizeTitle(record.title);
  const year = Number(record.year?.match(/\d{4}/)?.[0]);
  return {
    record,
    title,
    titleUsable: titleIsUsable(title),
    authors: authorKeys(record.authors),
    year: Number.isFinite(year) && year > 0 ? year : null,
    doi: record.doi?.trim().toLowerCase() || null,
    pmid: record.pmid?.trim() || null,
    notice: title.match(NOTICE)?.[1] ?? null,
    protocol: PROTOCOL.test(title),
    words: [...new Set(title.split(' ').filter((word) => word.length >= 3))],
    numbers: (title.match(/\b(\d+|i{1,3}|iv|v|vi{1,3}|ix)\b/g) ?? [])
      .map((item) => ROMAN[item] ?? item)
      .sort()
      .join(' '),
    abstractWords: record.abstract
      ? normalizeTitle(record.abstract.slice(0, ABSTRACT_OPENING))
          .split(' ')
          .slice(0, 80)
      : [],
    shingles: null,
  };
}

/** Higher means more useful to keep (abstract and identifiers matter most). */
export function completeness(record: DedupRecord) {
  return (
    (record.hasAbstract ? 3 : 0) +
    (record.doi ? 2 : 0) +
    (record.pmid ? 2 : 0) +
    (record.title ? 1 : 0) +
    (record.authors ? 1 : 0) +
    (record.year ? 1 : 0) +
    (record.journal ? 1 : 0)
  );
}

// ------------------------------------------------------------- candidates

type Edge = { a: number; b: number; assessment: PairAssessment };

/** Title words used per record; the rarest ones identify an article best. */
const RARE_WORDS = 4;
/** Blocks larger than this are too unspecific to be worth comparing. */
const MAX_BLOCK = 250;

/**
 * Compares each record only with plausible candidates instead of the whole
 * library. Rare title words find copies even when the first words, the
 * subtitle or the spelling differ.
 */
function findCandidatePairs(
  items: Prepared[],
  wanted: (a: number, b: number) => boolean,
): Edge[] {
  const frequency = new Map<string, number>();
  for (const item of items)
    for (const word of item.words)
      frequency.set(word, (frequency.get(word) ?? 0) + 1);

  const blocks = new Map<string, number[]>();
  const edges: Edge[] = [];
  const comparedWith = new Int32Array(items.length).fill(-1);
  items.forEach((item, index) => {
    for (const key of blockKeys(item, frequency)) {
      const block = blocks.get(key);
      const strong = /^(doi|pmid|title|abstract):/.test(key);
      if (!block) {
        blocks.set(key, [index]);
        continue;
      }
      if (block.length <= MAX_BLOCK)
        for (const other of block) {
          if (comparedWith[other] === index) continue;
          comparedWith[other] = index;
          if (!wanted(other, index)) continue;
          if (!strong && !worthScoring(items[other], item)) continue;
          const assessment = scorePrepared(items[other], item);
          if (assessment) edges.push({ a: other, b: index, assessment });
        }
      block.push(index);
    }
  });
  return edges;
}

function blockKeys(item: Prepared, frequency: Map<string, number>) {
  const keys: string[] = [];
  if (item.doi) keys.push(`doi:${item.doi}`);
  if (item.pmid) keys.push(`pmid:${item.pmid}`);
  // Identifier and abstract keys come first: those pairs are always scored.
  if (item.abstractWords.length >= 25) {
    // Two openings, because some databases drop the "Background" heading.
    keys.push(`abstract:${item.abstractWords.slice(4, 10).join(' ')}`);
    keys.push(`abstract:${item.abstractWords.slice(5, 11).join(' ')}`);
  }
  if (item.titleUsable) {
    keys.push(`title:${item.title}`);
    // Covers scripts written without spaces between words.
    if (item.words.length < 4) keys.push(`start:${item.title.slice(0, 8)}`);
    const shared = item.words
      .filter((word) => (frequency.get(word) ?? 0) > 1)
      .sort((x, y) => frequency.get(x)! - frequency.get(y)! || (x < y ? -1 : 1));
    for (const word of shared.slice(0, RARE_WORDS)) keys.push(`word:${word}`);
  }
  if (item.authors[0] && item.year !== null) {
    keys.push(`author:${item.authors[0]}|${item.year}`);
    keys.push(`author:${item.authors[0]}|${item.year + 1}`);
  }
  return keys;
}

/** Cheap check that skips the slower title comparison for unrelated titles. */
function worthScoring(a: Prepared, b: Prepared) {
  if (a.words.length < 4 || b.words.length < 4) return true;
  const needed = 0.4 * Math.min(a.words.length, b.words.length);
  let shared = 0;
  for (const word of a.words)
    if (b.words.includes(word) && ++shared >= needed) return true;
  // Same first author and abstract under a reworded title.
  return a.authors[0] !== undefined && a.authors[0] === b.authors[0] &&
    compareAbstracts(a, b) === 'same';
}

// ---------------------------------------------------------------- grouping

export function pairKey(a: string, b: string) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * Decides duplicate pairs that involve at least one `incoming` record.
 *
 * - `confirmed` pairs are existing removals. The removed copies still take
 *   part as evidence, so a match to a removed copy leads to the kept record.
 * - The kept record of a group is the one with screening work (`locked`),
 *   otherwise the most complete one, otherwise the earliest.
 * - Two groups are never merged automatically when both have locked records,
 *   or when any of their records have different DOIs or PMIDs. The researcher
 *   gets a suggestion instead.
 * - `forbidden` pair keys (researcher said "keep both") are never re-paired,
 *   and `known` pair keys already exist and are not repeated.
 */
export function planDuplicates({
  library,
  incoming,
  locked = new Set(),
  forbidden = new Set(),
  known = new Set(),
  confirmed = [],
}: {
  library: DedupRecord[];
  incoming: DedupRecord[];
  locked?: Set<string>;
  forbidden?: Set<string>;
  known?: Set<string>;
  confirmed?: { keepId: string; removeId: string }[];
}): PlannedPair[] {
  const items = [...library, ...incoming].map(prepare);
  const id = (index: number) => items[index].record.id;
  const indexOf = new Map(items.map((item, index) => [item.record.id, index]));
  const groups = items.map((_, index) => [index]);
  const groupOf = items.map((_, index) => index);
  const alreadyRemoved = new Set<number>();
  const merge = (a: number, b: number) => {
    const [target, source] = [groupOf[a], groupOf[b]];
    if (target === source) return;
    for (const member of groups[source]) groupOf[member] = target;
    groups[target].push(...groups[source]);
    groups[source] = [];
  };
  const some = (a: number, b: number, test: (x: number, y: number) => boolean) =>
    groups[groupOf[a]].some((x) => groups[groupOf[b]].some((y) => test(x, y)));
  const isForbidden = (x: number, y: number) => forbidden.has(pairKey(id(x), id(y)));

  for (const pair of confirmed) {
    const keep = indexOf.get(pair.keepId);
    const remove = indexOf.get(pair.removeId);
    if (remove !== undefined) alreadyRemoved.add(remove);
    if (keep !== undefined && remove !== undefined) merge(keep, remove);
  }

  const edges = findCandidatePairs(
    items,
    (a, b) => Math.max(a, b) >= library.length && !isForbidden(a, b),
  ).sort(
    (x, y) =>
      Number(y.assessment.autoConfirm) - Number(x.assessment.autoConfirm) ||
      y.assessment.confidence - x.assessment.confidence ||
      x.b - y.b ||
      x.a - y.a,
  );

  // Certain matches form the groups; anything that blocks a merge is kept as
  // an open question.
  const certain = new Map<number, Edge>();
  const open: (Edge & { note?: string })[] = [];
  for (const edge of edges) {
    const { a, b } = edge;
    if (!edge.assessment.autoConfirm) {
      open.push(edge);
      continue;
    }
    if (groupOf[a] !== groupOf[b]) {
      const isLocked = (index: number) => locked.has(id(index));
      const hasLocked = (index: number) => groups[groupOf[index]].some(isLocked);
      if (hasLocked(a) && hasLocked(b)) {
        open.push({ ...edge, note: 'Both records already have screening work or their own duplicates, so you decide which to keep' });
        continue;
      }
      if (some(a, b, (x, y) => isForbidden(x, y) || differentIds(items[x], items[y]))) {
        open.push({ ...edge, note: 'Not removed automatically because copies in this group have different DOIs or PubMed IDs' });
        continue;
      }
      merge(a, b);
    }
    if (!certain.has(a)) certain.set(a, edge);
    if (!certain.has(b)) certain.set(b, edge);
  }

  const keeperOf = new Map<number, number>();
  const pairs: PlannedPair[] = [];
  groups.forEach((members, group) => {
    const eligible = members
      .filter((member) => !alreadyRemoved.has(member))
      .sort((x, y) => x - y);
    if (!eligible.length) return;
    const rank = (index: number) =>
      (locked.has(id(index)) ? 1000 : 0) + completeness(items[index].record);
    const keeper = eligible.reduce((best, next) => (rank(next) > rank(best) ? next : best));
    keeperOf.set(group, keeper);
    for (const member of eligible) {
      if (member === keeper) continue;
      const direct = scorePrepared(items[keeper], items[member]);
      const viaCopy = !direct?.autoConfirm;
      const assessment = viaCopy ? certain.get(member)!.assessment : direct;
      const reasons = viaCopy
        ? [VIA_COPY, ...(direct?.reasons ?? [])]
        : [...assessment.reasons];
      if (locked.has(id(keeper)))
        reasons.push('Kept the record that already has screening work or duplicates');
      else if (completeness(items[keeper].record) > completeness(items[member].record))
        reasons.push('Kept the more complete record');
      pairs.push({
        keepId: id(keeper),
        removeId: id(member),
        matchType: assessment.matchType,
        confidence: assessment.confidence,
        status: 'confirmed_duplicate',
        reasons,
      });
    }
  });

  // One suggestion per pair of groups, shown between their kept records.
  const asked = new Set<string>();
  open.sort((x, y) => y.assessment.confidence - x.assessment.confidence);
  for (const edge of open) {
    const left = keeperOf.get(groupOf[edge.a]);
    const right = keeperOf.get(groupOf[edge.b]);
    if (left === undefined || right === undefined || left === right) continue;
    const key = pairKey(id(left), id(right));
    if (asked.has(key) || known.has(key)) continue;
    asked.add(key);
    if (some(edge.a, edge.b, isForbidden)) continue;
    const rank = (index: number) =>
      (locked.has(id(index)) ? 1000 : 0) + completeness(items[index].record);
    const [earlier, later] = left < right ? [left, right] : [right, left];
    const keep = rank(later) > rank(earlier) ? later : earlier;
    // Explain the two records on screen, not the copies that link them.
    const shown = pairKey(id(edge.a), id(edge.b)) === key;
    const direct = shown ? edge.assessment : scorePrepared(items[left], items[right]);
    const reasons = shown ? [...edge.assessment.reasons] : [VIA_COPY, ...(direct?.reasons ?? [])];
    if (edge.note) reasons.push(edge.note);
    pairs.push({
      keepId: id(keep),
      removeId: id(keep === left ? right : left),
      matchType: (direct ?? edge.assessment).matchType,
      confidence: Math.min(edge.assessment.confidence, AUTO_CONFIRM_THRESHOLD - 1),
      status: 'suggested',
      reasons,
    });
  }
  return pairs;
}

const VIA_COPY = 'Both match another copy of the same article';

function differentIds(a: Prepared, b: Prepared) {
  return compareId(a.doi, b.doi) === 'conflict' || compareId(a.pmid, b.pmid) === 'conflict';
}
