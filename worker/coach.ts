// Coach Rook: per-move notes, questions and the improvement report. Answers are streamed as plain text.
import { buildProfile, quickAdvice } from "../js/profile.js";
import { AiError, aiProvider, streamText, type Msg } from "./ai";
import { NOTE_SYSTEM, REPORT_SYSTEM, SYSTEM } from "./prompts";
import { moveFacts, pickPrinciples } from "./strategy";

type Body = Record<string, unknown>;
type Allow = (bucket: "teacher" | "note") => Promise<boolean>;
const text = (status: number, body: string) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

const noKey = () => (aiProvider() ? null : text(503, "Coach Rook needs an AI key on the server."));
const busy = () => text(429, "You have asked the coach a lot this hour. Please try again a bit later.");

/** Streams an answer. A failure before the first word becomes an error status; `done` gets the finished text. */
async function answer(ctx: ExecutionContext, opts: Omit<Parameters<typeof streamText>[0], "signal">, empty: string, done?: (t: string) => unknown, keepGoing = false): Promise<Response> {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter(), enc = new TextEncoder(), stop = new AbortController();
  const send = (t: string) => writer.write(enc.encode(t)).catch(() => { if (!keepGoing) stop.abort(); }); // the visitor left
  return new Promise((resolve) => {
    let started = false;
    const start = () => { if (!started) { started = true; resolve(new Response(readable, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } })); } };
    const run = async () => {
      try {
        const all = await streamText({ ...opts, signal: stop.signal }, (t) => { start(); void send(t); });
        start();
        if (all.trim()) await done?.(all);
        else void send(empty);
      } catch (e) {
        if (stop.signal.aborted) return;
        console.error("coach:", e);
        const msg = e instanceof AiError ? e.message : "The coach can't answer right now. Try again in a moment.";
        if (!started) { started = true; resolve(text(502, msg)); return; }
        void send(`\n\n${msg}`);
      } finally {
        void writer.close().catch(() => undefined);
      }
    };
    ctx.waitUntil(run());
  });
}

export async function teacher(body: Body, allow: Allow, ctx: ExecutionContext) {
  const off = noKey();
  if (off) return off;
  const messages: Msg[] = (Array.isArray(body.messages) ? body.messages : [])
    .filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim())
    .slice(-20)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 12000) }));
  while (messages[0]?.role === "assistant") messages.shift(); // a conversation starts with the student
  if (messages.at(-1)?.role !== "user") return text(400, "Ask a question first.");
  if (!(await allow("teacher"))) return busy();
  return answer(ctx, { system: SYSTEM, messages, maxTokens: 8000 }, "(The coach had no answer. Try rephrasing your question.)");
}

const notes = new Map<string, string>();
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const list = (v: unknown, n = 10) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, n).map((x: string) => x.slice(0, 8)) : []);
const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

export async function coachNote(b: Body, allow: Allow, ctx: ExecutionContext) {
  const off = noKey();
  if (off) return off;
  const fen = str(b.fen, 120), uci = str(b.uci, 5), mark = str(b.classification, 20), bestSan = str(b.bestSan, 10);
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci) || fen.split(" ").length < 4) return text(400, "Bad move.");
  let facts: ReturnType<typeof moveFacts> = null;
  try { facts = moveFacts(fen, uci, { classification: mark, sacrifice: b.sacrifice === true, pvAfter: list(b.pvAfterUci, 8) }); } catch { /* not a position */ }
  if (!facts) return text(400, "Illegal move.");
  const student = b.student === "w" || b.student === "b" ? b.student : null;
  const key = [fen, uci, mark, bestSan, student ?? ""].join("|"), hit = notes.get(key);
  if (hit) return text(200, hit);
  if (!(await allow("note"))) return busy();

  const side = facts.color === "w" ? "White" : "Black";
  const before = str(b.evalBefore, 20), after = str(b.evalAfter, 20), recent = str(b.recent, 600), line = list(b.bestLine), next = list(b.pvAfterSan);
  const principles = pickPrinciples(facts);
  const parts = [
    `Move: ${str(b.moveLabel, 20) || facts.san} played by ${side}${student ? (student === facts.color ? " (the student)" : " (the student's opponent)") : ""}.`,
    recent && `Recent moves: ${recent}`,
    `Position before the move (FEN): ${fen}`,
    `Game phase: ${facts.phase}.`,
    `Material for ${side} (pawn units, 1/3/3/5/9): ${facts.materialNow ? `this move changes it by ${signed(facts.materialNow)}; ` : ""}balance after the move ${signed(facts.balanceAfter)}${facts.balanceAfterLine !== null && facts.balanceAfterLine !== facts.balanceAfter ? `, and ${signed(facts.balanceAfterLine)} after the engine's expected continuation` : ""}.`,
    after && `Stockfish evaluation (White's view): ${before ? `${before} before, ` : ""}${after} after.`,
    mark && `Zugzwang's mark for the move: ${mark}${typeof b.loss === "number" ? ` (the mover's winning chances dropped ${Math.max(0, b.loss).toFixed(1)} points)` : ""}.`,
    b.sacrifice === true && "The move sacrifices material.",
    bestSan ? `Engine's best move instead: ${bestSan}${line.length ? ` (line: ${line.join(" ")})` : ""}.` : mark && "This was the engine's top choice (or as good as it).",
    next.length > 0 && `Engine's expected continuation after the move: ${next.join(" ")}.`,
    b.mate === true && "The move delivers checkmate.",
    principles.length > 0 && `Classic principles that may apply (use at most one, only if it fits):\n${principles.map((p) => `- ${p.text} (${p.source})`).join("\n")}`,
    "Write the 4-line note.",
  ];
  return answer(ctx, { system: NOTE_SYSTEM, messages: [{ role: "user", content: parts.filter(Boolean).join("\n") }], maxTokens: 400, fast: true }, "(The coach had nothing to say about this move.)", (t) => {
    notes.set(key, t);
    if (notes.size > 2000) notes.delete(notes.keys().next().value!);
  });
}

export async function report(player: { username: string; source: string }, games: any[], allow: Allow, ctx: ExecutionContext, save: (t: string) => Promise<void>) {
  const off = noKey();
  if (off) return off;
  if (!games.length) return text(400, "Review at least one game of this player first.");
  if (!(await allow("teacher"))) return busy();
  const p = buildProfile(games);
  const data = {
    player: player.username,
    site: player.source,
    profile: { ...p, worstMistakes: p.worstMistakes.map(({ fen: _, ...m }: any) => m) },
    ruleBasedHints: quickAdvice(p),
    recentGames: games.slice(0, 15).map((g) => ({ opponent: g.opponent, color: g.color === "w" ? "White" : "Black", outcome: g.outcome, opening: g.opening, accuracy: Math.round(g.accuracy), myElo: g.myElo, oppElo: g.oppElo })),
  };
  const content = `Here is my data as JSON (accuracy values are 0-100; per100 means per 100 of my moves; phases give my move accuracy in each phase).\n\n${JSON.stringify(data)}\n\nWrite my report.`;
  return answer(ctx, { system: REPORT_SYSTEM, messages: [{ role: "user", content }], maxTokens: 6000 }, "(The coach had no answer. Try again in a moment.)", save, true);
}
