# Zugzwang

A website that reviews your chess games with two engines:

- **Stockfish 19** finds the best moves, scores every position and shows its top three lines.
- **Maia-3** predicts what people of a given rating would play, so you can see which mistakes are typical for your level and which best moves you could have found.

Load games from Chess.com or Lichess by username, from a PGN file or pasted PGN/FEN, or from a picture of an on-screen board.

- **Review** hides the best move until you have moved, then shows it. Moves you try yourself become side lines with their own analysis. Brilliant and great moves get a short animation and sound.
- **Puzzles** come from Lichess and from wins you missed in your own games. Your puzzle rating moves with every first try, and the difficulty follows it.
- **My progress** adds up your reviewed games: accuracy by phase, tactics, openings, biggest mistakes and what to work on.

All of that runs in the browser with no server, and is saved in that browser. An optional server on Cloudflare adds accounts, which keep your progress on every device, and **Coach Rook**, an AI teacher who explains each move, answers questions and writes a training report. Without the server, the site hides both.

## Run it locally

The site is static and has no build step. Serve the folder with any web server:

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` straight from disk does not work, because browsers block workers there.

## Host it on GitHub Pages

In the repository, open Settings, then Pages. Under "Build and deployment" choose "Deploy from a branch", pick `main` and `/ (root)`, and save.

## Host it on Cloudflare, with accounts and Coach Rook

1. In the Cloudflare dashboard, open Workers & Pages, create an application, and import this repository from GitHub. Keep the deploy command `npx wrangler deploy`. The first deploy creates the database.
2. For Coach Rook, open the new Worker's settings and add a secret named `GEMINI_API_KEY` (or `ANTHROPIC_API_KEY`). Never put a key in this repository.

To try it on your computer, run `npm install` and `npm run dev`. Optional settings: `GEMINI_MODEL`, `TEACHER_MODEL`, `TEACHER_EFFORT`, `TEACHER_RATE_LIMIT` (questions an hour for each visitor, 30) and `COACH_NOTE_RATE_LIMIT` (move notes an hour, 150).

Coach Rook quotes principles only from public-domain books: `worker/strategy.ts` lists them.

## Files

| Path | What it is |
|---|---|
| `js/app.js` | The page: board, moves, charts, imports |
| `js/review.js` | Scores, move labels, accuracy and the written notes |
| `js/engines.js` | Talks to Stockfish and to the neural-network worker |
| `js/nn-worker.js` | Runs Maia-3 and the board reader |
| `js/picture.js` | Finds a board in a picture and reads its squares |
| `js/puzzles.js`, `js/rating.js` | The puzzle trainer and its rating |
| `js/progress.js`, `js/profile.js`, `js/history.js` | My progress: the page, the sums, and where games are saved |
| `js/coach.js`, `js/server.js` | Coach Rook and accounts, when there is a server |
| `js/fx.js`, `fx.css`, `js/sounds.js` | Move animations, and sounds made in the browser |
| `worker/`, `wrangler.jsonc`, `scripts/build-cloudflare.mjs` | The optional Cloudflare server |
| `data/openings.json` | Known opening moves, for the "book" mark |
| `tools/train_board_reader.py` | Trains `models/board.onnx` |
| `test/` | `node --test` |

Every move gets a mark. Errors go by the drop in winning chances: 5 points is an inaccuracy, 10 a mistake, 15 a blunder, and a "miss" is a drop of 10 or more right after the opponent slipped, without ending up worse. "Brilliant" is a sacrifice that works, and "great" is the only good move. Chess.com does not publish its exact rules, so marks can differ from its own. Winning chances and accuracy use the formulas Lichess publishes.

## Licences

This project is under the AGPL-3.0, because it includes Maia-3. Bundled parts:

- [Stockfish.js 19.0.2](https://github.com/nmrugg/stockfish.js), GPL-3.0
- [Maia-3 5M](https://github.com/CSSLab/maia3), AGPL-3.0, using the ONNX export from [maia3-js 0.2.0](https://www.npmjs.com/package/maia3-js) (MIT)
- [chess.js 1.4.0](https://github.com/jhlywa/chess.js), BSD-2-Clause
- [ONNX Runtime Web 1.31.1](https://onnxruntime.ai), MIT
- Opening moves from [next-maia 1.1.0](https://www.npmjs.com/package/next-maia), MIT
- [Anime.js 4](https://animejs.com), MIT
- Puzzles, the coach and the move effects come from [Rookwise](https://github.com/AbdunazarovInomjon/MakeCHESSFREE), GPL-3.0 or later
- Pieces by Colin M.L. Burnett, GPL-2.0 or later

The board reader was trained on pictures drawn with the piece sets in [Lichess's source](https://github.com/lichess-org/lila/tree/master/public/piece).
