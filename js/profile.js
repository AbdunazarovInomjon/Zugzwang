// Per-game summaries of a Stockfish review, and an aggregated player profile
// (tactics, strategy, openings) built from many of them. Shared by the browser
// (which computes summaries) and the server (which writes the coach report).
import { winPct, playLine, moveAccuracy } from "./review.js";
const NON_PAWN = { q: 9, r: 5, b: 3, n: 3 };
function nonPawnMaterial(fen) {
  let s = 0;
  for (const ch of fen.split(" ")[0])
    s += NON_PAWN[ch.toLowerCase()] ?? 0;
  return s;
}
export function phaseOf(ply, fen) {
  if (nonPawnMaterial(fen) <= 26)
    return "endgame"; // roughly: each side has a rook and a minor or less
  if (ply < 20)
    return "opening";
  return "middlegame";
}
/** Opening name from PGN headers (Lichess "Opening", Chess.com "ECOUrl"). */
export function openingFromHeaders(h) {
  if (h.Opening && h.Opening !== "?")
    return h.Opening.split(":")[0].trim() || h.Opening;
  const url = h.ECOUrl || h.EcoUrl;
  if (url) {
    const slug = url.split("/openings/")[1];
    if (slug) {
      const words = decodeURIComponent(slug).split("-");
      // Stop before move lists such as "...-3.Nf3" so similar games group together.
      const out = [];
      for (const w of words) {
        if (/^\d/.test(w))
          break;
        out.push(w);
      }
      const name = out.join(" ").replace(/\s+/g, " ").trim();
      const base = name.split(/ (?:Variation|Attack|Defense|Gambit|Line|System)\b/)[0];
      return (name.length > 40 ? base : name) || "Unknown opening";
    }
  }
  return h.ECO && h.ECO !== "?" ? `ECO ${h.ECO}` : "Unknown opening";
}
/**
 * One reviewed game from one player's side. `main` is the list of main-line nodes with their
 * evaluations, `verdict(node)` gives { label, loss }, `accuracy` is { w, b }.
 */
export function summarizeGame({ main, verdict, headers, color, accuracy, key, pgn }) {
  const own = (score) => (color === "w" ? winPct(score) : 100 - winPct(score));
  const mates = (score) => score?.mate !== undefined && (score.mate > 0) === (color === "w");
  const mated = (score) => score?.mate !== undefined && !mates(score);
  const counts = {};
  const phases = { opening: [], middlegame: [], endgame: [] };
  const quiet = [];
  const sharp = [];
  const mistakes = [];
  const wins = main.map((n) => own(n.ev.pvs[0]));

  main.slice(1).forEach((n, i) => {
    const p = n.parent;
    if (p.fen.split(" ")[1] !== color) return;
    const { label, loss } = verdict(n);
    counts[label] = (counts[label] ?? 0) + 1;
    const phase = phaseOf(i, p.fen);
    const acc = moveAccuracy(loss);
    phases[phase].push(acc);
    const [best, second] = p.ev.pvs;
    const now = n.ev.pvs[0];
    const tactic = !!second && own(best) - own(second) >= 15;
    (/[x+#]/.test(n.san) || tactic ? sharp : quiet).push(acc);
    if (!["inaccuracy", "mistake", "miss", "blunder"].includes(label) || loss < 8) return;
    const reply = playLine(n.fen, now.pv ?? [], 1)[0]?.san ?? "";
    const kind = mates(best) && !mates(now) ? "missed-mate"
      : tactic ? "missed-tactic"
      : /[x+#]/.test(reply) || mated(now) ? "allowed-tactic"
      : "positional";
    const bestMove = playLine(p.fen, best.pv ?? [], 1)[0];
    mistakes.push({
      ply: i + 1,
      moveNo: p.fen.split(" ")[5] + (color === "w" ? "." : "..."),
      san: n.san,
      best: bestMove?.san ?? null,
      cls: label,
      phase,
      kind,
      loss: Math.round(loss),
      fen: p.fen,
    });
  });

  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const part = (xs) => ({ moves: xs.length, acc: avg(xs) });
  const elo = (side) => { const v = parseInt(headers[side + "Elo"]); return v > 0 ? v : undefined; };
  const res = headers.Result;
  const [me, them] = color === "w" ? ["White", "Black"] : ["Black", "White"];
  return {
    v: 1,
    key,
    date: Date.parse((headers.UTCDate || headers.Date || "").replaceAll(".", "-")) || Date.now(),
    white: headers.White ?? "White",
    black: headers.Black ?? "Black",
    color,
    myElo: elo(me),
    oppElo: elo(them),
    opponent: headers[them] ?? "?",
    outcome: res === "1-0" || res === "0-1" ? ((res === "1-0") === (color === "w") ? "win" : "loss") : "draw",
    opening: openingFromHeaders(headers),
    plies: main.length - 1,
    accuracy: accuracy[color] ?? 0,
    oppAccuracy: accuracy[color === "w" ? "b" : "w"] ?? 0,
    counts,
    phases: { opening: part(phases.opening), middlegame: part(phases.middlegame), endgame: part(phases.endgame) },
    quiet: part(quiet),
    sharp: part(sharp),
    hadWinning: wins.some((w) => w >= 85),
    hadLosing: wins.some((w) => w <= 15),
    mistakes: mistakes.sort((a, b) => b.loss - a.loss).slice(0, 6),
    pgn,
  };
}

export function buildProfile(list) {
  const games = list.length;
  const record = { wins: 0, draws: 0, losses: 0 };
  const byColor = {
    w: { games: 0, wins: 0, draws: 0, losses: 0, acc: 0 },
    b: { games: 0, wins: 0, draws: 0, losses: 0, acc: 0 },
  };
  const phaseSum = {
    opening: { moves: 0, sum: 0 },
    middlegame: { moves: 0, sum: 0 },
    endgame: { moves: 0, sum: 0 },
  };
  let quietM = 0, quietS = 0, sharpM = 0, sharpS = 0, myMoves = 0, accSum = 0;
  const c = { blunder: 0, mistake: 0, inaccuracy: 0, brilliant: 0, great: 0, miss: 0 };
  const tactics = { missedTactics: 0, allowedTactics: 0, missedMates: 0, positional: 0 };
  const conversion = { winningGames: 0, converted: 0 };
  const defense = { losingGames: 0, saved: 0 };
  const op = new Map();
  const worst = [];
  const elos = [];
  for (const g of list) {
    const k = g.outcome === "win" ? "wins" : g.outcome === "loss" ? "losses" : "draws";
    record[k]++;
    byColor[g.color].games++;
    byColor[g.color][k]++;
    byColor[g.color].acc += g.accuracy;
    accSum += g.accuracy;
    if (g.myElo)
      elos.push(g.myElo);
    for (const p of ["opening", "middlegame", "endgame"]) {
      phaseSum[p].moves += g.phases[p].moves;
      phaseSum[p].sum += g.phases[p].acc * g.phases[p].moves;
    }
    quietM += g.quiet.moves;
    quietS += g.quiet.acc * g.quiet.moves;
    sharpM += g.sharp.moves;
    sharpS += g.sharp.acc * g.sharp.moves;
    myMoves += Math.ceil(g.plies / 2);
    for (const key of Object.keys(c))
      c[key] += g.counts[key] ?? 0;
    for (const m of g.mistakes) {
      if (m.kind === "missed-tactic")
        tactics.missedTactics++;
      else if (m.kind === "allowed-tactic")
        tactics.allowedTactics++;
      else if (m.kind === "missed-mate")
        tactics.missedMates++;
      else
        tactics.positional++;
      worst.push({ ...m, game: `${g.white} vs ${g.black}`, opening: g.opening });
    }
    if (g.hadWinning) {
      conversion.winningGames++;
      if (g.outcome === "win")
        conversion.converted++;
    }
    if (g.hadLosing) {
      defense.losingGames++;
      if (g.outcome !== "loss")
        defense.saved++;
    }
    const okey = `${g.color}|${g.opening}`;
    const s = op.get(okey) ?? { name: g.opening, color: g.color, games: 0, wins: 0, draws: 0, losses: 0, acc: 0, openingAcc: 0, accSum: 0, opSum: 0 };
    s.games++;
    s[k]++;
    s.accSum += g.accuracy;
    s.opSum += g.phases.opening.acc;
    op.set(okey, s);
  }
  const per = (n) => (myMoves ? Math.round((n / myMoves) * 1000) / 10 : 0);
  for (const col of ["w", "b"])
    if (byColor[col].games)
      byColor[col].acc /= byColor[col].games;
  return {
    games,
    record,
    byColor,
    accuracy: games ? accSum / games : 0,
    elo: elos.length ? Math.round(elos.reduce((a, b) => a + b, 0) / elos.length) : undefined,
    phases: {
      opening: { moves: phaseSum.opening.moves, acc: phaseSum.opening.moves ? phaseSum.opening.sum / phaseSum.opening.moves : 0 },
      middlegame: { moves: phaseSum.middlegame.moves, acc: phaseSum.middlegame.moves ? phaseSum.middlegame.sum / phaseSum.middlegame.moves : 0 },
      endgame: { moves: phaseSum.endgame.moves, acc: phaseSum.endgame.moves ? phaseSum.endgame.sum / phaseSum.endgame.moves : 0 },
    },
    quietAcc: quietM ? quietS / quietM : 0,
    sharpAcc: sharpM ? sharpS / sharpM : 0,
    per100: { blunders: per(c.blunder), mistakes: per(c.mistake + c.miss), inaccuracies: per(c.inaccuracy), brilliant: per(c.brilliant), great: per(c.great) },
    tactics,
    conversion,
    defense,
    openings: [...op.values()]
      .map(({ accSum, opSum, ...s }) => ({ ...s, acc: accSum / s.games, openingAcc: opSum / s.games }))
      .sort((a, b) => b.games - a.games),
    worstMistakes: worst.sort((a, b) => b.loss - a.loss).slice(0, 12),
  };
}
/** Plain, rule-based improvement tips; used directly and as input for the AI coach. */
export function quickAdvice(p) {
  const tips = [];
  if (!p.games)
    return tips;
  const t = p.tactics;
  const totalT = t.missedTactics + t.allowedTactics + t.missedMates + t.positional || 1;
  if (p.per100.blunders >= 3)
    tips.push(`You blunder about ${p.per100.blunders} times per 100 moves. Before every move, check what your opponent's checks, captures and threats are ("blunder check").`);
  if (t.allowedTactics / totalT >= 0.35)
    tips.push("Most of your big errors let the opponent win material right away. Look at the squares your pieces leave undefended before you move.");
  if ((t.missedTactics + t.missedMates) / totalT >= 0.3)
    tips.push("You often miss winning shots when they appear. Daily tactics puzzles (forks, pins, discovered attacks, mating patterns) will pay off fastest.");
  if (t.missedMates > 0)
    tips.push(`You missed ${t.missedMates} forced mate${t.missedMates > 1 ? "s" : ""}. Practise mate-in-2 and mate-in-3 puzzles.`);
  const ph = p.phases;
  const phases = ["opening", "middlegame", "endgame"].filter((x) => ph[x].moves >= 10);
  if (phases.length >= 2) {
    const worst = phases.reduce((a, b) => (ph[a].acc <= ph[b].acc ? a : b));
    const best = phases.reduce((a, b) => (ph[a].acc >= ph[b].acc ? a : b));
    if (ph[worst].acc < 88 && ph[best].acc - ph[worst].acc >= 4) {
      const advice = {
        opening: "Your opening is your weakest phase. Learn the main ideas (not just moves) of one opening for White and one defence against 1.e4 and 1.d4.",
        middlegame: "Your middlegame is your weakest phase. Before each move, find the worst-placed piece and the weakest enemy square, and make a short plan.",
        endgame: "Your endgame is your weakest phase. Study king activity, rook endgames (Lucena, Philidor) and basic pawn endings.",
      };
      tips.push(`${advice[worst]} (Accuracy ${ph[worst].acc.toFixed(0)}% there, against ${ph[best].acc.toFixed(0)}% in the ${best}.)`);
    }
  }
  if (p.conversion.winningGames >= 3 && p.conversion.converted / p.conversion.winningGames < 0.7)
    tips.push(`You converted only ${p.conversion.converted} of ${p.conversion.winningGames} winning positions. When ahead, trade pieces, remove counterplay and don't rush.`);
  if (p.defense.losingGames >= 3 && p.defense.saved / p.defense.losingGames < 0.15)
    tips.push("When you get a worse position you rarely save it. Keep pieces on, create threats and look for tricks instead of giving up.");
  if (p.sharpAcc && p.quietAcc && p.quietAcc + 4 < p.sharpAcc)
    tips.push("You play worse in quiet positions than in sharp ones. Work on planning: pawn breaks, weak squares and improving your pieces.");
  if (p.sharpAcc && p.quietAcc && p.sharpAcc + 4 < p.quietAcc)
    tips.push("You play worse in sharp, tactical positions. Slow down when captures and checks are on the board and calculate forcing moves first.");
  const badOp = p.openings.filter((o) => o.games >= 3 && o.losses / o.games >= 0.6);
  for (const o of badOp.slice(0, 2))
    tips.push(`You lose a lot with the ${o.name} as ${o.color === "w" ? "White" : "Black"} (${o.wins}W ${o.draws}D ${o.losses}L). Review those games or try a different line.`);
  if (!tips.length)
    tips.push("No single weakness stands out yet. Keep reviewing games and focus on your biggest mistakes below.");
  return tips;
}
