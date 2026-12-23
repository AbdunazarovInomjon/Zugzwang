# Zugzwang

A website that reviews your chess games with two engines:

- **Stockfish 19** finds the best moves, scores every position and shows its top three lines.
- **Maia-3** predicts what people of a given rating would play, so you can see which mistakes are typical for your level and which best moves you could have found.

Load games from Chess.com by username, from a PGN file or pasted PGN/FEN, or from a picture of an on-screen board. Everything runs in the browser. There is no server, and games are not uploaded.

## Run it locally

It is a static site with no build step. Serve the folder with any web server:

```
python3 -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` straight from disk does not work, because browsers block workers there.

## Host it on GitHub Pages

In the repository, open Settings, then Pages. Under "Build and deployment" choose "Deploy from a branch", pick `main` and `/ (root)`, and save.

## Files

| Path | What it is |
|---|---|
| `js/app.js` | The page: board, moves, charts, imports |
| `js/review.js` | Scores, move labels, accuracy and the written notes |
| `js/engines.js` | Talks to Stockfish and to the neural-network worker |
| `js/nn-worker.js` | Runs Maia-3 and the board reader |
| `js/picture.js` | Finds a board in a picture and reads its squares |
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
- Pieces by Colin M.L. Burnett, GPL-2.0 or later

The board reader was trained on pictures drawn with the piece sets in [Lichess's source](https://github.com/lichess-org/lila/tree/master/public/piece).
