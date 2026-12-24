import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb } from "../src/db.ts";
import { createWallets } from "../src/wallet.ts";

const pepper = "p".repeat(32);
const PHONE = "+12025550101";

test("sign up once, with a real PIN", async () => {
  const wallets = createWallets(openDb(":memory:"), pepper);
  assert.equal(await wallets.signUp(PHONE, "1234"), "trivial");
  assert.ok(typeof (await wallets.signUp(PHONE, "4071")) !== "string");
  assert.equal(await wallets.signUp(PHONE, "5802"), "exists");
  assert.equal((await wallets.unlock("+13035550102", "4071")).ok, false);
});

test("five wrong PINs lock, the lock survives a restart, and delays grow", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tuckdial-w-"));
  const path = join(dir, "db");
  let now = 1_000_000;
  let db = openDb(path);
  let wallets = createWallets(db, pepper, () => now);
  await wallets.signUp(PHONE, "4071");
  for (let i = 1; i <= 4; i++) {
    assert.deepEqual(await wallets.unlock(PHONE, "9035"), { ok: false, reason: "wrong", left: 5 - i });
  }
  const fifth = await wallets.unlock(PHONE, "9035");
  assert.ok(!fifth.ok && fifth.reason === "locked");
  db.close();

  db = openDb(path);
  wallets = createWallets(db, pepper, () => now);
  const blocked = await wallets.unlock(PHONE, "4071");
  assert.ok(!blocked.ok && blocked.reason === "locked", "right PIN is refused while locked");

  now = fifth.until + 1;
  const sixth = await wallets.unlock(PHONE, "9035");
  assert.ok(!sixth.ok && sixth.reason === "locked");
  assert.ok(sixth.until - now > fifth.until - 1_000_000);
  now = sixth.until + 1;
  assert.equal((await wallets.unlock(PHONE, "4071")).ok, true);
  assert.equal(wallets.byPhone(PHONE)!.fails, 0);
  db.close();
  rmSync(dir, { recursive: true });
});

test("parallel guesses cannot get past the limit", async () => {
  const wallets = createWallets(openDb(":memory:"), pepper);
  await wallets.signUp(PHONE, "4071");
  const guesses = ["9035", "9036", "9037", "9038", "9039", "9040", "9041", "4071"];
  const results = await Promise.all(guesses.map((pin) => wallets.unlock(PHONE, pin)));
  assert.ok(results.every((r) => !r.ok), "the eighth guess was right but arrived after the lock");
});

test("changing the PIN re-wraps the same key", async () => {
  const wallets = createWallets(openDb(":memory:"), pepper);
  await wallets.signUp(PHONE, "4071");
  const before = await wallets.unlock(PHONE, "4071");
  assert.equal(await wallets.changePin(PHONE, "4071", "0000"), "trivial");
  assert.equal(await wallets.changePin(PHONE, "4071", "5802"), "changed");
  assert.equal((await wallets.unlock(PHONE, "4071")).ok, false);
  const after = await wallets.unlock(PHONE, "5802");
  assert.ok(before.ok && after.ok);
  assert.equal(after.account.address, before.account.address);
});
