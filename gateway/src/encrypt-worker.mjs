// Real FHE encryption takes seconds of solid CPU, so it runs in this thread and the gateway stays responsive.
// It is given an amount and public addresses, never a user's key.
import { parentPort, workerData } from "node:worker_threads";
import { MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import { createPublicClient, createWalletClient, http } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { bscTestnet as chain } from "viem/chains";

const transport = http(workerData.rpcUrl);
// The SDK wants a signer. Encryption never signs, so this one is random and holds nothing.
const account = privateKeyToAccount(generatePrivateKey());
const sdk = new ZamaSDK(
  createConfig({
    chains: [{ ...bscTestnet, network: workerData.rpcUrl }],
    publicClient: createPublicClient({ chain, transport }),
    walletClient: createWalletClient({ account, chain, transport }),
    storage: new MemoryStorage(),
    relayers: { [chain.id]: node() },
  }),
);

parentPort.on("message", async ({ id, contract, user, amount }) => {
  try {
    const result = await sdk.encrypt({ values: [{ type: "euint64", value: amount }], contractAddress: contract, userAddress: user });
    parentPort.postMessage({ id, handle: result.encryptedValues[0], proof: result.inputProof });
  } catch (error) {
    parentPort.postMessage({ id, error: error instanceof Error ? error.name : "Error" });
  }
});
