import test from 'node:test';
import assert from 'node:assert/strict';
import { winPct, showScore, judge, gameAccuracy, lineGain, splitPgn, setupProblem, isSacrifice } from '../js/review.js';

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
  const ev = (...l) => ({ pvs: l.map(([cp, m]) => ({ cp, pv: m ? [m] : [] })) });
  const label = (before, after, uci, white = true, facts = {}) => judge(before, ev([after]), uci, white, { legal: 20, ...facts }).label;
  assert.equal(label(ev([0, 'e2e4'], [-10, 'd2d4']), 0, 'e2e4'), 'best');
  assert.equal(label(ev([0, 'e2e4'], [-300, 'd2d4']), 0, 'e2e4'), 'great');
  assert.equal(label(ev([0, 'e2e4'], [-300, 'd2d4']), 0, 'e2e4', true, { recapture: true }), 'best');
  assert.equal(label(ev([200, 'e2e4'], [150, 'd2d4']), 200, 'e2e4', true, { sacrifice: () => true }), 'brilliant');
  assert.equal(label(ev([-400, 'e2e4'], [-420, 'd2d4']), -400, 'e2e4', true, { sacrifice: () => true }), 'best');
  assert.equal(label(ev([0, 'e2e4']), -300, 'a2a3'), 'blunder');
  assert.equal(label(ev([400, 'e2e4']), 20, 'a2a3', true, { slip: true }), 'miss');
  assert.equal(label(ev([0, 'e7e5']), -300, 'a7a6', false), 'excellent');
  assert.equal(label(ev([0]), -300, 'a2a3', true, { legal: 1 }), 'forced');
  assert.equal(label(ev([30, 'e2e4']), 0, 'c2c4', true, { book: true }), 'book');
});
test('sacrifices', () => {
  // Morphy's 16. Qb8+ gives up the queen; 10. Nxb5 a knight for a pawn
  assert.equal(isSacrifice('4kb1r/p2n1ppp/4q3/4p1B1/4P3/1Q6/PPP2PPP/2KR4 w k - 0 16', 'b3b8'), true);
  assert.equal(isSacrifice('rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10', 'c3b5'), true);
  assert.equal(isSacrifice('rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2', 'e4d5'), false); // trade
  assert.equal(isSacrifice('4k3/8/8/3q4/8/8/8/3QK3 w - - 0 1', 'd1d5'), false);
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
