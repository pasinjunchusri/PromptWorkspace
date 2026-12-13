// WP4 — credential round-trip.
//
// Linux uses the 0600 file store and always runs here. macOS (`security`) and
// Windows (DPAPI) are opt-in: a sandboxed/headless session has no login
// keychain, and the `security` CLI falls back to a blocking "Keychain Not
// Found" dialog instead of failing cleanly. Set PROMPTWORKSPACE_TEST_KEYCHAIN=1
// to run those against a real, unlocked keychain.
//
// Run:  PROMPTWORKSPACE_TEST_KEYCHAIN=1 node --test apps/engine/test/keychain.test.ts
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { storeSecret, readSecret, deleteSecret } from "../src/keychain.ts";

if (process.platform === "linux") {
  process.env.XDG_CONFIG_HOME = mkdtempSync(join(tmpdir(), "pw-keychain-"));
}

function skipUnlessStoreAvailable(t: { skip: (reason?: string) => void }): boolean {
  if (process.platform === "linux") return false;
  if (process.env.PROMPTWORKSPACE_TEST_KEYCHAIN !== "1") {
    t.skip(
      "set PROMPTWORKSPACE_TEST_KEYCHAIN=1 to run against a real OS keychain (avoids the blocking 'Keychain Not Found' dialog in sandboxed/headless runs)",
    );
    return true;
  }
  return false;
}

test("storeSecret/readSecret/deleteSecret round-trip through the credential store", async (t) => {
  if (skipUnlessStoreAvailable(t)) return;

  const ref = `test-${randomUUID()}`;
  try {
    storeSecret(ref, "s3cr3t-value");
    assert.equal(readSecret(ref), "s3cr3t-value", "the stored secret reads back verbatim");
  } finally {
    deleteSecret(ref);
  }

  assert.equal(readSecret(ref), null, "the entry is gone after delete");
});

test("readSecret returns null for a credential ref that was never stored", (t) => {
  if (skipUnlessStoreAvailable(t)) return;
  assert.equal(readSecret(`test-never-stored-${randomUUID()}`), null);
});
