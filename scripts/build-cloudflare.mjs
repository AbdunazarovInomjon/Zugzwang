// Copies the website into dist/ for Cloudflare. Cloudflare refuses static files over 25 MiB, and the full
// Stockfish is about 99 MB, so it is cut into parts that worker/engine.ts streams back as one file.
import { createHash } from "node:crypto";
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
rmSync("dist", { recursive: true, force: true });
for (const path of ["index.html", "style.css", "fx.css", "LICENSE", "data", "js", "models", "pieces", "vendor"]) cpSync(path, `dist/${path}`, { recursive: true });

const PART = 20 * 1024 * 1024, file = "dist/vendor/stockfish-19-single.wasm", data = readFileSync(file);
const parts = Math.ceil(data.length / PART);
for (let i = 0; i < parts; i++) writeFileSync(`${file}.${i}`, data.subarray(i * PART, (i + 1) * PART));
writeFileSync(`${file}.json`, JSON.stringify({ size: data.length, parts, etag: `"${createHash("sha256").update(data).digest("hex").slice(0, 32)}"` }));
rmSync(file);
console.log(`Built dist/, with the full engine in ${parts} parts`);
