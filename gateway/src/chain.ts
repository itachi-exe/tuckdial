import { readFileSync } from "node:fs";
import { cleartext, MemoryStorage, ZamaSDK } from "@zama-fhe/sdk";
import { bscTestnet, hardhat } from "@zama-fhe/sdk/chains";
import { node } from "@zama-fhe/sdk/node";
import { createConfig } from "@zama-fhe/sdk/viem";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  http,
  keccak256,
  parseEventLogs,
  parseTransaction,
  zeroHash,
  type Address,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { bscTestnet as viemBsc, hardhat as viemHardhat } from "viem/chains";
import { domainAbi, dollarAbi, escrowAbi, tokenAbi } from "./abi.ts";
import type { Config } from "./config.ts";
import { createEncryptor } from "./encryptor.ts";

export interface Deployment {
  chainId: number;
  dollar: Address;
  token: Address;
  escrow: Address;
}

const GAS = { topUp: 21_000n, mint: 120_000n, approve: 80_000n, wrap: 1_000_000n, setOperator: 120_000n, transfer: 1_500_000n, deposit: 2_000_000n, settle: 1_500_000n };
type Call = { to: Address; data?: Hex; value?: bigint; gas: bigint };

/** One adapter for both modes. "mock" is a local Hardhat FHEVM node where values are NOT encrypted. */
export async function createChain(config: Config) {
  const deployment = JSON.parse(readFileSync(config.deploymentFile, "utf8")) as Deployment;
  const local = config.chainMode === "mock";
  const viemChain = local ? viemHardhat : viemBsc;
  if (deployment.chainId !== viemChain.id) throw new Error("deployment file is for another chain (testnet only)");
  const transport = http(config.rpcUrl);
  const pub = createPublicClient({ chain: viemChain, transport, pollingInterval: local ? 100 : 1500 });
  if ((await pub.getChainId()) !== viemChain.id) throw new Error("RPC_URL is for another chain (testnet only)");

  let fheChain: any = { ...(local ? hardhat : bscTestnet), network: config.rpcUrl };
  if (local) {
    // The local node signs with its own gateway chain ID and verifiers, so read them from it.
    const domain = (address: any) => pub.readContract({ address, abi: domainAbi, functionName: "eip712Domain" });
    const kms = await domain(fheChain.kmsContractAddress);
    const input = await domain(fheChain.inputVerifierContractAddress);
    fheChain = {
      ...fheChain,
      gatewayChainId: Number(kms[3]),
      verifyingContractAddressDecryption: kms[4],
      verifyingContractAddressInputVerification: input[4],
    };
  }

  // One relayer (and its FHE worker) for the whole process; per-user SDK instances are short lived.
  const inner: any = local ? cleartext() : node();
  let shared: any;
  const relayer = {
    ...inner,
    createRelayer: (...args: unknown[]) => {
      if (!shared) {
        shared = inner.createRelayer(...args);
        shared.realDispose = shared.dispose?.bind(shared);
        shared.dispose = () => {};
      }
      return shared;
    },
  };

  async function withUser<T>(account: PrivateKeyAccount, run: (sdk: ZamaSDK) => Promise<T>): Promise<T> {
    const sdk = new ZamaSDK(
      createConfig({
        chains: [fheChain],
        publicClient: pub as any,
        walletClient: createWalletClient({ account, chain: viemChain, transport }),
        storage: new MemoryStorage(),
        relayers: { [viemChain.id]: relayer },
      }),
    );
    try {
      return await run(sdk);
    } finally {
      sdk.dispose();
    }
  }

  const gasAccount = privateKeyToAccount(config.gasKey);
  const claimAccount = privateKeyToAccount(config.claimKey);

  // The gateway's own transactions go one at a time, so nonces never collide.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(job: () => Promise<T>): Promise<T> => {
    const next = queue.then(job, job);
    queue = next.catch(() => {});
    return next;
  };
  const encryptor = local ? null : createEncryptor({ rpcUrl: config.rpcUrl });

  async function encrypt(account: PrivateKeyAccount, contract: Address, amount: bigint) {
    if (encryptor) return encryptor.encrypt(account.address, contract, amount);
    const result = await withUser(account, (sdk) =>
      sdk.encrypt({ values: [{ type: "euint64", value: amount }], contractAddress: contract, userAddress: account.address }),
    );
    return { handle: result.encryptedValues[0]! as Hex, proof: result.inputProof as Hex };
  }

  /** Signs without sending. The result holds ciphertext only (cleartext in mock mode), never the key. */
  async function sign(account: PrivateKeyAccount, calls: Call[], atLeast = 0) {
    const first = Math.max(atLeast, await pub.getTransactionCount({ address: account.address, blockTag: "pending" }));
    const gasPrice = (await pub.getGasPrice()) * 2n;
    return Promise.all(
      calls.map((c, i) =>
        account.signTransaction({ chainId: viemChain.id, type: "legacy", nonce: first + i, gasPrice, value: 0n, ...c }),
      ),
    );
  }

  // Public nodes sit behind a load balancer and some lag. Reads never go below the newest block we have a receipt from.
  let newest = 0n;
  const noted = <T extends TransactionReceipt | null>(receipt: T): T => {
    if (receipt && receipt.blockNumber > newest) newest = receipt.blockNumber;
    return receipt;
  };

  /** For reads only: nothing here may send a transaction. */
  async function retryRead<T>(read: () => Promise<T>, attempts = 4): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await read();
      } catch (error) {
        if (attempt === attempts) throw error;
        await new Promise((r) => setTimeout(r, attempt * 400));
      }
    }
  }

  /** Safe to repeat: the same signed bytes can only ever be mined once. null = can never be mined. */
  async function broadcast(raw: Hex): Promise<TransactionReceipt | null> {
    return noted(await broadcastOnce(raw));
  }
  async function broadcastOnce(raw: Hex): Promise<TransactionReceipt | null> {
    const hash = keccak256(raw);
    const seen = await pub.getTransactionReceipt({ hash }).catch(() => null);
    if (seen) return seen;
    try {
      await pub.sendRawTransaction({ serializedTransaction: raw as any });
    } catch (error) {
      const text = String((error as { details?: string }).details ?? error).toLowerCase();
      if (text.includes("nonce too low") || text.includes("nonce has already been used")) {
        return pub.getTransactionReceipt({ hash }).catch(() => null);
      }
      if (!text.includes("already known") && !text.includes("known transaction")) throw error;
    }
    return pub.waitForTransactionReceipt({ hash, timeout: 120_000 });
  }

  // Public nodes can lag or drop a request. The next nonce is remembered here, and a failed send repeats
  // the same signed bytes, so a retry can never pay twice.
  const nextNonce = new Map<Address, number>();
  const send = (account: PrivateKeyAccount, calls: Call[]) =>
    serial(async () => {
      const signed = await sign(account, calls, nextNonce.get(account.address));
      let last!: TransactionReceipt;
      try {
        for (const raw of signed) {
          let receipt: TransactionReceipt | null = null;
          for (let attempt = 1; ; attempt++) {
            try {
              receipt = await broadcast(raw as Hex);
              break;
            } catch (error) {
              if (attempt === 4) throw error;
              await new Promise((r) => setTimeout(r, attempt * 700));
            }
          }
          if (receipt?.status !== "success") throw new Error("transaction failed");
          last = receipt;
          nextNonce.set(account.address, parseTransaction(raw as any).nonce! + 1);
        }
      } catch (error) {
        nextNonce.delete(account.address);
        throw error;
      }
      return last;
    });

  return {
    mode: config.chainMode,
    deployment,
    claimAddress: claimAccount.address,
    now: async () => Number((await pub.getBlock()).timestamp),

    needsGas: async (address: Address) => (await pub.getBalance({ address })) < config.topUpBelow,
    topUp: (address: Address) => send(gasAccount, [{ to: address, value: config.topUpAmount, gas: GAS.topUp }]),

    /** Test money only: mint the test dollar and wrap it straight to the user. */
    fund(to: Address, amount: bigint) {
      const { dollar, token } = deployment;
      return send(gasAccount, [
        { to: dollar, data: encodeFunctionData({ abi: dollarAbi, functionName: "mint", args: [gasAccount.address, amount] }), gas: GAS.mint },
        { to: dollar, data: encodeFunctionData({ abi: dollarAbi, functionName: "approve", args: [token, amount] }), gas: GAS.approve },
        { to: token, data: encodeFunctionData({ abi: tokenAbi, functionName: "wrap", args: [to, amount] }), gas: GAS.wrap },
      ]);
    },

    async balance(account: PrivateKeyAccount): Promise<bigint> {
      const handle = await retryRead(async () => {
        const seen = await pub.getBlockNumber({ cacheTime: 0 });
        return pub.readContract({
          address: deployment.token,
          abi: tokenAbi,
          functionName: "confidentialBalanceOf",
          args: [account.address],
          blockNumber: seen > newest ? seen : newest,
        });
      });
      return (await this.decrypt(account, [handle]))[0]!;
    },

    /** User decryption with the user's own key. Token handles only need the token in the ACL check. */
    async decrypt(account: PrivateKeyAccount, handles: Hex[], contracts: Address[] = []): Promise<bigint[]> {
      const wanted = handles.map((h, i) => ({ encryptedValue: h, contractAddress: contracts[i] ?? deployment.token }));
      const set = wanted.filter((w) => w.encryptedValue !== zeroHash);
      // The local node only mines on demand. Its clock must pass the permit's start time, or decryption reverts.
      if (local && set.length) await pub.request({ method: "evm_mine" as any, params: [] as any });
      const clear: Record<string, unknown> = set.length
        ? await retryRead(() => withUser(account, (sdk) => sdk.decryption.decryptValues(set)), local ? 1 : 2)
        : {};
      return handles.map((h) => (h === zeroHash ? 0n : BigInt(clear[h] as bigint)));
    },

    async signTransfer(account: PrivateKeyAccount, to: Address, amount: bigint) {
      const { token } = deployment;
      const enc = await encrypt(account, token, amount);
      const data = encodeFunctionData({ abi: tokenAbi, functionName: "confidentialTransfer", args: [to, enc.handle, enc.proof] });
      return sign(account, [{ to: token, data, gas: GAS.transfer }]);
    },

    async signDeposit(account: PrivateKeyAccount, claimId: Hex, amount: bigint, expiry: number) {
      const { token, escrow } = deployment;
      const calls: Call[] = [];
      const operator = await pub.readContract({ address: token, abi: tokenAbi, functionName: "isOperator", args: [account.address, escrow] });
      if (!operator) {
        const data = encodeFunctionData({ abi: tokenAbi, functionName: "setOperator", args: [escrow, 2 ** 48 - 1] });
        calls.push({ to: token, data, gas: GAS.setOperator });
      }
      const enc = await encrypt(account, escrow, amount);
      const data = encodeFunctionData({ abi: escrowAbi, functionName: "deposit", args: [claimId, enc.handle, enc.proof, BigInt(expiry)] });
      calls.push({ to: escrow, data, gas: GAS.deposit });
      return sign(account, calls);
    },

    hash: (raw: Hex) => keccak256(raw),

    broadcast,

    /** The encrypted amount that actually moved, from the receipt's events. */
    movedHandle(receipt: TransactionReceipt, kind: "transfer" | "claim"): Hex {
      if (kind === "transfer") {
        const [log] = parseEventLogs({ abi: tokenAbi, eventName: "ConfidentialTransfer", logs: receipt.logs });
        return log!.args.amount;
      }
      const [log] = parseEventLogs({ abi: escrowAbi, eventName: "Deposited", logs: receipt.logs });
      return log!.args.amount;
    },

    getClaim: (claimId: Hex) =>
      pub.readContract({ address: deployment.escrow, abi: escrowAbi, functionName: "getClaim", args: [claimId] }),

    async release(claimId: Hex, to: Address) {
      const data = encodeFunctionData({ abi: escrowAbi, functionName: "release", args: [claimId, to] });
      const receipt = await send(claimAccount, [{ to: deployment.escrow, data, gas: GAS.settle }]);
      const [log] = parseEventLogs({ abi: escrowAbi, eventName: "Released", logs: receipt.logs });
      return { txHash: receipt.transactionHash, handle: log!.args.amount };
    },

    refund: (claimId: Hex) =>
      send(gasAccount, [
        { to: deployment.escrow, data: encodeFunctionData({ abi: escrowAbi, functionName: "refund", args: [claimId] }), gas: GAS.settle },
      ]),

    close: async () => {
      await encryptor?.close();
      await shared?.realDispose?.();
    },
  };
}

export type Chain = Awaited<ReturnType<typeof createChain>>;
