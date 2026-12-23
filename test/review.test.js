import test from 'node:test';
import assert from 'node:assert/strict';
import { winPct, showScore, judge, gameAccuracy, lineGain, splitPgn, setupProblem } from '../js/review.js';

test('winning chances', () => {
  assert.equal(winPct({ cp: 0 }), 50);
  assert.equal(winPct({ mate: -3 }), 0);
  assert.ok(Math.abs(winPct({ cp: 100 }) - 59.1) < .1);
});
test('scores are shown from White’s side', () => {
  assert.equal(showScore({ cp: -132 }), '−1.32');
  assert.equal(showScore({ mate: -2 }), '−M2');
});
test('labels', () => {
  const ev = (cp, pv = []) => ({ pvs: [{ cp, pv }] });
  assert.equal(judge(ev(0, ['e2e4']), ev(0), 'e2e4', true, 20).label, 'best');
  assert.equal(judge(ev(0), ev(-300), 'a2a3', true, 20).label, 'blunder');
  assert.equal(judge(ev(0), ev(-300), 'a7a6', false, 20).label, 'excellent');
  assert.equal(judge(ev(0), ev(-300), 'a2a3', true, 1).label, 'forced');
});
test('accuracy is higher for the side that errs less', () => {
  const a = gameAccuracy([50, 50, 60, 60, 75, 75, 90]);
  assert.ok(a.w > 95 && a.b < 70);
});
test('material along a line', () => {
  assert.equal(lineGain('4k3/8/8/3q4/8/8/8/3RK3 w - - 0 1', ['d1d5', 'e8e7', 'd5d1']), 9);
});
test('files with several games', () => {
  assert.equal(splitPgn('[Event "a"]\n\n1. e4 *\n\n[Event "b"]\n\n1. d4 *\n').length, 2);
});
test('impossible positions are named', () => {
  assert.match(setupProblem('4k3/8/8/8/8/8/4Q3/4K3 w - - 0 1'), /Black is in check/);
  assert.equal(setupProblem('4k3/8/8/8/8/8/4Q3/4K3 b - - 0 1'), '');
});
