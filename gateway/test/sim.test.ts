import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startMockNode } from "../scripts/mock-node.ts";
import { createApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createGateway, type Gateway } from "../src/gateway.ts";
import { isSim } from "../src/phone.ts";

let node: Awaited<ReturnType<typeof startMockNode>>;
let gw: Gateway;
let app: ReturnType<typeof createApp>;

before(async () => {
  node = await startMockNode();
  gw = await createGateway(loadConfig({ ...node.env, SIM_ORIGINS: "http://localhost:3000" }));
  app = createApp(gw);
});
after(async () => {
  await gw.close();
  node.stop();
});

async function call(path: string, token?: string, body?: unknown) {
  const res = await app.request(path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as any };
}
const newSession = async () => (await call("/api/sim/sessions", undefined, {})).json as { token: string; phones: string[] };

test("sessions get their own reserved numbers and are labelled mock", async () => {
  const a = await newSession();
  const b = await newSession();
  assert.equal(a.phones.length, 3);
  assert.ok([...a.phones, ...b.phones].every(isSim));
  assert.equal(new Set([...a.phones, ...b.phones]).size, 6);
  const health = await call("/api/health");
  assert.equal(health.json.chain, "mock");
  assert.equal(health.json.messaging, "mock");
  assert.equal((a as any).chain, "mock");
});

test("a session cannot act for another phone", async () => {
  const a = await newSession();
  const b = await newSession();
  for (const [path, body] of [
    ["/api/sim/ussd", { phone: b.phones[0] }],
    ["/api/sim/sms", { phone: b.phones[0], message: "HELP" }],
    ["/api/sim/fund", { phone: b.phones[0] }],
    [`/api/sim/outbox?phone=${encodeURIComponent(b.phones[0]!)}`, undefined],
    [`/api/sim/public?phone=${encodeURIComponent(b.phones[0]!)}`, undefined],
    ["/api/sim/sms", { phone: "+442079460018", message: "HELP" }],
  ] as const) {
    assert.equal((await call(path, a.token, body)).status, 403, path);
    assert.equal((await call(path, undefined, body)).status, 401, path);
  }
});

test("a USSD session is started and continued one entry at a time", async () => {
  const { token, phones } = await newSession();
  const phone = phones[0]!;
  const first = await call("/api/sim/ussd", token, { phone });
  assert.equal(first.json.done, false);
  assert.match(first.json.screen, /Create a PIN/);
  const { sessionId } = first.json;
  assert.equal((await call("/api/sim/ussd", token, { phone, sessionId, input: "4*4" })).status, 400);
  await call("/api/sim/ussd", token, { phone, sessionId, input: "4071" });
  const last = await call("/api/sim/ussd", token, { phone, sessionId, input: "4071" });
  assert.equal(last.json.done, true);
  assert.match(last.json.screen, /ready/);
  assert.equal((await call("/api/sim/ussd", token, { phone, sessionId, input: "1" })).status, 410);
});

test("hanging up frees the USSD session", async () => {
  const { token, phones } = await newSession();
  const phone = phones[0]!;
  for (let i = 0; i < 8; i++) {
    const open = await call("/api/sim/ussd", token, { phone });
    assert.equal(open.status, 200, `dial ${i + 1}`);
    const { sessionId } = open.json;
    assert.equal((await call("/api/sim/ussd", token, { phone, sessionId, end: true })).json.done, true);
    assert.equal((await call("/api/sim/ussd", token, { phone, sessionId, input: "1" })).status, 410);
  }
});

test("test money is limited per phone and needs a wallet", async () => {
  const { token, phones } = await newSession();
  const phone = phones[0]!;
  assert.equal((await call("/api/sim/fund", token, { phone })).status, 409);
  await gw.wallets.signUp(phone, "4071");
  for (let i = 0; i < 3; i++) assert.equal((await call("/api/sim/fund", token, { phone })).status, 200);
  assert.equal((await call("/api/sim/fund", token, { phone })).status, 429);
});

test("requests are rate limited per session", async () => {
  const { token, phones } = await newSession();
  let status = 200;
  for (let i = 0; i < 200 && status === 200; i++) {
    status = (await call(`/api/sim/outbox?phone=${encodeURIComponent(phones[0]!)}`, token)).status;
  }
  assert.equal(status, 429);
});

test("new sessions are rate limited and cross-origin access is explicit", async () => {
  let status = 200;
  for (let i = 0; i < 100 && status === 200; i++) status = (await call("/api/sim/sessions", undefined, {})).status;
  assert.equal(status, 429);
  const preflight = (origin: string) =>
    app.request("/api/sim/ussd", { method: "OPTIONS", headers: { origin, "access-control-request-method": "POST" } });
  assert.equal((await preflight("http://localhost:3000")).headers.get("access-control-allow-origin"), "http://localhost:3000");
  assert.equal((await preflight("http://evil.example")).headers.get("access-control-allow-origin"), null);
});
