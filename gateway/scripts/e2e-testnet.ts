// Real transactions on BSC testnet, driven through the same API the simulator uses. Needs a filled .env.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freePort } from "./mock-node.ts";

const port = await freePort();
const gateway = spawn(process.execPath, ["--env-file=.env", "--import", "tsx", "src/main.ts"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { PATH: process.env.PATH, PORT: String(port) },
  stdio: ["ignore", "pipe", "inherit"],
});
let output = "";
gateway.stdout.on("data", (chunk) => (output += chunk));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let last = Date.now();
const step = (text: string) => {
  console.log(`ok  ${text} (${((Date.now() - last) / 1000).toFixed(1)}s)`);
  last = Date.now();
};
let token = "";
const call = async (path: string, body?: unknown): Promise<any> => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, 200, `${path} returned ${res.status} ${JSON.stringify(data)}`);
  return data;
};
// Real encryption must never make other callers wait.
let slowest = 0;
const probe = setInterval(async () => {
  const from = Date.now();
  await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.text(), () => {});
  slowest = Math.max(slowest, Date.now() - from);
}, 500);
const texts = async (phone: string): Promise<string[]> =>
  (await call(`/api/sim/outbox?phone=${encodeURIComponent(phone)}`)).messages.map((m: { text: string }) => m.text);
const dial = async (phone: string, ...entries: string[]): Promise<string> => {
  let reply = await call("/api/sim/ussd", { phone });
  for (const input of entries) reply = await call("/api/sim/ussd", { phone, sessionId: reply.sessionId, input });
  return reply.screen;
};
const waitFor = async (phone: string, wanted: RegExp) => {
  for (let i = 0; i < 90; i++) {
    if ((await texts(phone)).some((t) => wanted.test(t))) return;
    await sleep(2000);
  }
  assert.fail(`no text matching ${wanted}; got ${JSON.stringify(await texts(phone))}`);
};
/** Decryption can outlast one menu reply, in which case the balance comes as a text. */
const balance = async (phone: string, pin: string, wanted: string) => {
  const screen = await dial(phone, "1", pin);
  if (screen.includes(wanted)) return;
  console.log(`    menu said: ${screen.replace(/\n/g, " / ")}`);
  await waitFor(phone, new RegExp(wanted.replace(".", "\\.")));
};

try {
  for (let i = 0; !output.includes("tuckdial gateway on"); i++) {
    if (i > 300 || gateway.exitCode !== null) throw new Error("gateway did not start");
    await sleep(100);
  }
  const session = await call("/api/sim/sessions", {});
  token = session.token;
  const [alice, bob, carl] = session.phones as [string, string, string];
  assert.equal(session.chain, "live");
  assert.match(await dial(alice, "4071", "4071"), /ready/);
  assert.match(await dial(bob, "5802", "5802"), /ready/);
  step("two phones signed up");
  console.log(`    fund tx ${(await call("/api/sim/fund", { phone: alice })).txHash}`);
  step("funded with 100.00 test dollars");
  await balance(alice, "4071", "100.00");
  step("balance decrypted: 100.00");
  console.log(`    menu said: ${(await dial(alice, "2", bob, "25.50", "1", "4071")).replace(/\n/g, " / ")}`);
  await waitFor(alice, /you sent 25\.50/);
  await waitFor(bob, /sent you 25\.50/);
  step("25.50 sent to a member");
  await dial(alice, "2", carl, "10", "1", "4071");
  await waitFor(carl, /sent you money/);
  step("10.00 held for a number with no wallet");
  assert.match(await dial(carl, "6193", "6193"), /ready/);
  await waitFor(carl, /is in your wallet/);
  step("third phone joined and got the held money");
  await balance(alice, "4071", "64.50");
  await balance(bob, "5802", "25.50");
  await balance(carl, "6193", "10.00");
  step("final balances 64.50, 25.50, 10.00");
  const seen = await call(`/api/sim/public?phone=${encodeURIComponent(alice)}`);
  assert.equal(seen.chainId, 97);
  for (const p of seen.payments) console.log(`    ${p.kind}: ${seen.explorer}${p.txHash}${p.release ? `\n    release: ${seen.explorer}${p.release.txHash}` : ""}`);
  console.log(`    slowest health check while payments ran: ${slowest} ms`);
  assert.ok(slowest < 3000, "the gateway stalled");
  console.log("e2e passed (BSC testnet)");
} finally {
  clearInterval(probe);
  console.log(output);
  gateway.kill("SIGTERM");
  await new Promise((r) => (gateway.exitCode === null ? gateway.once("exit", r) : r(0)));
}
process.exit(0);
