// The optional server, on Cloudflare: accounts and Coach Rook under /api/*, plus the full engine download.
// Everything else on the site is static files, which Cloudflare serves without running this.
import { buildProfile, quickAdvice } from "../js/profile.js";
import { aiProvider } from "./ai";
import { coachNote, report, teacher } from "./coach";
import { FULL_ENGINE, fullEngine } from "./engine";
import { Guard } from "./guard";
import { MAX_PLAYERS, Store, type User } from "./store";

export { Guard };

class Refusal extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}
const refuse = (status: number, message: string): never => { throw new Refusal(status, message); };
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(data, { status, headers: { "Cache-Control": "no-store", ...headers } });

const COOKIE = "zz_session", MAX_BODY = 200_000, MAX_SUMMARY = 40_000;
const cookieToken = (r: Request) => r.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})(?:;|$)`))?.[1] ?? null;
const cookie = (r: Request, token: string | null) => ({
  "Set-Cookie": `${COOKIE}=${token ?? ""}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${token ? 30 * 86400 : 0}${new URL(r.url).protocol === "https:" ? "; Secure" : ""}`,
});

async function readBody(r: Request): Promise<Record<string, unknown>> {
  if (Number(r.headers.get("content-length") ?? 0) > MAX_BODY) refuse(413, "That is too much data.");
  const raw = await r.text();
  if (raw.length > MAX_BODY) refuse(413, "That is too much data.");
  let v: unknown;
  try { v = JSON.parse(raw || "{}"); } catch { refuse(400, "Bad request."); }
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : refuse(400, "Bad request.");
}

const SOURCES = ["chesscom", "lichess", "pgn"];
function playerName(b: Record<string, unknown>) {
  const source = String(b.source ?? ""), username = String(b.username ?? "").trim();
  if (!SOURCES.includes(source)) refuse(400, "Pick Chess.com, Lichess or PGN.");
  const ok = source === "pgn" ? /^[^\p{C}]{1,60}$/u : /^[\w-]{2,40}$/;
  if (!ok.test(username)) refuse(400, "That username doesn't look right.");
  return { source, username };
}

/** The numbers the browser keeps about its puzzles. Anything else in the request is dropped. */
function puzzleStats(v: any) {
  const n = (x: unknown, min: number, max: number) => (typeof x === "number" && x >= min && x <= max ? x : refuse(400, "Bad puzzle numbers."));
  const recent = Array.isArray(v?.recent) ? v.recent.slice(0, 30) : [];
  const out = { rating: n(v?.rating, 100, 4000), games: n(v?.games, 0, 1e6), wins: n(v?.wins, 0, 1e6), streak: n(v?.streak, 0, 1e6), best: n(v?.best, 0, 1e6), recent };
  if (JSON.stringify(recent).length > 6000) refuse(400, "Bad puzzle numbers.");
  return out;
}

// Not a shared promise: a request can't wait on work that another request started.
let tablesExist = false;

async function api(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url), method = request.method;
  const route = `${method} ${url.pathname.slice(4)}`;
  if (route === "GET /health") return json({ ok: true, teacher: !!aiProvider() });
  // Another website can't act for a signed-in visitor.
  if (method !== "GET" && request.headers.get("origin") !== url.origin) refuse(403, "This request came from another site.");

  const guard = env.GUARD.get(env.GUARD.idFromName(request.headers.get("cf-connecting-ip") ?? "unknown"));
  const allow = (bucket: "teacher" | "note") => guard.allow(bucket);
  const body = method === "GET" ? {} : await readBody(request);

  if (route === "POST /coach-note") return coachNote(body, allow, ctx);
  if (route === "POST /teacher") return teacher(body, allow, ctx);

  const store = new Store(env.DB);
  if (!tablesExist) { await store.init(); tablesExist = true; }
  const shown = (u: User) => ({ user: { id: u.id, email: u.email, name: u.name } });
  const limitSignIn = async () => { if (!(await guard.allow("auth"))) refuse(429, "Too many attempts. Try again in a few minutes."); };

  if (route === "POST /auth/signup") {
    await limitSignIn();
    const email = String(body.email ?? "").trim().toLowerCase(), password = String(body.password ?? "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) refuse(400, "Enter a valid email address.");
    if (password.length < 8 || password.length > 200) refuse(400, "Use a password of 8 to 200 characters.");
    const name = String(body.name ?? "").trim().slice(0, 60) || email.split("@")[0];
    const user = (await store.createUser(email, name, await guard.hash(password))) ?? refuse(409, "An account with that email already exists. Sign in instead.");
    return json(shown(user), 200, cookie(request, await store.createSession(user.id)));
  }
  if (route === "POST /auth/login") {
    await limitSignIn();
    const user = await store.userByEmail(String(body.email ?? "").trim().toLowerCase());
    if (!user || !(await guard.check(String(body.password ?? "").slice(0, 200), user.password_hash))) return refuse(401, "Wrong email or password.");
    return json(shown(user), 200, cookie(request, await store.createSession(user.id)));
  }
  const token = cookieToken(request);
  if (route === "POST /auth/logout") {
    if (token) await store.deleteSession(token);
    return json({ ok: true }, 200, cookie(request, null));
  }
  const user = token ? await store.sessionUser(token) : null;
  if (route === "GET /me") return json(user ? shown(user) : { user: null });
  if (!user) return refuse(401, "Please sign in.");

  if (route === "DELETE /me") {
    await limitSignIn();
    if (!(await guard.check(String(body.password ?? "").slice(0, 200), user.password_hash))) refuse(401, "Wrong password.");
    await store.deleteUser(user.id);
    return json({ ok: true }, 200, cookie(request, null));
  }
  if (route === "GET /players") return json({ players: await store.players(user.id) });
  if (route === "POST /players" || route === "POST /reviews") {
    const s = body.summary as any, { source, username } = playerName(body);
    let saved = "";
    if (route === "POST /reviews") {
      if (s?.v !== 1 || typeof s.key !== "string" || !s.key || !Array.isArray(s.mistakes)) refuse(400, "Bad summary.");
      saved = JSON.stringify(s);
      if (saved.length > MAX_SUMMARY) refuse(413, "This game is too long to save.");
      try { quickAdvice(buildProfile([s])); } catch { refuse(400, "Bad summary."); } // it must add up on the progress page
    }
    const player = (await store.addPlayer(user.id, source, username)) ?? refuse(400, `You can save up to ${MAX_PLAYERS} players.`);
    if (saved) await store.saveReview(player.id, s.key.slice(0, 200), saved);
    return json({ player });
  }
  if (route === "GET /puzzles") return json({ stats: user.puzzles ? JSON.parse(user.puzzles) : null, games: await store.mistakes(user.id) });
  if (route === "PUT /puzzles") {
    await store.savePuzzles(user.id, JSON.stringify(puzzleStats(body.stats)));
    return json({ ok: true });
  }

  const at = /^(\w+) \/players\/([a-f0-9]{24})(\/reviews|\/report)?$/.exec(route);
  const player = at && (await store.player(user.id, at[2]));
  if (at && player) {
    const what = at[1] + (at[3] ?? "");
    if (what === "DELETE") { await store.deletePlayer(user.id, player.id); return json({ ok: true }); }
    if (what === "GET/reviews") return json({ reviews: await store.reviews(player.id), report: await store.report(player.id) });
    if (what === "POST/report") {
      const games = await store.reviews(player.id);
      return report(player, games, allow, ctx, (t) => store.saveReport(player.id, t, games.length));
    }
  }
  return refuse(404, "Not found.");
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === FULL_ENGINE) return fullEngine(request, env, ctx);
    if (!pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      return await api(request, env, ctx);
    } catch (e) {
      if (e instanceof Refusal) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "Server error. Please try again." }, 500);
    }
  },
} satisfies ExportedHandler<Env>;
