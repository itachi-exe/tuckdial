import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createGateway } from "./gateway.ts";
import { log } from "./log.ts";

const config = loadConfig();
const gateway = await createGateway(config);
const server = serve({ fetch: createApp(gateway).fetch, port: config.port, hostname: config.host }, ({ port }) =>
  console.log(`tuckdial gateway on http://${config.host}:${port} (chain: ${config.chainMode}, messaging: ${config.messagingMode})`),
);

// Retries stuck payments and texts, releases claims and returns expired ones.
const timer = setInterval(() => void gateway.payments.tick().catch((error) => log("tick_failed", undefined, error)), 5000);
void gateway.payments.tick().catch((error) => log("tick_failed", undefined, error));

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, async () => {
    clearInterval(timer);
    server.close();
    await gateway.close();
    process.exit(0);
  });
}
