/**
 * Presentation code reaches the cloud through src/lib/api.ts (HTTP) and
 * src/lib/presence.ts (the presence socket). Screens do not build cloud URLs
 * or open a Supabase data client.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const src = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

describe("presentation tier boundary", () => {
  it("keeps cloud URLs and the Supabase client out of screens", () => {
    const allowed = new Set([
      relative(src, join(src, "lib/api.ts")),
      relative(src, join(src, "lib/config.ts")),
      relative(src, join(src, "lib/presence.ts")),
      relative(src, join(src, "lib/auth.tsx")),
    ]);
    const offenders: string[] = [];
    for (const path of [...walk(join(src, "components")), ...walk(join(src, "app"))]) {
      const name = relative(src, path);
      if (allowed.has(name)) continue;
      const text = readFileSync(path, "utf8");
      if (
        text.includes("CLOUD_API_URL") ||
        text.includes("CLOUD_WS_URL") ||
        text.includes("@supabase/supabase-js")
      ) {
        offenders.push(name);
      }
    }
    expect(offenders).toEqual([]);
  });
});
