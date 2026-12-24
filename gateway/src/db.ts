import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

// No PINs, amounts, message text or readable phone numbers are stored in any column.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,
  phone_idx TEXT NOT NULL UNIQUE,
  phone_enc TEXT NOT NULL,
  address TEXT NOT NULL,
  key_sealed TEXT NOT NULL,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  topups INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS payments(
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,              -- transfer | claim
  sender TEXT NOT NULL REFERENCES users(id),
  to_idx TEXT NOT NULL,
  to_enc TEXT NOT NULL,
  recipient TEXT REFERENCES users(id),
  status TEXT NOT NULL,            -- preparing | signed | unverified | done | failed
  raw_txs TEXT,                    -- signed transactions, cleared once mined
  tx_hash TEXT,
  handle TEXT,                     -- encrypted amount that actually moved
  claim_id TEXT,
  claim_state TEXT,                -- open | released | refunded | empty
  expiry INTEGER,
  release_tx TEXT,
  release_handle TEXT,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS notes(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_enc TEXT NOT NULL,
  template TEXT NOT NULL,
  other_enc TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS ussd_sessions(id TEXT PRIMARY KEY, flow TEXT NOT NULL, created INTEGER NOT NULL);
`;

export interface User {
  id: string;
  phone_idx: string;
  phone_enc: string;
  address: `0x${string}`;
  key_sealed: string;
  fails: number;
  locked_until: number;
  topups: number;
}

export interface Payment {
  id: string;
  request_id: string;
  kind: "transfer" | "claim";
  sender: string;
  to_idx: string;
  to_enc: string;
  recipient: string | null;
  status: "preparing" | "signed" | "unverified" | "done" | "failed";
  raw_txs: string | null;
  tx_hash: `0x${string}` | null;
  handle: `0x${string}` | null;
  claim_id: `0x${string}` | null;
  claim_state: "open" | "released" | "refunded" | "empty" | null;
  expiry: number | null;
  release_tx: `0x${string}` | null;
  release_handle: `0x${string}` | null;
  created: number;
}

export function openDb(path: string) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;");
  db.exec(SCHEMA);
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args);
  const get = <T>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as T | undefined;
  const all = <T>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as T[];
  return { run, get, all, close: () => db.close() };
}

export type Db = ReturnType<typeof openDb>;
