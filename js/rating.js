// Puzzle rating maths shared by the browser (guests) and the server (signed-in users).
// An Elo-style rating: solving a puzzle rated above you gains more, failing an easy one costs more.
export const DIFFICULTIES = [
  { id: "easiest", label: "Easiest", offset: -600 },
  { id: "easier", label: "Easier", offset: -300 },
  { id: "normal", label: "Normal", offset: 0 },
  { id: "harder", label: "Harder", offset: 300 },
  { id: "hardest", label: "Hardest", offset: 600 },
  { id: "custom", label: "Fixed rating", offset: 0 },
];
export const MIN_RATING = 400;
export const MAX_RATING = 3000;
export const DEFAULT_RATING = 1200;
export const clampRating = (r) => Math.max(MIN_RATING, Math.min(MAX_RATING, Math.round(r)));
/** Starting puzzle rating: the player's game Elo when we know it. */
export function startingRating(elo) {
  return elo && elo > 0 ? clampRating(elo) : DEFAULT_RATING;
}
/** Chance of solving a puzzle, as Elo expects it. */
export function expected(rating, puzzle) {
  return 1 / (1 + 10 ** ((puzzle - rating) / 400));
}
/** New rating after one attempt. Moves fast for the first puzzles, then settles. */
export function updateRating(rating, puzzle, solved, games) {
  const k = games < 10 ? 48 : games < 30 ? 32 : 20;
  return Math.max(MIN_RATING, Math.min(MAX_RATING, rating + k * ((solved ? 1 : 0) - expected(rating, puzzle))));
}
/**
 * Which puzzle rating to serve next. Starts from the player's rating plus the chosen
 * difficulty, then follows recent form: several misses in a row ease off, a clean run
 * pushes a little harder. `recent` is newest first.
 */
export function targetRating(rating, difficulty, recent, fixed) {
  if (difficulty === "custom")
    return clampRating(fixed ?? rating);
  const offset = DIFFICULTIES.find((d) => d.id === difficulty)?.offset ?? 0;
  const last = recent.slice(0, 5);
  const misses = last.filter((s) => !s).length;
  let form = 0;
  if (last.length >= 3 && misses >= 3)
    form = -120;
  else if (last.length >= 2 && !last[0] && !last[1])
    form = -60;
  else if (last.length === 5 && misses === 0)
    form = 80;
  return clampRating(rating + offset + form);
}
