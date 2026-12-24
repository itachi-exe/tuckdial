import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import argon2 from "argon2";
import type { Hex } from "viem";

// What this protects: a stolen database without GATEWAY_PEPPER cannot unlock wallets.
// What it does not: whoever holds pepper AND database can brute-force a 4 to 6 digit PIN,
// and a malicious running gateway can capture a PIN while it handles the request.

const subkey = (pepper: string, info: string) => Buffer.from(hkdfSync("sha256", pepper, "tuckdial", info, 32));

function seal(key: Buffer, plain: string, aad: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

function open(key: Buffer, sealed: string, aad: string): string {
  const raw = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 })
    .setAAD(Buffer.from(aad))
    .setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

async function wrappingKey(pin: string, salt: Buffer, pepper: string): Promise<Buffer> {
  const stretched = await argon2.hash(pin, {
    type: argon2.argon2id,
    salt,
    raw: true,
    hashLength: 32,
    memoryCost: 19456,
    timeCost: 2,
    parallelism: 1,
  });
  return createHmac("sha256", subkey(pepper, "wallet-key")).update(stretched).digest();
}

export async function sealKey(privateKey: Hex, pin: string, pepper: string, userId: string): Promise<string> {
  const salt = randomBytes(16);
  return `${salt.toString("base64")}.${seal(await wrappingKey(pin, salt, pepper), privateKey, userId)}`;
}

/** null means the PIN (or pepper, or user record) does not match. */
export async function openKey(sealed: string, pin: string, pepper: string, userId: string): Promise<Hex | null> {
  const [salt, body] = sealed.split(".") as [string, string];
  const key = await wrappingKey(pin, Buffer.from(salt, "base64"), pepper);
  try {
    return open(key, body, userId) as Hex;
  } catch {
    return null;
  }
}

export function phoneBox(pepper: string) {
  const enc = subkey(pepper, "phone-enc");
  const idx = subkey(pepper, "phone-index");
  const mac = subkey(pepper, "request-ids");
  return {
    seal: (phone: string) => seal(enc, phone, "phone"),
    open: (sealed: string) => open(enc, sealed, "phone"),
    index: (phone: string) => createHmac("sha256", idx).update(phone).digest("hex"),
    /** Keyed hash for webhook IDs, so raw carrier identifiers are never stored. */
    requestId: (value: string) => createHmac("sha256", mac).update(value).digest("hex"),
  };
}

export function isTrivialPin(pin: string): boolean {
  if (!/^\d{4,6}$/.test(pin)) return true;
  const steps = new Set([...pin].slice(1).map((d, i) => (Number(d) - Number(pin[i]) + 10) % 10));
  return steps.size === 1 && [0, 1, 9].includes([...steps][0]!);
}

export const MAX_FREE_ATTEMPTS = 5;

/** Delay after the n-th consecutive wrong PIN: 15 minutes, then x4 each time, at most 24 hours. */
export function lockDelayMs(fails: number): number {
  if (fails < MAX_FREE_ATTEMPTS) return 0;
  return Math.min(24 * 3600_000, 15 * 60_000 * 4 ** (fails - MAX_FREE_ATTEMPTS));
}
