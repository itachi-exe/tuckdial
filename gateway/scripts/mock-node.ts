// Starts a local Hardhat FHEVM node and deploys the contracts to it. Used by tests and the end-to-end script.
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { privateKeyToAccount } from "viem/accounts";
import { hardhat } from "viem/chains";
import { loadConfig } from "../src/config.ts";
import { deploy } from "./deploy.ts";

export const freePort = () =>
  new Promise<number>((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });

export async function startMockNode() {
  const port = await freePort();
  const rpcUrl = `http://127.0.0.1:${port}`;
  const contracts = fileURLToPath(new URL("../../contracts", import.meta.url));
  const child = spawn("node_modules/.bin/hardhat", ["node", "--port", String(port)], { cwd: contracts, stdio: "ignore", detached: true });
  const dir = mkdtempSync(join(tmpdir(), "tuckdial-"));
  const stop = () => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {}
    rmSync(dir, { recursive: true, force: true });
  };
  process.once("exit", stop);
  const rpc = async (method: string, params: unknown[] = []) => {
    const res = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    return ((await res.json()) as { result: unknown }).result;
  };
  for (let i = 0; ; i++) {
    try {
      await rpc("eth_chainId");
      break;
    } catch (error) {
      if (i > 120) throw error;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  const env = { RPC_URL: rpcUrl, DEPLOYMENT_FILE: join(dir, "deployment.json"), DB_PATH: join(dir, "tuckdial.db") };
  const config = loadConfig(env);
  await deploy({
    rpcUrl,
    chain: hardhat,
    key: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    claimSigner: privateKeyToAccount(config.claimKey).address,
    out: env.DEPLOYMENT_FILE,
  });
  return { env, dir, rpc, stop };
}
