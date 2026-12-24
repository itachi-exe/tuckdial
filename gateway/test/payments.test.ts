import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startMockNode } from "../scripts/mock-node.ts";
import { loadConfig } from "../src/config.ts";
import { createGateway, type Gateway } from "../src/gateway.ts";

const ALICE = "+12025550101";
const BOB = "+13035550102";
const CARL = "+14045550103";
const USD = 1_000_000n;

let node: Awaited<ReturnType<typeof startMockNode>>;
let gw: Gateway;
const open = () => createGateway(loadConfig(node.env));

before(async () => {
  node = await startMockNode();
  gw = await open();
});
after(async () => {
  await gw.close();
  node.stop();
});

const texts = (phone: string) => gw.messaging.outbox.filter((m) => m.to === phone).map((m) => m.text);
async function join(phone: string, pin: string, funds = 0n) {
  const user = await gw.wallets.signUp(phone, pin);
  assert.ok(typeof user !== "string");
  if (funds) await gw.chain.fund(user.address, funds);
  return user;
}
async function session(phone: string, pin: string) {
  const s = await gw.wallets.unlock(phone, pin);
  assert.ok(s.ok, "unlock");
  return s;
}
const balance = async (phone: string, pin: string) => {
  const s = await session(phone, pin);
  return gw.payments.balance(s.user, s.account);
};
async function send(phone: string, pin: string, to: string, amount: bigint, requestId: string) {
  const s = await session(phone, pin);
  const result = gw.payments.send(s.user, s.account, to, amount, requestId);
  await gw.payments.idle();
  return result;
}

test("send to a member moves exactly the amount", async () => {
  await join(ALICE, "4071", 100n * USD);
  await join(BOB, "5802");
  assert.equal(await send(ALICE, "4071", BOB, 30n * USD, "r1"), "queued");
  assert.equal(await balance(ALICE, "4071"), 70n * USD);
  assert.equal(await balance(BOB, "5802"), 30n * USD);
  assert.match(texts(ALICE).at(-1)!, /you sent 30\.00 to \.\.0102/);
  assert.match(texts(BOB).at(-1)!, /\.\.0101 sent you 30\.00/);
});

test("not enough money is reported even though the transaction succeeds", async () => {
  const before = texts(BOB).length;
  await send(ALICE, "4071", BOB, 71n * USD, "r2");
  assert.match(texts(ALICE).at(-1)!, /not enough money/);
  assert.equal(texts(BOB).length, before);
  assert.equal(await balance(ALICE, "4071"), 70n * USD);
  const s = await session(ALICE, "4071");
  const [latest] = await gw.payments.history(s.user, s.account);
  assert.equal(latest!.status, "failed");
});

test("the same request twice sends once", async () => {
  const s = await session(ALICE, "4071");
  assert.equal(gw.payments.send(s.user, s.account, BOB, 5n * USD, "dup"), "queued");
  assert.equal(gw.payments.send(s.user, s.account, BOB, 5n * USD, "dup"), "queued");
  assert.equal(gw.payments.send(s.user, s.account, BOB, 5n * USD, "other"), "busy");
  await gw.payments.idle();
  assert.equal(await send(ALICE, "4071", BOB, 5n * USD, "dup"), "queued");
  assert.equal(await balance(ALICE, "4071"), 65n * USD);
});

test("send to a non-member who then joins", async () => {
  await send(ALICE, "4071", CARL, 12n * USD, "r3");
  assert.equal(await balance(ALICE, "4071"), 53n * USD);
  assert.match(texts(CARL).at(-1)!, /\.\.0101 sent you money/);
  await join(CARL, "6193");
  await gw.payments.tick();
  assert.equal(await balance(CARL, "6193"), 12n * USD);
  const c = await session(CARL, "6193");
  const [got] = await gw.payments.history(c.user, c.account);
  assert.deepEqual(got, { direction: "received", other: "..0101", amount: 12n * USD, status: "done" });
});

test("a claim nobody takes is returned after it expires", async () => {
  await send(ALICE, "4071", "+15035550104", 3n * USD, "r4");
  assert.equal(await balance(ALICE, "4071"), 50n * USD);
  await node.rpc("evm_increaseTime", [8 * 86400]);
  await node.rpc("evm_mine");
  await gw.payments.tick();
  assert.equal(await balance(ALICE, "4071"), 53n * USD);
  assert.match(texts(ALICE).at(-1)!, /back in your wallet/);
});

test("a claim the sender cannot pay is never announced to the recipient", async () => {
  await send(ALICE, "4071", "+16025550105", 9999n * USD, "r5");
  assert.equal(texts("+16025550105").length, 0);
  assert.match(texts(ALICE).at(-1)!, /not enough money/);
});

test("restart after signing sends exactly once, and the result is verified later", async () => {
  const s = await session(ALICE, "4071");
  // Stop the chain from mining, so the process can die with a signed transaction still queued.
  await node.rpc("evm_setAutomine", [false]);
  gw.payments.send(s.user, s.account, BOB, 7n * USD, "restart");
  while (!gw.db.get("SELECT 1 FROM payments WHERE status='signed'")) await new Promise((r) => setTimeout(r, 100));
  const old = gw;
  gw = await open(); // the old instance is abandoned; it holds nothing the new one needs
  await node.rpc("evm_setAutomine", [true]);
  await node.rpc("evm_mine");
  await gw.payments.idle();
  await old.payments.idle();
  assert.equal(await balance(ALICE, "4071"), 46n * USD);
  assert.equal(await balance(BOB, "5802"), 42n * USD);
  const again = await session(ALICE, "4071");
  const [latest] = await gw.payments.history(again.user, again.account);
  assert.deepEqual([latest!.status, latest!.amount], ["done", 7n * USD]);
});

test("restart before signing fails closed and says so", async () => {
  const s = await session(ALICE, "4071");
  gw.payments.send(s.user, s.account, BOB, 1n * USD, "early");
  const old = gw;
  gw = await open(); // recover() runs before the old instance has signed anything
  await gw.payments.idle();
  assert.match(texts(ALICE).at(-1)!, /was not sent/);
  await old.payments.idle();
  assert.equal(await balance(ALICE, "4071"), 46n * USD);
});

test("restart while verifying does not leave the wallet stuck", async () => {
  const s = await session(ALICE, "4071");
  gw.chain.decrypt = () => new Promise<bigint[]>(() => {}); // the process dies mid-decryption
  gw.payments.send(s.user, s.account, BOB, 2n * USD, "verify-crash");
  while (!gw.db.get("SELECT 1 FROM payments WHERE status='signed' AND handle IS NOT NULL")) await new Promise((r) => setTimeout(r, 100));
  gw = await open();
  await gw.payments.idle();
  assert.equal(gw.db.all("SELECT 1 FROM payments WHERE status IN ('preparing','signed')").length, 0);
  assert.equal(await balance(ALICE, "4071"), 44n * USD);
  assert.equal(await send(ALICE, "4071", BOB, 1n * USD, "after-crash"), "queued");
});

test("an unverified claim never tells anyone that money arrived or came back", async () => {
  const s = await session(ALICE, "4071");
  const joiner = "+17025550106";
  const idle = "+18025550107";
  for (const [to, id] of [[joiner, "unv-1"], [idle, "unv-2"]] as const) {
    const real = gw.chain.decrypt;
    gw.chain.decrypt = () => Promise.reject(new Error("relayer down"));
    gw.payments.send(s.user, s.account, to, 9999n * USD, id); // more than the balance, so nothing moved
    await gw.payments.idle();
    gw.chain.decrypt = real;
  }
  await join(joiner, "7316");
  await gw.payments.tick();
  assert.doesNotMatch(texts(joiner).at(-1)!, /money .*in your wallet/);
  assert.match(texts(joiner).at(-1)!, /check your balance/);
  await node.rpc("evm_increaseTime", [8 * 86400]);
  await node.rpc("evm_mine");
  await gw.payments.tick();
  assert.doesNotMatch(texts(ALICE).at(-1)!, /money is back/);
  assert.match(texts(ALICE).at(-1)!, /check your balance/);
});

test("a simulated phone cannot pay a real number", async () => {
  const s = await session(ALICE, "4071");
  assert.equal(gw.payments.send(s.user, s.account, "+442079460018", USD, "r6"), "blocked");
  assert.equal(gw.payments.send(s.user, s.account, ALICE, USD, "r7"), "self");
});
