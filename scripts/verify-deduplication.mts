import assert from 'node:assert/strict';
import {
  assessPair,
  authorKeys,
  normalizeTitle,
  pairKey,
  planDuplicates,
  type DedupRecord,
} from '../lib/deduplication.ts';
import { countSources, detectRecordSource } from '../lib/record-source.ts';
import {
  diagnoseReferenceFile,
  normalizeDoi,
  parseReferenceFile,
  pmidOf,
  reparseIdentifiers,
} from '../lib/reference-parser.ts';

// ---------------------------------------------------------------- parsing

// Accession numbers from Scopus and Web of Science must not become PMIDs.
// They used to be truncated to their first 10 digits, so neighbouring
// articles in the same journal issue shared a "PMID" and scored 100%.
const ris = parseReferenceFile(
  'scopus.ris',
  `TY  - JOUR
TI  - Exercise therapy for chronic low back pain in adults
AU  - Smith, J.
PY  - 2021
AN  - 2-s2.0-85123456789
DB  - Scopus
DO  - N/A
UR  - https://www.scopus.com/inward/record.uri?eid=2-s2.0-85123456789
ER  -
TY  - JOUR
TI  - Dietary sodium and blood pressure in older women
AU  - Doe, A.
PY  - 2021
AN  - 2-s2.0-85123456781
DB  - Scopus
ER  -
TY  - JOUR
TI  - A cohort of something interesting enough
AN  - WOS:000845123400001
ER  -
TY  - JOUR
TI  - Medline record with accession number
AN  - 34567890
DB  - MEDLINE
UR  - https://doi.org/10.1000%2Fabc.123
ER  -
`,
);
assert.equal(ris[0].pmid, null);
assert.equal(ris[1].pmid, null);
assert.equal(ris[2].pmid, null);
assert.equal(ris[3].pmid, '34567890');
// "N/A" is not a DOI (it used to be stored as one and matched every other "n/a").
assert.equal(ris[0].doi, null);
assert.equal(ris[3].doi, '10.1000/abc.123');
assert.equal(pmidOf('PMID: 12345678'), '12345678');
assert.equal(pmidOf('2-s2.0-85123456789'), null);
assert.equal(normalizeDoi('-'), null);
assert.equal(normalizeDoi('https://doi.org/10.1016/S0140-6736(20)30183-5.'), '10.1016/s0140-6736(20)30183-5');
// SICI DOIs used to be cut at "<", leaving a prefix shared by a whole issue.
assert.equal(
  normalizeDoi('10.1002/(SICI)1097-0258(19980430)17:8<857::AID-SIM777>3.0.CO;2-E'),
  '10.1002/(sici)1097-0258(19980430)17:8<857::aid-sim777>3.0.co;2-e',
);
assert.equal(normalizeDoi('(doi:10.1000/xyz)'), '10.1000/xyz');
assert.equal(
  normalizeDoi('https://onlinelibrary.wiley.com/doi/10.1111/jan.12345/full'),
  '10.1111/jan.12345',
);
assert.deepEqual(
  reparseIdentifiers('TY  - JOUR\nTI  - X\nAN  - WOS:000845123400001\nDO  - 10.1000/ABC'),
  { doi: '10.1000/abc', pmid: null },
);
assert.deepEqual(
  reparseIdentifiers(JSON.stringify({ title: 'X', doi: 'https://doi.org/10.5555/q', 'pubmed id': '123456' })),
  { doi: '10.5555/q', pmid: '123456' },
);

// ----------------------------------------------------------- normalizing

assert.deepEqual(authorKeys('Smith, John; Doe, A.'), ['smith', 'doe']);
assert.deepEqual(authorKeys('Smith J; Doe A'), ['smith', 'doe']);
assert.deepEqual(authorKeys('Smith J., Doe A., Lee K.'), ['smith', 'doe', 'lee']);
assert.deepEqual(authorKeys('van der Berg JA'), ['berg']);
assert.deepEqual(authorKeys('García-López, M.'), ['garcialopez']);
assert.deepEqual(authorKeys('[No author name available]'), []);
assert.equal(normalizeTitle('<i>The</i> Effect of Café-Based Care.'), 'effect of cafe based care');
assert.equal(normalizeTitle('تأثیر ورزش بر افسردگی در سالمندان'), 'تاثیر ورزش بر افسردگی در سالمندان');

// --------------------------------------------------------------- scoring

let next = 0;
const ref = (fields: Partial<DedupRecord>): DedupRecord => ({
  id: `r${++next}`,
  title: null,
  authors: null,
  year: null,
  doi: null,
  pmid: null,
  ...fields,
});
const title = 'Effect of supervised exercise on depressive symptoms in older adults';
const base = { title, authors: 'Smith, John; Doe, Anna', year: '2021' };

// Same DOI and same title: certain.
let result = assessPair(ref({ ...base, doi: '10.1/a' }), ref({ ...base, doi: '10.1/a' }));
assert.equal(result?.confidence, 100);
assert.equal(result?.autoConfirm, true);

// Same DOI but clearly different studies: never removed automatically.
result = assessPair(
  ref({ ...base, doi: '10.1/a' }),
  ref({ title: 'Dietary sodium and blood pressure in women', authors: 'Lee K', year: '2019', doi: '10.1/a' }),
);
assert.equal(result?.autoConfirm, false);
assert.ok(result!.confidence < 95 && result!.confidence >= 70);

// Identical title, different authors: shown for review, not removed.
result = assessPair(ref(base), ref({ ...base, authors: 'Brown, K; White, P' }));
assert.equal(result?.autoConfirm, false);
assert.equal(result?.confidence, 70);

// Identical title, same authors, online-first vs print year: removed.
result = assessPair(ref(base), ref({ ...base, authors: 'Smith J; Doe A', year: '2022' }));
assert.equal(result?.autoConfirm, true);
assert.equal(result?.matchType, 'normalized_title');

// Identical title, authors missing on one side: review only.
result = assessPair(ref(base), ref({ title, year: '2021' }));
assert.equal(result?.autoConfirm, false);

// Erratum repeating the original title: not a duplicate.
assert.equal(assessPair(ref(base), ref({ ...base, title: `Erratum: ${title}` })), null);

// Protocol vs results paper: never removed automatically.
result = assessPair(ref(base), ref({ ...base, title: `${title}: study protocol` }));
assert.ok(!result || !result.autoConfirm);

// Different DOIs (e.g. preprint vs article): review only.
result = assessPair(ref({ ...base, doi: '10.1101/2020.1' }), ref({ ...base, doi: '10.1/a' }));
assert.equal(result?.autoConfirm, false);
assert.ok(result!.confidence <= 94);

// Non-Latin titles are compared (they used to be ignored).
result = assessPair(
  ref({ title: 'تأثیر ورزش بر افسردگی در سالمندان', authors: 'Ahmadi, Ali', year: '2020' }),
  ref({ title: 'تاثیر ورزش بر افسردگی در سالمندان', authors: 'Ahmadi A', year: '2020' }),
);
assert.equal(result?.autoConfirm, true);

// Similar but different titles with different years: no match.
assert.equal(
  assessPair(ref(base), ref({ ...base, title: 'Effect of supervised exercise on anxiety symptoms in young adults', year: '2015' })),
  null,
);

// -------------------------------------------------------------- planning

// The more complete record is kept, whichever was imported first.
const sparse = ref({ ...base });
const rich = ref({ ...base, doi: '10.1/x', hasAbstract: true, journal: 'J' });
let plan = planDuplicates({ library: [sparse], incoming: [rich] });
assert.equal(plan.length, 1);
assert.equal(plan[0].status, 'confirmed_duplicate');
assert.equal(plan[0].keepId, rich.id);
assert.equal(plan[0].removeId, sparse.id);

// A record with screening work is always kept.
plan = planDuplicates({ library: [sparse], incoming: [rich], locked: new Set([sparse.id]) });
assert.equal(plan[0].keepId, sparse.id);

// When both records have screening work, the researcher decides.
plan = planDuplicates({ library: [sparse], incoming: [rich], locked: new Set([sparse.id, rich.id]) });
assert.equal(plan[0].status, 'suggested');

// A "keep both" decision is never re-paired on re-check.
plan = planDuplicates({ library: [], incoming: [sparse, rich], forbidden: new Set([pairKey(sparse.id, rich.id)]) });
assert.equal(plan.length, 0);

// Three copies collapse onto one kept record.
const copies = [ref(base), ref({ ...base, hasAbstract: true }), ref(base)];
plan = planDuplicates({ library: [], incoming: copies });
assert.equal(plan.length, 2);
assert.ok(plan.every((pair) => pair.keepId === copies[1].id));

// A removed copy still links new records to the kept record of its group.
const kept = ref({ ...base, title: `[${title}]`, doi: '10.1000/a', hasAbstract: true });
const gone = ref({ ...base, doi: '10.1000/b' });
const again = ref({ ...base, doi: '10.1000/b' });
plan = planDuplicates({
  library: [kept, gone],
  incoming: [again],
  locked: new Set([kept.id]),
  confirmed: [{ keepId: kept.id, removeId: gone.id }],
});
assert.deepEqual(plan.map((pair) => [pair.keepId, pair.removeId, pair.status]), [[kept.id, again.id, 'suggested']]);
assert.ok(!plan[0].reasons.includes('Same DOI'));

// A record without identifiers must not chain two different articles together.
const one = ref({ ...base, doi: '10.1000/one' });
const two = ref({ ...base, doi: '10.1000/two' });
const bare = ref(base);
plan = planDuplicates({ library: [], incoming: [one, two, bare] });
assert.equal(plan.filter((pair) => pair.status === 'confirmed_duplicate').length, 1);
assert.equal(plan.filter((pair) => pair.status === 'suggested').length, 1);

// Same abstract under a translated title: shown to the researcher.
const abstract = 'Background: depression is common in later life and many older adults do not receive treatment. We tested whether supervised group exercise three times a week reduced depressive symptoms compared with usual care in twelve nursing homes over six months of follow up.';
result = assessPair(
  ref({ ...base, abstract }),
  ref({ title: 'Efecto del ejercicio supervisado sobre los síntomas depresivos en mayores', authors: 'Smith J', year: '2021', abstract: abstract.toUpperCase().replace('BACKGROUND: ', '') }),
);
assert.equal(result?.matchType, 'abstract');
assert.equal(result?.autoConfirm, false);

// Parts of a series are not removed automatically.
result = assessPair(ref({ ...base, title: `${title}: part I` }), ref({ ...base, title: `${title}: part II` }));
assert.ok(!result || !result.autoConfirm);

// Different opening words and a typo are still found.
plan = planDuplicates({
  library: [ref(base)],
  incoming: [ref({ ...base, title: 'The efect of supervised exercise on depressive symptoms in older adults' })],
});
assert.equal(plan.length, 1);

// --------------------------------------------------------------- sources

const source = (lines: string, file = 'export.ris') => detectRecordSource(`TY  - JOUR\n${lines}`, file);
assert.equal(source('AN  - WOS:001451573000001'), 'Web of Science');
assert.equal(source('AN  - 27856128\nDP  - NLM'), 'PubMed');
assert.equal(source('N1  - EID: 2-s2.0-105029517574'), 'Scopus');
assert.equal(source('UR  - https://www.scopus.com/pages/publications/1'), 'Scopus');
assert.equal(source('AN  - L2012345678'), 'Embase');
assert.equal(source('AN  - CN-01234567'), 'Cochrane Library');
assert.equal(source('DB  - CINAHL Complete\nDP  - EBSCOhost'), 'CINAHL');
assert.equal(source('DB  - Ovid MEDLINE(R)'), 'MEDLINE');
assert.equal(detectRecordSource('PMID- 123\nTI  - X', 'a.txt'), 'PubMed');
assert.equal(detectRecordSource(JSON.stringify({ title: 'X', eid: '2-s2.0-1', source: 'Scopus' }), 'a.csv'), 'Scopus');
// Words in the abstract say nothing about where the record came from.
assert.equal(source('AB  - We searched PubMed, Scopus, Embase and Web of Science.'), 'Unknown');
assert.equal(source('TI  - X', 'Scopus.ris'), 'Scopus');
const mixed = parseReferenceFile(
  'library.txt',
  'TY  - JOUR\nTI  - One\nAN  - 27856128\nDP  - NLM\nER  - \nTY  - JOUR\nTI  - Two\nAN  - WOS:001451573000001\nER  - \n',
);
assert.equal(mixed[0].pmid, '27856128');
assert.equal(mixed[1].pmid, null);
assert.equal(diagnoseReferenceFile('library.txt', mixed).sourceDatabase, 'Mixed');
assert.deepEqual(countSources(['Scopus', 'PubMed', 'Scopus'])[0], { source: 'Scopus', count: 2 });

console.log('Deduplication checks passed.');
