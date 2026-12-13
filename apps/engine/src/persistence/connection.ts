// Data-tier connection helpers. Schema and the open handle live in ../db.ts;
// application code reaches them only through this package.

import { db } from "../db.ts";

export { dataDir, dbFilePath, getAppState, setAppState } from "../db.ts";

/** Trivial read used by the engine readiness probe. */
export function pingDatabase(): boolean {
  const row = db.prepare("SELECT 1 AS ok").get() as { ok: number } | undefined;
  return row?.ok === 1;
}

/**
 * Consistent snapshot of the live database. `VACUUM INTO` runs inside a read
 * transaction, so the destination does not include WAL side-files.
 */
export function vacuumDatabase(dest: string): void {
  db.prepare("VACUUM INTO ?").run(dest);
}
