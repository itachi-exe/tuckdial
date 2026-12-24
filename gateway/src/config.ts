import { parseEther, type Hex } from "viem";
import { mnemonicToAccount } from "viem/accounts";
import { bytesToHex } from "viem/utils";

export type Mode = "mock" | "live";

export interface Config {
  chainMode: Mode;
  messagingMode: Mode;
  pepper: string;
  dbPath: string;
  region: string;
  rpcUrl: string;
  deploymentFile: string;
  gasKey: Hex;
  claimKey: Hex;
  topUpBelow: bigint;
  topUpAmount: bigint;
  maxTopUps: number;
  claimSeconds: number;
  ussdCode: string;
  ussdReplyMs: number;
  webhookSecret: string;
  at: { username: string; apiKey: string; sender: string };
  port: number;
  host: string;
  simEnabled: boolean;
  simOrigins: string[];
  trustProxy: boolean;
}

// Public Hardhat development accounts. Only ever used against a local mock chain.
const devKey = (i: number) =>
  bytesToHex(mnemonicToAccount("test test test test test test test test test test test junk", { addressIndex: i }).getHdKey().privateKey!);

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const mode = (name: string): Mode => {
    const v = env[name] ?? "mock";
    if (v !== "mock" && v !== "live") throw new Error(`${name} must be mock or live`);
    return v;
  };
  const chainMode = mode("CHAIN_MODE");
  const messagingMode = mode("MESSAGING_MODE");
  const live = chainMode === "live" || messagingMode === "live";
  const need = (name: string, when: boolean, fallback: string) => {
    const v = env[name];
    if (v) return v;
    if (when) throw new Error(`${name} is required in live mode`);
    return fallback;
  };
  const pepper = need("GATEWAY_PEPPER", live, "insecure-mock-pepper-not-for-real-use");
  if (live && pepper.length < 32) throw new Error("GATEWAY_PEPPER must be at least 32 characters");
  const webhookSecret = need("WEBHOOK_SECRET", messagingMode === "live", "");
  if (webhookSecret && webhookSecret.length < 24) throw new Error("WEBHOOK_SECRET must be at least 24 characters");
  const local = chainMode === "mock";
  return {
    chainMode,
    messagingMode,
    pepper,
    dbPath: env.DB_PATH ?? "data/tuckdial.db",
    region: env.DEFAULT_REGION ?? "US",
    rpcUrl: env.RPC_URL ?? (local ? "http://127.0.0.1:8545" : "https://bsc-testnet.bnbchain.org"),
    deploymentFile: env.DEPLOYMENT_FILE ?? `deployments/${local ? 31337 : 97}.json`,
    gasKey: need("GAS_WALLET_KEY", !local, local ? devKey(1) : "") as Hex,
    claimKey: need("CLAIM_SIGNER_KEY", !local, local ? devKey(2) : "") as Hex,
    topUpBelow: parseEther(env.TOPUP_BELOW ?? (local ? "0.02" : "0.0006")),
    topUpAmount: parseEther(env.TOPUP_AMOUNT ?? (local ? "0.05" : "0.001")),
    maxTopUps: Number(env.MAX_TOPUPS ?? 5),
    claimSeconds: Number(env.CLAIM_DAYS ?? 7) * 86400,
    ussdCode: env.USSD_CODE ?? "*384*000#",
    ussdReplyMs: Number(env.USSD_REPLY_MS ?? 7000),
    webhookSecret,
    at: {
      username: need("AT_USERNAME", messagingMode === "live", ""),
      apiKey: need("AT_API_KEY", messagingMode === "live", ""),
      sender: env.AT_SENDER_ID ?? "",
    },
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? "127.0.0.1",
    simEnabled: env.SIMULATOR !== "off",
    simOrigins: (env.SIM_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
    trustProxy: env.TRUST_PROXY === "1",
  };
}
