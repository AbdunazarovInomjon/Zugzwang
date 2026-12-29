import test from 'node:test';
import assert from 'node:assert/strict';
import { fromLichess, fromGames } from '../js/puzzles.js';
import { expected, targetRating, updateRating } from '../js/rating.js';
import { buildProfile, openingFromHeaders, quickAdvice, summarizeGame } from '../js/profile.js';

test('puzzle rating follows results', () => {
  assert.equal(expected(1500, 1500), .5);
  assert.ok(updateRating(1500, 1700, true, 40) - 1500 > updateRating(1500, 1300, true, 40) - 1500);
  assert.ok(updateRating(1500, 1500, false, 40) < 1500);
  assert.ok(targetRating(1500, 'normal', [false, false, false]) < 1500);
  assert.ok(targetRating(1500, 'normal', [true, true, true, true, true]) > 1500);
  assert.equal(targetRating(1500, 'custom', [], 1800), 1800);
});

test('a Lichess puzzle starts after the last move of its game', () => {
  const p = fromLichess({ game: { pgn: 'e4 e5 Bc4 Nc6 Qh5 Nf6' }, puzzle: { id: 'x', rating: 900, solution: ['h5f7'], themes: ['mateIn1'] } });
  assert.match(p.fen, / w /);
  assert.equal(p.last, 'g8f6');
  assert.equal(fromLichess({ game: { pgn: 'e4 e5' }, puzzle: { id: 'y', rating: 900, solution: ['a1a8'] } }), null);
});

test('missed wins become puzzles, other mistakes do not', () => {
  const fen = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const m = { fen, best: 'Qxf7#', kind: 'missed-mate', loss: 50 };
  const list = fromGames([{ myElo: 1200, mistakes: [m, { ...m, kind: 'positional' }, { ...m, fen: 'junk' }] }]);
  assert.deepEqual(list.map(p => p.moves), [['h5f7']]);
});

test('a reviewed game is summed up from the player’s side', () => {
  const start = 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const root = { fen: start, ev: { pvs: [{ mate: 1, pv: ['h5f7'] }, { cp: 100, pv: ['h5e5'] }] } };
  const next = { parent: root, san: 'a3', fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/P7/1PPP1PPP/RNB1K1NR b KQkq - 0 4', ev: { pvs: [{ cp: -900, pv: ['f6h5'] }] } };
  const make = color => summarizeGame({ main: [root, next], verdict: () => ({ label: 'blunder', loss: 90 }), headers: { White: 'A', Black: 'B', Result: '0-1', WhiteElo: '1500' }, color, accuracy: { w: 20, b: 90 }, key: 'k', pgn: '' });
  const g = make('w');
  assert.equal(g.outcome, 'loss');
  assert.equal(g.myElo, 1500);
  assert.equal(g.mistakes[0].kind, 'missed-mate');
  assert.equal(g.mistakes[0].best, 'Qxf7#');
  assert.equal(make('b').mistakes.length, 0);
  const p = buildProfile([g]);
  assert.equal(p.tactics.missedMates, 1);
  assert.ok(quickAdvice(p).some(t => /forced mate/.test(t)));
});

test('opening names', () => {
  assert.equal(openingFromHeaders({ Opening: 'Italian Game: Two Knights' }), 'Italian Game');
  assert.equal(openingFromHeaders({ ECOUrl: 'https://www.chess.com/openings/Caro-Kann-Defense-3.Nc3' }), 'Caro Kann Defense');
});
