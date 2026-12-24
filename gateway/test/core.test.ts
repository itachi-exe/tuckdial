import { test } from "node:test";
import assert from "node:assert/strict";
import { isTrivialPin, lockDelayMs, openKey, phoneBox, sealKey } from "../src/crypto.ts";
import { isSim, mask, parsePhone } from "../src/phone.ts";
import { formatAmount, parseAmount } from "../src/money.ts";

const pepper = "p".repeat(32);
const key = `0x${"ab".repeat(32)}` as const;

test("trivial PINs are rejected", () => {
  for (const pin of ["1234", "0000", "1111", "4321", "7890", "123456", "999999", "12", "1234567", "12a4"])
    assert.ok(isTrivialPin(pin), pin);
  for (const pin of ["2580", "4071", "903214"]) assert.ok(!isTrivialPin(pin), pin);
});

test("wallet key opens only with the same PIN, pepper and user", async () => {
  const sealed = await sealKey(key, "4071", pepper, "user-a");
  assert.equal(await openKey(sealed, "4071", pepper, "user-a"), key);
  assert.equal(await openKey(sealed, "4072", pepper, "user-a"), null);
  assert.equal(await openKey(sealed, "4071", "q".repeat(32), "user-a"), null);
  assert.equal(await openKey(sealed, "4071", pepper, "user-b"), null);
  assert.ok(!sealed.includes("ab".repeat(32)));
});

test("phone numbers are encrypted with a stable keyed index", () => {
  const box = phoneBox(pepper);
  const a = box.seal("+12025550101");
  assert.notEqual(a, box.seal("+12025550101"));
  assert.equal(box.open(a), "+12025550101");
  assert.equal(box.index("+12025550101"), box.index("+12025550101"));
  assert.notEqual(box.index("+12025550101"), phoneBox("q".repeat(32)).index("+12025550101"));
});

test("lock delay grows and is capped", () => {
  assert.equal(lockDelayMs(4), 0);
  assert.ok(lockDelayMs(5) > 0);
  assert.ok(lockDelayMs(6) > lockDelayMs(5));
  assert.equal(lockDelayMs(50), 24 * 3600_000);
});

test("phone parsing uses the configured region", () => {
  assert.equal(parsePhone("(202) 555-0101", "US"), "+12025550101");
  assert.equal(parsePhone("+1 202 555 0101", "GB"), "+12025550101");
  assert.equal(parsePhone("020 7946 0018", "GB"), "+442079460018");
  assert.equal(parsePhone("12", "US"), null);
  assert.equal(parsePhone("hello", "US"), null);
  assert.ok(isSim("+12025550101"));
  assert.ok(!isSim("+442079460018"));
  assert.equal(mask("+12025550101"), "..0101");
});

test("amounts are exact 6 decimal integers", () => {
  assert.equal(parseAmount("5"), 5_000_000n);
  assert.equal(parseAmount("0.25"), 250_000n);
  for (const bad of ["0", "-1", "1e3", "1.234", "abc", "", "1000001"]) assert.equal(parseAmount(bad), null, bad);
  assert.equal(formatAmount(5_250_000n), "5.25");
  assert.equal(formatAmount(0n), "0.00");
});
