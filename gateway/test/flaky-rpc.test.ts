import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { startMockNode } from "../scripts/mock-node.ts";
import { createChain } from "../src/chain.ts";
import { loadConfig } from "../src/config.ts";

test("sends survive an RPC that drops requests and replies, and never pay twice", async () => {
  const node = await startMockNode();
  let sends = 0;
  // Of every three sends: one never arrives, one arrives but its reply is lost, one works.
  const proxy = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString();
    const turn = body.includes("eth_sendRawTransaction") ? sends++ % 3 : 2;
    const forward = () => fetch(node.env.RPC_URL!, { method: "POST", headers: { "content-type": "application/json" }, body }).then((r) => r.text());
    const fail = () => res.writeHead(400, { "content-type": "application/json" }).end('{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"busy"}}');
    if (turn === 0) return void fail();
    const reply = await forward();
    if (turn === 1) return void fail();
    res.writeHead(200, { "content-type": "application/json" }).end(reply);
  });
  await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
  const { port } = proxy.address() as { port: number };
  const chain = await createChain(loadConfig({ ...node.env, RPC_URL: `http://127.0.0.1:${port}` }));
  try {
    const user = privateKeyToAccount(generatePrivateKey());
    await Promise.all([chain.fund(user.address, 5_000_000n), chain.topUp(user.address), chain.fund(user.address, 2_000_000n)]);
    assert.equal(await chain.balance(user), 7_000_000n);
    assert.ok(sends > 7, `only ${sends} sends`);
  } finally {
    await chain.close();
    proxy.closeAllConnections();
    proxy.close();
    node.stop();
  }
});
