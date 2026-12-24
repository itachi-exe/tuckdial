import { Worker } from "node:worker_threads";
import type { Address, Hex } from "viem";

type Sealed = { handle: Hex; proof: Hex };
type Waiting = { resolve: (value: Sealed) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** Encrypts in a separate thread. A crashed or stuck thread fails its jobs and is replaced on the next one. */
export function createEncryptor(workerData: { rpcUrl: string }, file = new URL("./encrypt-worker.mjs", import.meta.url), timeoutMs = 90_000) {
  let current: { worker: Worker; waiting: Map<number, Waiting> } | undefined;
  let nextId = 0;

  function start() {
    const waiting = new Map<number, Waiting>();
    // No inherited flags or environment: the thread has no use for the gateway's keys.
    const worker = new Worker(file, { workerData, env: {}, execArgv: [] });
    const self = { worker, waiting };
    const drop = () => {
      if (current === self) current = undefined;
      for (const w of waiting.values()) {
        clearTimeout(w.timer);
        w.reject(new Error("encryption stopped"));
      }
      waiting.clear();
    };
    worker.on("message", (m: { id: number; error?: string } & Sealed) => {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.reject(new Error("encryption failed"));
      else w.resolve({ handle: m.handle, proof: m.proof });
    });
    worker.on("error", drop);
    worker.on("exit", drop);
    worker.unref();
    return self;
  }

  return {
    encrypt(user: Address, contract: Address, amount: bigint): Promise<Sealed> {
      const { worker, waiting } = (current ??= start());
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => void worker.terminate(), timeoutMs);
        waiting.set(id, { resolve, reject, timer });
        worker.postMessage({ id, contract, user, amount });
      });
    },
    close: async () => void (await current?.worker.terminate()),
  };
}
