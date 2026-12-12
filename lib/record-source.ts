/**
 * Works out which bibliographic database a single imported record came from.
 *
 * The answer is read from that record's own provenance fields (database tag,
 * accession number, notes, links), never from its title or abstract, so a
 * library merged in EndNote or Zotero keeps a correct source for every record.
 * The file name is only a fallback for records that carry no evidence.
 */

export const UNKNOWN_SOURCE = 'Unknown';
export const MIXED_SOURCE = 'Mixed';

const DATABASE_NAMES: [RegExp, string][] = [
  [/\bscopus\b/i, 'Scopus'],
  [/\bembase\b/i, 'Embase'],
  [/\bcochrane\b|^central$/i, 'Cochrane Library'],
  [/\bcinahl\b/i, 'CINAHL'],
  [/\bpsyc\s?(info|articles|extra)\b/i, 'PsycINFO'],
  [/\bweb of (science|knowledge)\b|^wos\b/i, 'Web of Science'],
  [/\bpubmed\b|^nlm$|\bnational library of medicine\b/i, 'PubMed'],
  [/\bmedline\b/i, 'MEDLINE'],
  [/\bieee\b/i, 'IEEE Xplore'],
  [/\bsportdiscus\b/i, 'SPORTDiscus'],
  [/\blilacs\b/i, 'LILACS'],
  [/\bscielo\b/i, 'SciELO'],
  [/\beric\b/i, 'ERIC'],
  [/\bpedro\b/i, 'PEDro'],
  [/\bgoogle scholar\b/i, 'Google Scholar'],
  [/\bclinicaltrials\.gov\b/i, 'ClinicalTrials.gov'],
  [/\bsciencedirect\b/i, 'ScienceDirect'],
  [/\bproquest\b/i, 'ProQuest'],
];
const LINKS: [RegExp, string][] = [
  [/scopus\.com/i, 'Scopus'],
  [/embase\.com/i, 'Embase'],
  [/webofscience\.com|webofknowledge\.com/i, 'Web of Science'],
  [/cochranelibrary\.com/i, 'Cochrane Library'],
  [/ieeexplore\.ieee\.org/i, 'IEEE Xplore'],
  [/clinicaltrials\.gov/i, 'ClinicalTrials.gov'],
  [/pubmed\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pubmed/i, 'PubMed'],
  [/sciencedirect\.com/i, 'ScienceDirect'],
  [/ovidsp.*[?&]d=emed/i, 'Embase'],
  [/ovidsp.*[?&]d=(med|prem|ovft)/i, 'MEDLINE'],
  [/ebscohost.*db=(cin|c8h|ccm|rzh)/i, 'CINAHL'],
];

const lookup = (rules: [RegExp, string][], values: string[]) => {
  for (const value of values)
    for (const [pattern, name] of rules) if (pattern.test(value)) return name;
  return null;
};

function fromAccession(values: string[]) {
  for (const raw of values) {
    const value = raw.trim();
    if (/^WOS:/i.test(value)) return 'Web of Science';
    if (/^MEDLINE:/i.test(value)) return 'MEDLINE';
    if (/^2-s2\.0-\d+/i.test(value)) return 'Scopus';
    if (/^CN-\d{6,}/i.test(value)) return 'Cochrane Library';
    if (/^L\d{8,12}$/i.test(value)) return 'Embase';
    if (/^\d{4}-\d{5}-\d{3}$/.test(value)) return 'PsycINFO';
    if (/^NCT\d{8}$/i.test(value)) return 'ClinicalTrials.gov';
  }
  return null;
}

function fromTaggedRecord(raw: string) {
  const tags = new Map<string, string[]>();
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^([A-Z][A-Z0-9]{1,3})\s*-\s?(.*)$/);
    if (!match || !match[2].trim()) continue;
    const list = tags.get(match[1]) ?? [];
    list.push(match[2].trim());
    tags.set(match[1], list);
  }
  const get = (...names: string[]) => names.flatMap((name) => tags.get(name) ?? []);
  if (tags.has('PMID')) return 'PubMed';
  const notes = get('N1', 'M1', 'M2');
  return (
    lookup(DATABASE_NAMES, get('DB')) ??
    fromAccession(get('AN', 'UT')) ??
    (notes.some((note) => /\b2-s2\.0-\d+/i.test(note)) ? 'Scopus' : null) ??
    (notes.some((note) => /^export date:/i.test(note)) ? 'Scopus' : null) ??
    lookup(DATABASE_NAMES, get('DP')) ??
    lookup(LINKS, get('UR', 'L1', 'L2', 'LK'))
  );
}

function fromCsvRow(row: Record<string, unknown>) {
  const cell = (...names: string[]) =>
    names.flatMap((name) => {
      const value = row[name];
      return typeof value === 'string' && value.trim() ? [value.trim()] : [];
    });
  const explicit = cell('database', 'source database', 'db', 'database name', 'database provider');
  return (
    lookup(DATABASE_NAMES, explicit) ??
    fromAccession([
      ...cell('eid', 'ut (unique wos id)', 'ut (unique id)', 'unique wos id', 'accession number'),
      ...cell('embase accession id', 'cochrane id', 'id'),
    ]) ??
    ('embase accession id' in row || 'pui' in row ? 'Embase' : null) ??
    ('ieee terms' in row ? 'IEEE Xplore' : null) ??
    // PubMed's own CSV export always has these three columns.
    ('pmid' in row && 'nihms id' in row && 'create date' in row ? 'PubMed' : null) ??
    // Scopus CSV exports name the database in the "Source" column.
    lookup(DATABASE_NAMES, cell('source')) ??
    lookup(LINKS, cell('link', 'url', 'pdf link'))
  );
}

/** Source named by the file itself, e.g. "Scopus.ris" or "18381309.nbib". */
export function sourceFromFileName(fileName: string) {
  const name = fileName.toLowerCase();
  if (name.endsWith('.nbib')) return 'PubMed';
  const words = name.replace(/\.[a-z0-9]+$/, '').replace(/[_\-.]+/g, ' ');
  return lookup(DATABASE_NAMES, [words]) ?? (/\bwos\b/.test(words) ? 'Web of Science' : null);
}

export function detectRecordSource(rawSource: string, fileName = ''): string {
  const raw = rawSource.trim();
  let source: string | null = null;
  if (raw.startsWith('{')) {
    try {
      source = fromCsvRow(JSON.parse(raw) as Record<string, unknown>);
    } catch {
      source = null;
    }
  } else source = fromTaggedRecord(raw);
  return source ?? sourceFromFileName(fileName) ?? UNKNOWN_SOURCE;
}

export type SourceCount = { source: string; count: number };

export function countSources(sources: string[]): SourceCount[] {
  const counts = new Map<string, number>();
  for (const source of sources) counts.set(source, (counts.get(source) ?? 0) + 1);
  return [...counts]
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count || a.source.localeCompare(b.source));
}

/** One label for a whole file: its only source, or "Mixed". */
export function fileSource(counts: SourceCount[]) {
  if (!counts.length) return UNKNOWN_SOURCE;
  return counts.length === 1 ? counts[0].source : MIXED_SOURCE;
}
