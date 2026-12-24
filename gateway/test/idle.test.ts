import { test } from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { startMockNode } from "../scripts/mock-node.ts";
import { loadConfig } from "../src/config.ts";
import { createChain } from "../src/chain.ts";

// The local node only mines when something happens, so its clock falls behind on a quiet demo.
test("a balance still decrypts after the local chain has been idle", { timeout: 120_000 }, async () => {
  const node = await startMockNode();
  const chain = await createChain(loadConfig(node.env));
  try {
    const account = privateKeyToAccount(generatePrivateKey());
    await chain.fund(account.address, 5_000_000n);
    const { timestamp } = (await node.rpc("eth_getBlockByNumber", ["latest", false])) as { timestamp: string };
    await new Promise((r) => setTimeout(r, Math.max(0, Number(timestamp) * 1000 - Date.now()) + 5000));
    assert.equal(await chain.balance(account), 5_000_000n);
  } finally {
    chain.close();
    node.stop();
  }
});
