// The whole demo on this machine: local FHEVM node, gateway and website. Ctrl+C stops all of it.
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freePort, startMockNode } from "./mock-node.ts";

const webDir = fileURLToPath(new URL("../../web", import.meta.url));
const gatewayDir = fileURLToPath(new URL("..", import.meta.url));
const webPort = Number(process.env.WEB_PORT ?? 4173);

const node = await startMockNode();
const port = await freePort();
const children: ChildProcess[] = [];
let stopping = false;
function stop(code: number) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill("SIGTERM");
  node.stop();
  process.exit(code);
}
function run(cwd: string, args: string[], env: Record<string, string | undefined>) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: "inherit" });
  child.on("exit", (code) => stop(code ?? 1));
  children.push(child);
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stop(0));

// Mock mode only: nothing from the caller's environment or a .env file reaches the gateway.
run(gatewayDir, ["--import", "tsx", "src/main.ts"], { PATH: process.env.PATH, ...node.env, PORT: String(port) });
// Only open the website once the gateway answers, so the first visit never finds it missing.
for (let i = 0; ; i++) {
  if (await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false)) break;
  if (i > 120) stop(1);
  await new Promise((r) => setTimeout(r, 500));
}
run(webDir, ["node_modules/vite/bin/vite.js", "preview", "--port", String(webPort), "--strictPort"], {
  PATH: process.env.PATH,
  GATEWAY_URL: `http://127.0.0.1:${port}`,
});
console.log(`\nTuckdial demo (local test chain): http://127.0.0.1:${webPort}\n`);
