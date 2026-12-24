export interface Session {
  token: string;
  phones: string[];
  expiresAt: number;
  ussdCode: string;
  chain: "mock" | "live";
}
export interface Message {
  text: string;
  at: number;
}
export interface PublicPayment {
  id: string;
  kind: "transfer" | "claim";
  from: string;
  to: string;
  txHash: string;
  encryptedAmount: string | null;
  release: null | { txHash: string; to: string; encryptedAmount: string | null };
}
export interface PublicView {
  chain: "mock" | "live";
  explorer: string | null;
  yourAddress: string | null;
  payments: PublicPayment[];
}
export interface Ussd {
  sessionId: string;
  screen: string;
  done: boolean;
}

const stamps: number[] = [];
/** How many requests went out in the last minute. Background polling backs off on this. */
export function recentRequests(): number {
  while (stamps.length && stamps[0]! < Date.now() - 60_000) stamps.shift();
  return stamps.length;
}

/** status 0 means the gateway did not answer at all. */
export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export async function api<T>(path: string, token?: string, body?: unknown): Promise<T> {
  let res: Response;
  let data: unknown;
  stamps.push(Date.now());
  try {
    res = await fetch(`/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    data = await res.json();
  } catch {
    // A network failure, a timeout, or a proxy error page in place of the gateway's JSON.
    throw new ApiError(0, "The gateway is not answering.");
  }
  if (!res.ok) throw new ApiError(res.status, (data as { error?: string }).error ?? "something went wrong");
  return data as T;
}
