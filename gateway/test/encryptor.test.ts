import assert from "node:assert/strict";
import { test } from "node:test";
import { createEncryptor } from "../src/encryptor.ts";

const fake = (body: string) =>
  new URL(`data:text/javascript,${encodeURIComponent(`import { parentPort } from "node:worker_threads"; parentPort.on("message", (m) => { ${body} });`)}`);
const user = "0x0000000000000000000000000000000000000001";

test("slow encryption does not hold up the gateway", async () => {
  const e = createEncryptor({ rpcUrl: "" }, fake(`const end = Date.now() + 600; while (Date.now() < end); parentPort.postMessage({ id: m.id, handle: "0x" + m.amount.toString(16), proof: "0x" });`));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 20);
  const [a, b] = await Promise.all([e.encrypt(user, user, 10n), e.encrypt(user, user, 11n)]);
  clearInterval(timer);
  assert.deepEqual([a.handle, b.handle], ["0xa", "0xb"]);
  assert.ok(ticks > 20, `only ${ticks} ticks`);
  await e.close();
});

test("a crashed or stuck thread fails its job and the next job gets a new thread", async () => {
  const e = createEncryptor({ rpcUrl: "" }, fake(`if (m.amount === 1n) process.exit(1); if (m.amount === 3n) while (true); parentPort.postMessage({ id: m.id, handle: "0x2", proof: "0x" });`), 1500);
  await assert.rejects(e.encrypt(user, user, 1n), /stopped/);
  assert.equal((await e.encrypt(user, user, 2n)).handle, "0x2");
  await assert.rejects(e.encrypt(user, user, 3n), /stopped/);
  assert.equal((await e.encrypt(user, user, 2n)).handle, "0x2");
  await e.close();
});
