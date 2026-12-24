// Three simulated phones over the real HTTP API, mock mode: a local FHEVM node and a gateway process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freePort, startMockNode } from "./mock-node.ts";

const node = await startMockNode();
const port = await freePort();
const gateway = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { PATH: process.env.PATH, ...node.env, PORT: String(port) },
  stdio: ["ignore", "pipe", "inherit"],
});
let output = "";
gateway.stdout.on("data", (chunk) => (output += chunk));
const base = `http://127.0.0.1:${port}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const step = (text: string) => console.log(`ok  ${text}`);

try {
  for (let i = 0; !output.includes("tuckdial gateway on"); i++) {
    if (i > 200 || gateway.exitCode !== null) throw new Error("gateway did not start");
    await sleep(100);
  }
  let token = "";
  const call = async (path: string, body?: unknown): Promise<any> => {
    const res = await fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert.equal(res.status, 200, `${path} returned ${res.status}`);
    return res.json();
  };
  const session = await call("/api/sim/sessions", {});
  token = session.token;
  const [alice, bob, carl] = session.phones as [string, string, string];
  assert.equal(session.chain, "mock");
  step("got three simulated phones (mock mode)");

  const dial = async (phone: string, ...entries: string[]): Promise<string> => {
    let reply = await call("/api/sim/ussd", { phone });
    for (const input of entries) reply = await call("/api/sim/ussd", { phone, sessionId: reply.sessionId, input });
    assert.equal(reply.done, true, reply.screen);
    return reply.screen;
  };
  const inbox = async (phone: string): Promise<string[]> =>
    (await call(`/api/sim/outbox?phone=${encodeURIComponent(phone)}`)).messages.map((m: { text: string }) => m.text);
  const waitFor = async (phone: string, wanted: RegExp) => {
    for (let i = 0; i < 300; i++) {
      if ((await inbox(phone)).some((t) => wanted.test(t))) return;
      await sleep(100);
    }
    assert.fail(`no text matching ${wanted} arrived`);
  };
  const balance = async (phone: string, pin: string) => (await dial(phone, "1", pin)).match(/Balance: ([\d.]+)/)?.[1];

  assert.match(await dial(alice, "4071", "4071"), /ready/);
  assert.match(await dial(bob, "5802", "5802"), /ready/);
  step("two phones signed up");

  assert.equal((await call("/api/sim/fund", { phone: alice })).amount, "100.00");
  assert.equal(await balance(alice, "4071"), "100.00");
  step("first phone funded with 100.00 test dollars");

  assert.match(await dial(alice, "2", bob, "25.50", "1", "4071"), /Sending/);
  await waitFor(alice, /you sent 25\.50/);
  await waitFor(bob, /sent you 25\.50/);
  step("sent 25.50 to a member, both got texts");

  assert.match(await dial(alice, "2", carl, "10", "1", "4071"), /Sending/);
  await waitFor(carl, /sent you money/);
  assert.equal(await balance(alice, "4071"), "64.50");
  step("sent 10.00 to a number with no wallet, claim is waiting");

  assert.match(await dial(alice, "3", "4071"), new RegExp(`Sent 10\\.00 \\.\\.${carl.slice(-4)} unclaimed`));
  assert.match(await dial(carl, "6193", "6193"), /ready/);
  await waitFor(carl, /is in your wallet/);
  step("third phone joined and the claim was released");

  await call("/api/sim/sms", { phone: bob, message: `SEND 100 ${alice} 5802` });
  await waitFor(bob, /not enough money/);
  step("sending more than the balance says not enough money");

  assert.equal(await balance(alice, "4071"), "64.50");
  assert.equal(await balance(bob, "5802"), "25.50");
  assert.equal(await balance(carl, "6193"), "10.00");
  step("balances: 64.50, 25.50, 10.00");

  const recent = await dial(alice, "3", "4071");
  assert.equal(recent, `Sent 10.00 ..${carl.slice(-4)}\nSent 25.50 ..${bob.slice(-4)}`);
  assert.equal(await dial(carl, "3", "6193"), `Got 10.00 ..${alice.slice(-4)}`);
  step("recent payments are correct");

  const seen = await call(`/api/sim/public?phone=${encodeURIComponent(alice)}`);
  assert.ok(seen.payments.length >= 2);
  for (const p of seen.payments) assert.match(p.txHash, /^0x[0-9a-f]{64}$/);
  const text = JSON.stringify(seen);
  for (const secret of [alice, bob, carl, "25.50", "25500000", "10.00"]) assert.ok(!text.includes(secret), "public view leaked");
  step("public view shows hashes, addresses and handles only");

  // Strict on shape: every line the gateway prints is a log record of a fixed event name, a random ID and an error class.
  for (const line of output.split("\n").filter((l) => l && !l.startsWith("tuckdial gateway on"))) {
    assert.match(
      line,
      /^\{"at":"[0-9T:.-]+Z","event":"[a-z_]+"(,"id":"([0-9a-f-]{36}|\d{1,6})")?(,"error":"[A-Za-z]+")?\}$/,
      `unexpected gateway output: ${line}`,
    );
  }
  step("gateway printed only fixed-shape log records");
  console.log("e2e passed (mock mode)");
} finally {
  gateway.kill("SIGTERM");
  await new Promise((r) => gateway.once("exit", r));
  node.stop();
}
process.exit(0);
