// Application code talks to SQLite through src/persistence. A route that
// prepares a statement, or a desktop/web screen that opens the engine or
// cloud URL itself, has stepped across the tier boundary.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const engineSrc = join(repoRoot, "apps/engine/src");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

function rel(path: string): string {
  return relative(repoRoot, path);
}

test("engine application code does not prepare SQL", () => {
  const allowed = new Set([
    rel(join(engineSrc, "db.ts")),
    ...walk(join(engineSrc, "persistence")).map(rel),
  ]);
  const offenders: string[] = [];
  for (const path of walk(engineSrc)) {
    if (allowed.has(rel(path))) continue;
    const text = readFileSync(path, "utf8");
    if (text.includes("db.prepare") || /from ["'][^"']*\/db\.ts["']/.test(text)) {
      offenders.push(rel(path));
    }
  }
  assert.deepEqual(offenders, []);
});

test("desktop screens talk to the engine only through src/api.ts", () => {
  const desktop = join(repoRoot, "apps/desktop/src");
  const offenders: string[] = [];
  for (const path of walk(desktop)) {
    if (path.endsWith(`${join("src", "api.ts")}`)) continue;
    const text = readFileSync(path, "utf8");
    // Importing ENGINE_URL from api.ts is the client boundary (the terminal
    // socket is built from it). A screen that names the origin itself, or
    // calls fetch, has left that boundary.
    if (text.includes("127.0.0.1:47131") || text.includes("fetch(")) offenders.push(rel(path));
  }
  assert.deepEqual(offenders, []);
});
