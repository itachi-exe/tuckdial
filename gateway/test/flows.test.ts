import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { startMockNode } from "../scripts/mock-node.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createGateway, type Gateway } from "../src/gateway.ts";

const SECRET = "test-webhook-secret-000000000000";
const ALICE = "+12025550101";
const BOB = "+13035550102";
const CARL = "+14045550103";
// Distinctive values, so the leak scan cannot match them by accident.
const PINS = ["739154", "582936", "640281", "918374"];
const [ALICE_PIN, BOB_PIN, CARL_PIN, NEW_PIN] = PINS as [string, string, string, string];

let node: Awaited<ReturnType<typeof startMockNode>>;
let gw: Gateway;
let app: ReturnType<typeof createApp>;
const logs: string[] = [];
const original = { log: console.log, error: console.error, warn: console.warn };

before(async () => {
  node = await startMockNode();
  for (const k of ["log", "error", "warn"] as const) console[k] = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
  gw = await createGateway(loadConfig({ ...node.env, WEBHOOK_SECRET: SECRET }));
  app = createApp(gw);
});
after(async () => {
  Object.assign(console, original);
  await gw.close();
  node.stop();
});

const post = async (path: string, form: Record<string, string>) => {
  const res = await app.request(path, { method: "POST", body: new URLSearchParams(form) });
  return { status: res.status, body: await res.text() };
};
let calls = 0;
async function ussd(phone: string, text: string, sessionId = `s${++calls}`) {
  const r = await post(`/webhooks/ussd?key=${SECRET}`, { phoneNumber: phone, text, sessionId, serviceCode: "*384*000#" });
  assert.equal(r.status, 200);
  assert.ok(r.body.length <= 164, `screen too long: ${r.body}`); // "CON " plus 160 characters
  return r.body;
}
/** Dials like a person: one screen per entry, the text accumulating. */
async function dial(phone: string, ...entries: string[]) {
  const id = `s${++calls}`;
  const screens = [await ussd(phone, "", id)];
  for (let i = 1; i <= entries.length; i++) screens.push(await ussd(phone, entries.slice(0, i).join("*"), id));
  await gw.payments.idle();
  return screens;
}
let messageId = 0;
async function sms(phone: string, text: string, id = `m${++messageId}`) {
  const before = gw.messaging.outbox.length;
  const r = await post(`/webhooks/sms?key=${SECRET}`, { from: phone, text, id });
  assert.equal(r.status, 200);
  await gw.payments.idle();
  return gw.messaging.outbox.slice(before).filter((m) => m.to === phone).map((m) => m.text);
}
const inbox = (phone: string) => gw.messaging.outbox.filter((m) => m.to === phone).map((m) => m.text);
async function fund(phone: string, amount: bigint) {
  await gw.chain.fund(gw.wallets.byPhone(phone)!.address, amount);
}

test("webhooks refuse callers without the shared secret", async () => {
  for (const path of ["/webhooks/ussd", "/webhooks/sms", "/webhooks/ussd?key=wrong", `/webhooks/sms?key=${SECRET}x`]) {
    assert.equal((await post(path, { phoneNumber: ALICE, from: ALICE, text: "", sessionId: "x" })).status, 401);
  }
});

test("a new number creates a wallet over USSD", async () => {
  const screens = await dial(ALICE, ALICE_PIN, ALICE_PIN);
  assert.match(screens[0]!, /^CON .*PIN/s);
  assert.match(screens[1]!, /^CON .*again/is);
  assert.match(screens[2]!, /^END .*ready/is);
  assert.ok(gw.wallets.byPhone(ALICE));
  await dial(BOB, BOB_PIN, BOB_PIN);
});

test("sign-up rejects weak and mismatched PINs", async () => {
  assert.match((await dial("+15035550104", "1234"))[1]!, /^END .*easy/is);
  assert.match((await dial("+15035550104", "4071", "4072"))[2]!, /^END .*match/is);
  assert.equal(gw.wallets.byPhone("+15035550104"), undefined);
});

test("balance check and wrong PIN", async () => {
  await fund(ALICE, 4_321_090_000n);
  const [menu, ask, result] = await dial(ALICE, "1", ALICE_PIN);
  assert.match(menu!, /1 Check balance\n2 Send money\n3 Recent payments\n4 Change PIN/);
  assert.match(ask!, /^CON .*PIN/s);
  assert.match(result!, /^END .*4321\.09/s);
  assert.match((await dial(ALICE, "1", "000111"))[2]!, /^END Wrong PIN. 4 tries left/);
});

test("sending shows amount and recipient before asking for the PIN", async () => {
  const screens = await dial(ALICE, "2", "303-555-0102", "1234.56", "1", ALICE_PIN);
  assert.match(screens[3]!, /^CON Send 1234\.56 to \+13035550102\?\n1 Confirm\n2 Cancel/);
  assert.match(screens[4]!, /^CON .*PIN/s);
  assert.match(screens[5]!, /^END Sending. You'll get a text/);
  assert.match(inbox(BOB).at(-1)!, /1234\.56/);
  assert.match((await dial(ALICE, "2", BOB, "5", "2"))[4]!, /^END .*ancel/s);
  assert.match((await dial(ALICE, "2", "banana"))[2]!, /^END /);
  assert.match((await dial(ALICE, "2", BOB, "lots"))[3]!, /^END /);
});

test("a repeated webhook does not send twice", async () => {
  const id = "carrier-retry";
  for (const text of ["", "2", `2*${BOB}`, `2*${BOB}*10`, `2*${BOB}*10*1`]) await ussd(ALICE, text, id);
  const final = `2*${BOB}*10*1*${ALICE_PIN}`;
  const [a, b] = await Promise.all([ussd(ALICE, final, id), ussd(ALICE, final, id)]);
  assert.equal(a, b);
  await gw.payments.idle();
  assert.equal(await ussd(ALICE, final, id), a);
  await gw.payments.idle();
  const smsId = "sms-retry";
  await sms(ALICE, `SEND 1 ${BOB} ${ALICE_PIN}`, smsId);
  await sms(ALICE, `SEND 1 ${BOB} ${ALICE_PIN}`, smsId);
  assert.match((await sms(BOB, `BAL ${BOB_PIN}`))[0]!, /1245\.56/);
});

test("SMS commands: balance, send to a new number who then joins", async () => {
  assert.match((await sms(ALICE, `bal ${ALICE_PIN}`))[0]!, /3075\.53/);
  const replies = await sms(ALICE, `SEND 20 404 555 0103 ${ALICE_PIN}`);
  assert.ok(replies.some((t) => /you sent 20\.00 to \.\.0103/.test(t)));
  assert.match(inbox(CARL).at(-1)!, /sent you money.*\*384\*000#/);
  assert.match((await sms(CARL, `BAL ${CARL_PIN}`))[0]!, /No wallet/);
  await dial(CARL, CARL_PIN, CARL_PIN);
  assert.match((await dial(CARL, "1", CARL_PIN))[2]!, /20\.00/);
});

test("not enough money is said plainly", async () => {
  const replies = await sms(BOB, `SEND 999999 ${ALICE} ${BOB_PIN}`);
  assert.match(replies.at(-1)!, /not enough money/);
});

test("recent payments are listed for their owner", async () => {
  const [, , screen] = await dial(ALICE, "3", ALICE_PIN);
  assert.match(screen!, /^END Sent 20\.00 \.\.0103/);
});

test("HELP and unknown commands explain the SMS risk", async () => {
  for (const command of ["HELP", "what"]) {
    const [reply] = await sms(ALICE, command);
    assert.match(reply!, /sent messages/);
    assert.match(reply!, /\*384\*000#/);
    assert.ok(reply!.length <= 160, `${reply!.length}`);
  }
});

test("PIN change over USSD", async () => {
  assert.match((await dial(ALICE, "4", ALICE_PIN, NEW_PIN, "111222"))[4]!, /match/);
  assert.match((await dial(ALICE, "4", ALICE_PIN, NEW_PIN, NEW_PIN))[4]!, /^END PIN changed/);
  assert.match((await dial(ALICE, "1", ALICE_PIN))[2]!, /Wrong PIN/);
  assert.match((await dial(ALICE, "1", NEW_PIN))[2]!, /Balance/);
});

test("lockout is enforced on both channels", async () => {
  for (let i = 0; i < 5; i++) await sms(CARL, "BAL 111222");
  assert.match((await sms(CARL, `BAL ${CARL_PIN}`))[0]!, /locked/i);
  assert.match((await dial(CARL, "1", CARL_PIN))[2]!, /locked/i);
});

test("a slow balance check ends the session and texts the answer", async () => {
  const slow = createApp({ ...gw, config: { ...gw.config, ussdReplyMs: 0 } });
  const form = (text: string) =>
    slow.request(`/webhooks/ussd?key=${SECRET}`, {
      method: "POST",
      body: new URLSearchParams({ phoneNumber: BOB, text, sessionId: "slow" }),
    });
  await form("");
  await form("1");
  const before = inbox(BOB).length;
  assert.match(await (await form(`1*${BOB_PIN}`)).text(), /^END .*text/s);
  for (let i = 0; i < 100 && inbox(BOB).length === before; i++) await new Promise((r) => setTimeout(r, 50));
  assert.match(inbox(BOB).at(-1)!, /Balance/);
});

test("refund of an unclaimed payment and the simulator, inside the scanned run", async () => {
  await dial(ALICE, "2", "+15035550104", "8", "1", NEW_PIN);
  await node.rpc("evm_increaseTime", [8 * 86400]);
  await node.rpc("evm_mine");
  await gw.payments.tick();
  assert.match(inbox(ALICE).at(-1)!, /back in your wallet/);
  const json = async (path: string, token: string, body: unknown) =>
    (await app.request(path, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) })).json() as any;
  const { token, phones } = await json("/api/sim/sessions", "", {});
  const open = await json("/api/sim/ussd", token, { phone: phones[0] });
  for (const input of [NEW_PIN, NEW_PIN]) await json("/api/sim/ussd", token, { phone: phones[0], sessionId: open.sessionId, input });
  await json("/api/sim/sms", token, { phone: phones[0], message: `BAL ${NEW_PIN}` });
  assert.ok(inbox(phones[0]).some((t) => t.includes("Balance")));
});

test("logs and database files hold no PINs, amounts, messages or full numbers", async () => {
  await gw.payments.idle();
  gw.db.run("PRAGMA wal_checkpoint(FULL)");
  const stored = readdirSync(node.dir)
    .filter((f) => f.startsWith("tuckdial.db"))
    .map((f) => readFileSync(join(node.dir, f)).toString("latin1"))
    .join("");
  assert.ok(stored.length > 10_000 && logs.some((l) => l.includes("payment_done")), `the scan must be looking at real data: db ${stored.length}, logs ${logs.length}`);
  assert.equal(gw.db.all("SELECT 1 FROM payments WHERE raw_txs IS NOT NULL").length, 0);
  const secrets = [
    ...PINS,
    "4321.09", "4321090000", "1234.56", "1234560000", "3075.53",
    ALICE, BOB, CARL, "3035550102", "404 555 0103",
    `BAL ${ALICE_PIN}`, "SEND ", "Tuckdial: ", "sent you",
  ];
  for (const secret of secrets) {
    assert.ok(!logs.join("\n").includes(secret), `log contains ${secret}`);
    assert.ok(!stored.includes(secret), `database contains ${secret}`);
  }
});
