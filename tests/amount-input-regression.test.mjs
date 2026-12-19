import test from 'node:test';
import assert from 'node:assert/strict';
import { amountLimitError, ungroupAmount } from '../src/lib/amount-limit.mjs';

test('invalid amounts are preserved and rejected rather than transformed', () => {
  for (const raw of ['-3.50', '−1.00', '1.999', '12.3456', '1,23', '1..00', '1234567890123456789']) {
    assert.equal(ungroupAmount(raw), raw);
    assert.ok(amountLimitError(raw, '0.01', '10000'), `${raw} must be invalid`);
  }
  assert.match(amountLimitError('-3.50'), /Negative/);
  assert.match(amountLimitError('1.999'), /two decimal/);
  assert.equal(ungroupAmount('1,234.56'), '1234.56');
  assert.equal(amountLimitError('1234.56', '0.01', '2000'), '');
});
