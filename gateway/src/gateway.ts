import { createChain } from "./chain.ts";
import type { Config } from "./config.ts";
import { openDb } from "./db.ts";
import { createMessaging } from "./messaging.ts";
import { createPayments } from "./payments.ts";
import { createWallets } from "./wallet.ts";

export async function createGateway(config: Config) {
  // The Zama SDK can report telemetry when asked to; this service handles PINs and amounts, so keep it off.
  process.env.ZAMA_SDK_TELEMETRY = "off";
  const db = openDb(config.dbPath);
  const chain = await createChain(config);
  const wallets = createWallets(db, config.pepper);
  const messaging = createMessaging(config);
  const payments = createPayments({ config, db, chain, wallets, messaging });
  payments.recover();
  return {
    config,
    db,
    chain,
    wallets,
    messaging,
    payments,
    async close() {
      await payments.idle().catch(() => {});
      chain.close();
      db.close();
    },
  };
}

export type Gateway = Awaited<ReturnType<typeof createGateway>>;
