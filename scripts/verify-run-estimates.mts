import assert from 'node:assert/strict';
import {
  estimateRun,
  FIVE_PAPER_BENCHMARK,
  formatRunDuration,
  PLANNING_SECONDS_PER_ITEM,
} from '../lib/run-estimates.ts';

const planning = estimateRun(
  { secondsPerItem: PLANNING_SECONDS_PER_ITEM.titleAbstract, timeSamples: 0 },
  2000,
);
assert.equal(planning.seconds, 10_800);
assert.equal(formatRunDuration(planning.seconds), '~3 h');
assert.equal(formatRunDuration(0), '—');

const observed = estimateRun({ secondsPerItem: 30, timeSamples: 12 }, 10);
assert.equal(observed.seconds, 300);

const benchmark = { ...FIVE_PAPER_BENCHMARK.extraction, timeSamples: 5 };
const sixColumns = estimateRun(benchmark, 5, 6);
const twelveColumns = estimateRun(benchmark, 5, 12);
assert.equal(sixColumns.seconds, Math.ceil(5 * 12.5651212164));
assert.equal(twelveColumns.seconds, Math.ceil(5 * (12.5651212164 + 6 * 1.5558)));

console.log('Run estimate calculations passed.');
