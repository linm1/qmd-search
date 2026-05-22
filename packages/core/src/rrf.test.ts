import assert from 'node:assert/strict';
import test from 'node:test';

import { rrf } from './rrf';

test('rrf accumulates reciprocal ranks across ranked lists', () => {
  const scores = rrf([
    ['alpha', 'beta', 'gamma'],
    ['beta', 'alpha'],
  ]);

  const alphaScore = scores.get('alpha') ?? 0;
  const betaScore = scores.get('beta') ?? 0;
  const gammaScore = scores.get('gamma') ?? 0;

  assert.ok(Math.abs(alphaScore - (1 / 61 + 1 / 62)) < 1e-12);
  assert.ok(Math.abs(betaScore - (1 / 62 + 1 / 61)) < 1e-12);
  assert.ok(Math.abs(gammaScore - (1 / 63)) < 1e-12);
});