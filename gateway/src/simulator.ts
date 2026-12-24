import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import { Hono, type Context } from "hono";
import type { Payment } from "./db.ts";
import type { Gateway } from "./gateway.ts";
import type { Menu } from "./menu.ts";
import { formatAmount } from "./money.ts";

const TEST_FUNDS = 100_000_000n; // 100.00 test dollars
const SESSION_MS = 2 * 3600_000;
const USSD_MS = 3 * 60_000;

function limiter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    if (hits.size > 5000) for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
    let h = hits.get(key);
    if (!h || h.until <= now) hits.set(key, (h = { count: 0, until: now + windowMs }));
    return ++h.count <= max;
  };
}

interface Session {
  phones: string[];
  expires: number;
  /** Open USSD sessions. Entries include PINs, so they live in memory only and are dropped when the session ends. */
  ussd: Map<string, { phone: string; entries: string[]; expires: number }>;
}

/** The website's phone simulator. It can only ever act for the reserved numbers it was given. */
export function createSimulator(gw: Gateway, menu: Menu) {
  const { config, wallets, messaging, chain, db } = gw;
  const sessions = new Map<string, Session>();
  const perSession = limiter(120, 60_000);
  const perClient = limiter(20, 3600_000);
  const newSessions = limiter(200, 3600_000);
  const perPhoneFunds = limiter(3, 24 * 3600_000);
  const allFunds = limiter(60, 3600_000);

  const clientOf = (c: Context) => {
    if (config.trustProxy) return c.req.header("x-forwarded-for")?.split(",").at(-1)?.trim() ?? "unknown";
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };

  function freePhone(taken: Set<string>): string {
    for (;;) {
      const phone = `+1${randomInt(200, 1000)}55501${String(randomInt(0, 100)).padStart(2, "0")}`;
      if (!taken.has(phone) && !wallets.byPhone(phone)) return phone;
    }
  }

  const app = new Hono<{ Variables: { session: Session; body: Record<string, unknown>; phone: string } }>();

  app.post("/sessions", (c) => {
    if (!perClient(clientOf(c)) || !newSessions("all")) return c.json({ error: "too many sessions, try later" }, 429);
    const now = Date.now();
    for (const [token, s] of sessions) if (s.expires <= now) sessions.delete(token);
    if (sessions.size >= 1000) return c.json({ error: "simulator is full" }, 429);
    const taken = new Set([...sessions.values()].flatMap((s) => s.phones));
    const phones: string[] = [];
    while (phones.length < 3) {
      const phone = freePhone(taken);
      taken.add(phone);
      phones.push(phone);
    }
    const token = randomBytes(32).toString("base64url");
    sessions.set(token, { phones, expires: now + SESSION_MS, ussd: new Map() });
    return c.json({ token, phones, expiresAt: now + SESSION_MS, ussdCode: config.ussdCode, chain: chain.mode, messaging: "mock" });
  });

  app.use("*", async (c, next) => {
    const token = c.req.header("authorization")?.replace(/^Bearer /, "") ?? "";
    const session = sessions.get(token);
    if (!session || session.expires <= Date.now()) return c.json({ error: "missing or expired session token" }, 401);
    if (!perSession(token)) return c.json({ error: "slow down" }, 429);
    const body = c.req.method === "POST" ? await c.req.json().catch(() => null) : {};
    if (!body || typeof body !== "object") return c.json({ error: "body must be a JSON object" }, 400);
    const phone = c.req.method === "POST" ? (body as { phone?: unknown }).phone : c.req.query("phone");
    if (typeof phone !== "string" || !session.phones.includes(phone)) return c.json({ error: "not a phone of this session" }, 403);
    c.set("session", session);
    c.set("body", body as Record<string, unknown>);
    c.set("phone", phone);
    await next();
  });

  app.post("/ussd", async (c) => {
    const { session, body, phone } = c.var;
    const now = Date.now();
    for (const [id, u] of session.ussd) if (u.expires <= now) session.ussd.delete(id);
    let sessionId = body.sessionId;
    // Hanging up: forget the entries (they may hold a PIN) and free the slot.
    if (body.end === true) {
      const open = session.ussd.get(String(sessionId));
      if (open?.phone === phone) session.ussd.delete(String(sessionId));
      return c.json({ sessionId, screen: "", done: true, chain: chain.mode });
    }
    if (sessionId === undefined) {
      if (session.ussd.size >= 6) return c.json({ error: "too many open USSD sessions" }, 429);
      sessionId = randomUUID();
      session.ussd.set(sessionId as string, { phone, entries: [], expires: now + USSD_MS });
    }
    const ussd = session.ussd.get(String(sessionId));
    if (!ussd || ussd.phone !== phone) return c.json({ error: "USSD session has ended" }, 410);
    if (body.sessionId !== undefined) {
      const input = body.input;
      if (typeof input !== "string" || !input.trim() || input.length > 30 || input.includes("*")) {
        return c.json({ error: "input must be one entry of 1 to 30 characters without *" }, 400);
      }
      ussd.entries.push(input.trim());
    }
    const reply = await menu.ussd(phone, `sim-${String(sessionId)}`, ussd.entries.join("*"));
    const done = reply.startsWith("END ");
    if (done) session.ussd.delete(String(sessionId));
    return c.json({ sessionId, screen: reply.slice(4), done, chain: chain.mode });
  });

  app.post("/sms", async (c) => {
    const { body, phone } = c.var;
    if (typeof body.message !== "string" || !body.message.trim() || body.message.length > 160) {
      return c.json({ error: "message must be 1 to 160 characters" }, 400);
    }
    await menu.sms(phone, body.message, randomUUID());
    return c.json({ ok: true, chain: chain.mode });
  });

  app.get("/outbox", (c) => {
    const phone = c.var.phone;
    const messages = messaging.outbox.filter((m) => m.to === phone).map(({ text, at }) => ({ text, at }));
    return c.json({ messages, messaging: "mock", chain: chain.mode });
  });

  app.post("/fund", async (c) => {
    const user = wallets.byPhone(c.var.phone);
    if (!user) return c.json({ error: "open a wallet on this phone first" }, 409);
    if (!perPhoneFunds(c.var.phone) || !allFunds("all")) return c.json({ error: "test money limit reached" }, 429);
    const receipt = await chain.fund(user.address, TEST_FUNDS);
    return c.json({ amount: formatAmount(TEST_FUNDS), txHash: receipt.transactionHash, chain: chain.mode });
  });

  /** Only what anyone watching the chain can see. No phone numbers, amounts or payment results. */
  app.get("/public", (c) => {
    const user = wallets.byPhone(c.var.phone);
    const rows = db.all<Payment>(
      "SELECT * FROM payments WHERE tx_hash IS NOT NULL AND (sender=? OR recipient=? OR to_idx=?) ORDER BY created DESC LIMIT 20",
      user?.id ?? "", user?.id ?? "", wallets.box.index(c.var.phone),
    );
    const explorer = chain.mode === "live" ? "https://testnet.bscscan.com/tx/" : null;
    return c.json({
      chain: chain.mode,
      chainId: chain.deployment.chainId,
      explorer,
      yourAddress: user?.address ?? null,
      payments: rows.map((p) => ({
        id: p.id,
        kind: p.kind,
        from: wallets.byId(p.sender)!.address,
        to: p.kind === "claim" ? chain.deployment.escrow : wallets.byId(p.recipient!)!.address,
        txHash: p.tx_hash,
        encryptedAmount: p.handle,
        claimId: p.claim_id,
        release: p.release_tx && { txHash: p.release_tx, to: wallets.byId(p.recipient!)!.address, encryptedAmount: p.release_handle },
      })),
    });
  });

  return app;
}
