import { randomUUID } from "node:crypto";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { isTrivialPin, lockDelayMs, openKey, phoneBox, sealKey } from "./crypto.ts";
import type { Db, User } from "./db.ts";

export type Unlock =
  | { ok: true; user: User; account: PrivateKeyAccount }
  | { ok: false; reason: "none" }
  | { ok: false; reason: "locked"; until: number }
  | { ok: false; reason: "wrong"; left: number };

export function createWallets(db: Db, pepper: string, clock: () => number = Date.now) {
  const box = phoneBox(pepper);
  const byPhone = (phone: string) => db.get<User>("SELECT * FROM users WHERE phone_idx=?", box.index(phone));
  const byId = (id: string) => db.get<User>("SELECT * FROM users WHERE id=?", id);

  return {
    box,
    byPhone,
    byId,

    async signUp(phone: string, pin: string): Promise<User | "trivial" | "exists"> {
      if (isTrivialPin(pin)) return "trivial";
      const id = randomUUID();
      const key = generatePrivateKey();
      const sealed = await sealKey(key, pin, pepper, id);
      const { changes } = db.run(
        "INSERT OR IGNORE INTO users(id,phone_idx,phone_enc,address,key_sealed) VALUES(?,?,?,?,?)",
        id,
        box.index(phone),
        box.seal(phone),
        privateKeyToAccount(key).address,
        sealed,
      );
      return changes ? byId(id)! : "exists";
    },

    async unlock(phone: string, pin: string): Promise<Unlock> {
      const user = byPhone(phone);
      if (!user) return { ok: false, reason: "none" };
      const now = clock();
      if (user.locked_until > now) return { ok: false, reason: "locked", until: user.locked_until };
      // Count the attempt before the slow check (no await above), so parallel guesses cannot skip the limit.
      const fails = user.fails + 1;
      const delay = lockDelayMs(fails);
      db.run("UPDATE users SET fails=?, locked_until=? WHERE id=?", fails, delay ? now + delay : 0, user.id);
      const key = await openKey(user.key_sealed, pin, pepper, user.id);
      if (!key) {
        return delay ? { ok: false, reason: "locked", until: now + delay } : { ok: false, reason: "wrong", left: 5 - fails };
      }
      db.run("UPDATE users SET fails=0, locked_until=0 WHERE id=?", user.id);
      return { ok: true, user, account: privateKeyToAccount(key) };
    },

    async changePin(phone: string, oldPin: string, newPin: string): Promise<Unlock | "trivial" | "changed"> {
      if (isTrivialPin(newPin)) return "trivial";
      const unlocked = await this.unlock(phone, oldPin);
      if (!unlocked.ok) return unlocked;
      const key = (await openKey(unlocked.user.key_sealed, oldPin, pepper, unlocked.user.id))!;
      db.run("UPDATE users SET key_sealed=? WHERE id=?", await sealKey(key, newPin, pepper, unlocked.user.id), unlocked.user.id);
      return "changed";
    },
  };
}

export type Wallets = ReturnType<typeof createWallets>;
