// Deploys the three contracts. Local mock node by default; `npm run deploy -- testnet` for BSC testnet (chain 97).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPublicClient, createWalletClient, formatEther, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { bscTestnet, hardhat } from "viem/chains";
import { loadConfig } from "../src/config.ts";

const artifact = (name: string) =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../contracts/artifacts/contracts/${name}.sol/${name}.json`, import.meta.url)), "utf8"));

export async function deploy(options: { rpcUrl: string; chain: typeof hardhat | typeof bscTestnet; key: Hex; claimSigner: Address; out: string }) {
  const account = privateKeyToAccount(options.key);
  const transport = http(options.rpcUrl);
  const pub = createPublicClient({ chain: options.chain, transport, pollingInterval: 200 });
  const wallet = createWalletClient({ account, chain: options.chain, transport });
  if ((await pub.getChainId()) !== options.chain.id) throw new Error("wrong chain");
  const put = async (name: string, args: unknown[]) => {
    const { abi, bytecode } = artifact(name);
    const hash = await wallet.deployContract({ abi, bytecode, args });
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (receipt.status !== "success" || !receipt.contractAddress) throw new Error(`${name} deployment failed`);
    return receipt.contractAddress;
  };
  const dollar = await put("TestDollar", []);
  const token = await put("ConfidentialTestDollar", [dollar]);
  const escrow = await put("TuckdialEscrow", [token, options.claimSigner]);
  const deployment = { chainId: options.chain.id, dollar, token, escrow, claimSigner: options.claimSigner, deployer: account.address };
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, JSON.stringify(deployment, null, 2) + "\n");
  return deployment;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const testnet = process.argv[2] === "testnet";
  const root = fileURLToPath(new URL("../..", import.meta.url));
  if (testnet) {
    // Uses the project's own testnet-only key. The same address is the gas wallet and claim signer unless set.
    const { privateKey } = JSON.parse(readFileSync(`${root}/.secrets/deployer.json`, "utf8")) as { privateKey: Hex };
    const rpcUrl = process.env.RPC_URL ?? "https://bsc-testnet.bnbchain.org";
    const account = privateKeyToAccount(privateKey);
    const balance = await createPublicClient({ chain: bscTestnet, transport: http(rpcUrl) }).getBalance({ address: account.address });
    if (balance === 0n) {
      console.error(`No testnet BNB on ${account.address}. Fund it from a BSC testnet faucet, then run this again.`);
      process.exit(1);
    }
    console.log(`deployer ${account.address} holds ${formatEther(balance)} tBNB`);
    const claimSigner = process.env.CLAIM_SIGNER_KEY ? privateKeyToAccount(process.env.CLAIM_SIGNER_KEY as Hex).address : account.address;
    console.log(await deploy({ rpcUrl, chain: bscTestnet, key: privateKey, claimSigner, out: "deployments/97.json" }));
  } else {
    const config = loadConfig({ ...process.env, CHAIN_MODE: "mock", MESSAGING_MODE: "mock" });
    const deployerKey = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"; // Hardhat account 0, public
    console.log(
      await deploy({ rpcUrl: config.rpcUrl, chain: hardhat, key: deployerKey, claimSigner: privateKeyToAccount(config.claimKey).address, out: config.deploymentFile }),
    );
  }
}
