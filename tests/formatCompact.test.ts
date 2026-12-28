import assert from 'node:assert/strict';
import test from 'node:test';
import { formatCompactMetric } from '../src/shared/formatCompact.ts';

test('compact metrics use K, M and B while preserving the surrounding text', () => {
  assert.equal(formatCompactMetric('784.340/h'), '784,3K/h');
  assert.equal(formatCompactMetric('1.000.000/h'), '1M/h');
  assert.equal(formatCompactMetric('1.000.000.000/h'), '1B/h');
  assert.equal(formatCompactMetric('XP 10,8 mi / 17,3 mi'), 'XP 10,8M / 17,3M');
});

test('compact metrics keep small values and return a placeholder for missing data', () => {
  assert.equal(formatCompactMetric('860/h'), '860/h');
  assert.equal(formatCompactMetric(undefined), '—');
});
