// The full engine is over Cloudflare's 25 MiB limit for one static file, so the build cuts it up
// (scripts/build-cloudflare.mjs) and this puts it back together while it downloads.
export const FULL_ENGINE = "/vendor/stockfish-19-single.wasm";

export async function fullEngine(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
  const asset = (path: string) => env.ASSETS.fetch(new URL(path, request.url));
  const info = await asset(`${FULL_ENGINE}.json`);
  if (!info.ok) return new Response("Engine not found", { status: 404 });
  const { size, parts, etag } = (await info.json()) as { size: number; parts: number; etag: string };
  const headers = { "Content-Type": "application/wasm", "Cache-Control": "public, max-age=604800", ETag: etag };
  if (request.headers.get("if-none-match")?.includes(etag)) return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") return new Response(null, { headers: { ...headers, "Content-Length": String(size) } });

  const { readable, writable } = new FixedLengthStream(size);
  ctx.waitUntil(
    (async () => {
      try {
        for (let i = 0; i < parts; i++) {
          const part = await asset(`${FULL_ENGINE}.${i}`);
          if (!part.ok || !part.body) throw new Error(`engine part ${i}: ${part.status}`);
          await part.body.pipeTo(writable, { preventClose: true });
        }
        await writable.close();
      } catch (e) {
        await writable.abort(e).catch(() => undefined); // also lands here when the visitor leaves
      }
    })(),
  );
  return new Response(readable, { headers });
}
