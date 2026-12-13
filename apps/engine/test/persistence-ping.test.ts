// The readiness probe is a real read against the local database, not a flag.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.PROMPTWORKSPACE_DATA_DIR = mkdtempSync(join(tmpdir(), "pw-ping-"));

const { pingDatabase } = await import("../src/persistence/index.ts");

test("pingDatabase reads the open sqlite connection", () => {
  assert.equal(pingDatabase(), true);
});
