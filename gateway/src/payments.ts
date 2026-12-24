import { randomBytes, randomUUID } from "node:crypto";
import type { PrivateKeyAccount } from "viem/accounts";
import { bytesToHex, type Hex } from "viem";
import type { Chain } from "./chain.ts";
import type { Config } from "./config.ts";
import type { Db, Payment, User } from "./db.ts";
import { log } from "./log.ts";
import type { Messaging } from "./messaging.ts";
import { formatAmount } from "./money.ts";
import { isSim, mask } from "./phone.ts";
import type { Wallets } from "./wallet.ts";

type Template = "sent" | "noFunds" | "notSent" | "submitted" | "received" | "waiting" | "started" | "arrived" | "returned" | "released" | "closed";

const TEXT: Record<Template, (other: string, code: string) => string> = {
  sent: (o) => `Tuckdial: your payment to ${o} went through.`,
  noFunds: (o) => `Tuckdial: not enough money. Nothing was sent to ${o}.`,
  notSent: (o) => `Tuckdial: your payment to ${o} was not sent. Please try again.`,
  submitted: (o) => `Tuckdial: your payment to ${o} reached the chain. Open recent payments to confirm it.`,
  received: (o, c) => `Tuckdial: ${o} sent you money. Dial ${c} to see it.`,
  waiting: (o, c) => `${o} sent you money on Tuckdial. Dial ${c} to open a wallet and receive it.`,
  started: (o, c) => `${o} started a payment to you on Tuckdial. Dial ${c} to open a wallet and check.`,
  arrived: (o, c) => `Tuckdial: money from ${o} is in your wallet. Dial ${c} to see it.`,
  returned: (o) => `Tuckdial: ${o} did not join in time. The money is back in your wallet.`,
  // For claims whose amount was never verified: it may be nothing, so promise nothing.
  released: (o, c) => `Tuckdial: a payment from ${o} was released to you. Dial ${c} to check your balance.`,
  closed: (o, c) => `Tuckdial: your unclaimed payment to ${o} was closed. Dial ${c} to check your balance.`,
};

export interface Entry {
  direction: "sent" | "received";
  other: string;
  amount: bigint | null;
  status: "pending" | "done" | "failed" | "waiting" | "returned";
}

export function createPayments(deps: { config: Config; db: Db; chain: Chain; wallets: Wallets; messaging: Messaging }) {
  const { config, db, chain, wallets, messaging } = deps;
  const box = wallets.box;
  // Memory only, gone on restart: the keys and amounts of sends in progress, and texts that quote an amount.
  const live = new Map<string, { account: PrivateKeyAccount; amount: bigint }>();
  const details = new Map<number, string>();
  const running = new Set<Promise<unknown>>();
  const processing = new Set<string>();

  const get = (id: string) => db.get<Payment>("SELECT * FROM payments WHERE id=?", id)!;
  const track = (p: Promise<unknown>) => {
    running.add(p);
    void p.finally(() => running.delete(p));
  };

  function note(phoneEnc: string, template: Template, otherEnc: string, detail?: string) {
    const { lastInsertRowid } = db.run("INSERT INTO notes(phone_enc,template,other_enc) VALUES(?,?,?)", phoneEnc, template, otherEnc);
    if (detail) details.set(Number(lastInsertRowid), detail);
  }

  async function gasFor(user: User) {
    if (!(await chain.needsGas(user.address))) return;
    const { changes } = db.run("UPDATE users SET topups=topups+1 WHERE id=? AND topups<?", user.id, config.maxTopUps);
    if (!changes) throw new Error("gas top-up limit reached");
    await chain.topUp(user.address);
  }

  /** Counted from chain time, which is what the escrow compares against. */
  async function expiryFor(id: string) {
    const expiry = (await chain.now()) + config.claimSeconds;
    db.run("UPDATE payments SET expiry=? WHERE id=?", expiry, id);
    return expiry;
  }

  /** Encrypt and sign while we still hold the key; only the signed bytes are persisted. */
  async function prepare(id: string) {
    const p = get(id);
    const session = live.get(id)!;
    const sender = wallets.byId(p.sender)!;
    try {
      await gasFor(sender);
      const raws =
        p.kind === "transfer"
          ? await chain.signTransfer(session.account, wallets.byId(p.recipient!)!.address, session.amount)
          : await chain.signDeposit(session.account, p.claim_id!, session.amount, await expiryFor(id));
      // Only a row still 'preparing' may be sent: anything else has already been reported to the sender.
      const { changes } = db.run(
        "UPDATE payments SET status='signed', raw_txs=?, tx_hash=? WHERE id=? AND status='preparing'",
        JSON.stringify(raws), chain.hash(raws.at(-1)!), id,
      );
      if (!changes) return void live.delete(id);
      log("payment_signed", id);
    } catch (error) {
      log("payment_prepare_failed", id, error);
      live.delete(id);
      db.run("UPDATE payments SET status='failed' WHERE id=?", id);
      note(sender.phone_enc, "notSent", p.to_enc);
    }
  }

  async function settle(id: string) {
    const p = get(id);
    if (p.status !== "signed") return;
    const sender = wallets.byId(p.sender)!;
    const raws = JSON.parse(p.raw_txs!) as Hex[];
    let receipt = null;
    for (const raw of raws) {
      receipt = await chain.broadcast(raw); // throws on a temporary fault: the row stays 'signed' and is retried
      if (!receipt || receipt.status !== "success") break;
    }
    const session = live.get(id);
    if (!receipt || receipt.status !== "success") {
      live.delete(id);
      db.run("UPDATE payments SET status='failed', raw_txs=NULL WHERE id=?", id);
      note(sender.phone_enc, "notSent", p.to_enc);
      return;
    }
    // A successful receipt does not mean money moved. Only decrypting the moved amount tells.
    const handle = chain.movedHandle(receipt, p.kind);
    // The signed bytes stay until the status changes, so a crash here just settles the row again.
    db.run("UPDATE payments SET handle=? WHERE id=?", handle, id);
    let moved: bigint | undefined;
    if (session) {
      const contract = p.kind === "claim" ? chain.deployment.escrow : chain.deployment.token;
      moved = await chain.decrypt(session.account, [handle], [contract]).then(
        (v) => v[0],
        (error) => void log("payment_verify_failed", id, error),
      );
    }
    finish(id, moved === undefined ? "unknown" : moved === session!.amount ? "ok" : "empty", moved);
    live.delete(id);
  }

  function finish(id: string, outcome: "ok" | "empty" | "unknown", amount?: bigint) {
    const p = get(id);
    const sender = wallets.byId(p.sender)!;
    const status = outcome === "ok" ? "done" : outcome === "empty" ? "failed" : "unverified";
    const claimState = p.kind !== "claim" ? null : outcome === "empty" ? "empty" : "open";
    db.run("UPDATE payments SET status=?, claim_state=?, raw_txs=NULL WHERE id=?", status, claimState, id);
    log(`payment_${status}`, id);
    const to = box.open(p.to_enc);
    const value = amount === undefined ? "" : formatAmount(amount || 0n);
    if (outcome === "empty") return note(sender.phone_enc, "noFunds", p.to_enc);
    if (outcome === "ok") {
      note(sender.phone_enc, "sent", p.to_enc, `Tuckdial: you sent ${value} to ${mask(to)}.`);
    } else {
      note(sender.phone_enc, "submitted", p.to_enc);
    }
    if (p.kind === "transfer") {
      if (outcome === "ok") {
        const from = mask(box.open(sender.phone_enc));
        note(p.to_enc, "received", sender.phone_enc, `Tuckdial: ${from} sent you ${value}. Dial ${config.ussdCode} to see your balance.`);
      }
    } else if (!p.recipient && !wallets.byPhone(to)) {
      note(p.to_enc, outcome === "ok" ? "waiting" : "started", sender.phone_enc);
    }
  }

  async function claims() {
    const open = db.all<Payment>("SELECT * FROM payments WHERE claim_state='open'");
    if (!open.length) return;
    const now = await chain.now();
    for (const p of open) {
      try {
        const sender = wallets.byId(p.sender)!;
        const recipient = db.get<User>("SELECT * FROM users WHERE phone_idx=?", p.to_idx);
        const onChain = await chain.getClaim(p.claim_id!);
        if (now >= p.expiry!) {
          if (!onChain.closed) await chain.refund(p.claim_id!);
          db.run("UPDATE payments SET claim_state='refunded' WHERE id=?", p.id);
          note(sender.phone_enc, p.status === "done" ? "returned" : "closed", p.to_enc);
        } else if (recipient && !onChain.closed) {
          const released = await chain.release(p.claim_id!, recipient.address);
          db.run(
            "UPDATE payments SET claim_state='released', recipient=?, release_tx=?, release_handle=? WHERE id=?",
            recipient.id, released.txHash, released.handle, p.id,
          );
          note(recipient.phone_enc, p.status === "done" ? "arrived" : "released", sender.phone_enc);
        } else if (onChain.closed) {
          // Closed on chain but not in the database: a crash between the two. The wallet balance is correct.
          db.run("UPDATE payments SET claim_state='released', recipient=? WHERE id=?", recipient?.id ?? null, p.id);
        }
      } catch (error) {
        log("claim_retry", p.id, error);
      }
    }
  }

  async function deliver() {
    for (const n of db.all<{ id: number; phone_enc: string; template: Template; other_enc: string }>(
      "SELECT * FROM notes WHERE sent=0 AND attempts<5",
    )) {
      const text = details.get(n.id) ?? TEXT[n.template](mask(box.open(n.other_enc)), config.ussdCode);
      try {
        await messaging.send(box.open(n.phone_enc), text);
        db.run("UPDATE notes SET sent=1 WHERE id=?", n.id);
        details.delete(n.id);
      } catch (error) {
        db.run("UPDATE notes SET attempts=attempts+1 WHERE id=?", n.id);
        log("sms_retry", String(n.id), error);
      }
    }
  }

  let ticking: Promise<void> | undefined;
  let again = false;
  async function pass() {
    for (const { id } of db.all<{ id: string }>("SELECT id FROM payments WHERE status='signed' ORDER BY created")) {
      if (processing.has(id)) continue;
      processing.add(id);
      try {
        await settle(id);
      } catch (error) {
        log("payment_retry", id, error);
      } finally {
        processing.delete(id);
      }
    }
    await claims().catch((error) => log("claims_retry", undefined, error));
    await deliver();
  }
  /** Runs the queue once. Only one pass runs at a time; a call during a pass schedules one more. */
  function tick(): Promise<void> {
    if (ticking) {
      again = true;
      return ticking;
    }
    ticking = (async () => {
      do {
        again = false;
        await pass();
      } while (again);
    })().finally(() => (ticking = undefined));
    return ticking;
  }

  return {
    tick,

    /** Call once at start-up. A send interrupted before signing never left the gateway, so it fails closed. */
    recover() {
      for (const p of db.all<Payment>("SELECT * FROM payments WHERE status='preparing'")) {
        db.run("UPDATE payments SET status='failed' WHERE id=?", p.id);
        note(wallets.byId(p.sender)!.phone_enc, "notSent", p.to_enc);
      }
    },

    existing: (requestId: string) => db.get<Payment>("SELECT * FROM payments WHERE request_id=?", box.requestId(requestId)),

    /** Records the send and returns at once; chain work carries on in the background. */
    send(user: User, account: PrivateKeyAccount, to: string, amount: bigint, requestId: string): "queued" | "busy" | "self" | "blocked" {
      const rid = box.requestId(requestId);
      if (db.get("SELECT 1 FROM payments WHERE request_id=?", rid)) return "queued";
      const from = box.open(user.phone_enc);
      if (to === from) return "self";
      // A simulated phone can never cause a text to, or a claim for, a real number.
      if (isSim(from) && !isSim(to)) return "blocked";
      // One send at a time per wallet keeps transaction nonces in order.
      if (db.get("SELECT 1 FROM payments WHERE sender=? AND status IN ('preparing','signed')", user.id)) return "busy";
      const id = randomUUID();
      const recipient = wallets.byPhone(to);
      const claim = !recipient;
      db.run(
        "INSERT INTO payments(id,request_id,kind,sender,to_idx,to_enc,recipient,status,claim_id,expiry,created) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
        id, rid, claim ? "claim" : "transfer", user.id, box.index(to), box.seal(to), recipient?.id ?? null, "preparing",
        claim ? bytesToHex(randomBytes(32)) : null, null, Date.now(),
      );
      live.set(id, { account, amount });
      track(prepare(id).then(tick));
      return "queued";
    },

    balance: (_user: User, account: PrivateKeyAccount) => chain.balance(account),

    /** Recent payments, decrypted with the user's own key. Also settles any 'unverified' ones. */
    async history(user: User, account: PrivateKeyAccount, limit = 3): Promise<Entry[]> {
      const rows = db.all<Payment>(
        "SELECT * FROM payments WHERE sender=? OR (recipient=? AND status IN ('done','unverified') AND (kind='transfer' OR claim_state='released')) ORDER BY created DESC LIMIT ?",
        user.id, user.id, limit,
      );
      const refs = rows.map((p) => {
        const received = p.sender !== user.id;
        const handle = received && p.kind === "claim" ? p.release_handle : p.handle;
        const contract = !received && p.kind === "claim" ? chain.deployment.escrow : chain.deployment.token;
        return { handle, contract, received };
      });
      const readable = refs.filter((r) => r.handle);
      const amounts = await chain.decrypt(account, readable.map((r) => r.handle!), readable.map((r) => r.contract));
      return rows.map((p, i) => {
        const ref = refs[i]!;
        const amount = ref.handle ? amounts[readable.indexOf(ref)]! : null;
        if (p.status === "unverified" && amount !== null) {
          p.status = amount > 0n ? "done" : "failed";
          if (amount === 0n && p.kind === "claim") p.claim_state = "empty";
          db.run("UPDATE payments SET status=?, claim_state=? WHERE id=?", p.status, p.claim_state, p.id);
        }
        const status: Entry["status"] =
          p.status === "failed" ? "failed"
          : p.status !== "done" ? "pending"
          : !ref.received && p.claim_state === "open" ? "waiting"
          : !ref.received && p.claim_state === "refunded" ? "returned"
          : "done";
        const other = ref.received ? wallets.byId(p.sender)!.phone_enc : p.to_enc;
        return { direction: ref.received ? "received" : "sent", other: mask(box.open(other)), amount, status };
      });
    },

    /** Resolves when background work is finished (tests and shutdown). */
    async idle() {
      while (running.size) await Promise.all(running);
      await tick();
    },
  };
}

export type Payments = ReturnType<typeof createPayments>;
