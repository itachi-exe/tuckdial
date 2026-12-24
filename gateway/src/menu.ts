import { isTrivialPin } from "./crypto.ts";
import type { Gateway } from "./gateway.ts";
import { log } from "./log.ts";
import { formatAmount, parseAmount } from "./money.ts";
import { parsePhone } from "./phone.ts";
import type { Unlock } from "./wallet.ts";
import type { Entry } from "./payments.ts";

const con = (text: string) => `CON ${text}`;
const end = (text: string) => `END ${text}`;
const PIN_RULES = "Use 4 to 6 digits, not a pattern like 1234 or 0000.";

function refusal(u: Extract<Unlock, { ok: false }>): string {
  if (u.reason === "none") return "No wallet for this number yet.";
  if (u.reason === "wrong") return `Wrong PIN. ${u.left} ${u.left === 1 ? "try" : "tries"} left.`;
  const minutes = Math.max(1, Math.ceil((u.until - Date.now()) / 60_000));
  const wait = minutes > 90 ? `${Math.ceil(minutes / 60)} hours` : `${minutes} minutes`;
  return `Wallet locked after wrong PINs. Try again in ${wait}.`;
}

const SEND_RESULT = {
  queued: "Sending. You'll get a text.",
  busy: "Your last payment is still sending. Try again shortly.",
  self: "You cannot send money to your own number.",
  blocked: "A test phone can only pay test numbers.",
};

const line = (e: Entry) => {
  const amount = e.amount === null ? "" : `${formatAmount(e.amount)} `;
  const note = { done: "", pending: " pending", failed: " failed", waiting: " unclaimed", returned: " returned" }[e.status];
  return `${e.direction === "sent" ? "Sent" : "Got"} ${amount}${e.other}${note}`;
};

export function createMenu(gw: Gateway) {
  const { config, db, wallets, payments, messaging } = gw;
  const box = wallets.box;

  const balanceText = async (u: Extract<Unlock, { ok: true }>) =>
    `Balance: ${formatAmount(await payments.balance(u.user, u.account))} test dollars.`;

  const historyText = async (u: Extract<Unlock, { ok: true }>) => {
    const entries = await payments.history(u.user, u.account);
    return entries.length ? entries.map(line).join("\n") : "No payments yet.";
  };

  /** Answer inside the session if the chain is quick enough, otherwise text the answer. */
  async function orText(phone: string, work: Promise<string>): Promise<string> {
    const safe = work.catch((error) => {
      log("read_failed", undefined, error);
      return "Could not reach the network. Please try again.";
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => (timer = setTimeout(resolve, config.ussdReplyMs, null)));
    const first = await Promise.race([late, safe]);
    clearTimeout(timer);
    if (first !== null) return end(first);
    void safe.then((text) => messaging.send(phone, `Tuckdial: ${text}`)).catch((error) => log("sms_failed", undefined, error));
    return end("This is taking a moment. The answer is coming by text.");
  }

  async function signUp(phone: string, parts: string[]) {
    const [pin, again] = parts;
    if (pin === undefined) return con("Welcome to Tuckdial. Create a PIN of 4 to 6 digits:");
    if (again === undefined) {
      return isTrivialPin(pin) ? end(`That PIN is too easy to guess. ${PIN_RULES}`) : con("Enter the PIN again:");
    }
    if (pin !== again) return end("The PINs did not match. Dial again.");
    const user = await wallets.signUp(phone, pin);
    if (user === "trivial") return end(`That PIN is too easy to guess. ${PIN_RULES}`);
    if (user !== "exists") {
      // Money may be waiting in escrow for this number.
      void payments.tick().catch((error) => log("tick_failed", undefined, error));
    }
    return end("Your wallet is ready. Dial again to use it.");
  }

  async function mainMenu(phone: string, parts: string[], requestId: string) {
    const [choice, ...rest] = parts;
    if (choice === undefined) return con("Tuckdial\n1 Check balance\n2 Send money\n3 Recent payments\n4 Change PIN");

    if (choice === "1" || choice === "3") {
      if (rest[0] === undefined) return con("Enter your PIN:");
      const u = await wallets.unlock(phone, rest[0]);
      if (!u.ok) return end(refusal(u));
      return orText(phone, choice === "1" ? balanceText(u) : historyText(u));
    }

    if (choice === "2") {
      const [number, amountText, confirm, pin] = rest;
      if (number === undefined) return con("Enter the phone number to pay:");
      const to = parsePhone(number, config.region);
      if (!to) return end("That is not a phone number we can read. Dial again.");
      if (amountText === undefined) return con("Enter the amount:");
      const amount = parseAmount(amountText);
      if (!amount) return end("Enter an amount like 5 or 2.50. Dial again.");
      if (confirm === undefined) return con(`Send ${formatAmount(amount)} to ${to}?\n1 Confirm\n2 Cancel`);
      if (confirm !== "1") return end("Cancelled. Nothing was sent.");
      if (pin === undefined) return con("Enter your PIN to send:");
      // A carrier retry after the send was recorded must not cost a PIN check or send again.
      if (payments.existing(requestId)) return end(SEND_RESULT.queued);
      const u = await wallets.unlock(phone, pin);
      if (!u.ok) return end(refusal(u));
      return end(SEND_RESULT[payments.send(u.user, u.account, to, amount, requestId)]);
    }

    if (choice === "4") {
      const [oldPin, newPin, again] = rest;
      if (oldPin === undefined) return con("Enter your current PIN:");
      if (newPin === undefined) return con("Enter a new PIN of 4 to 6 digits:");
      if (again === undefined) return con("Enter the new PIN again:");
      if (newPin !== again) return end("The new PINs did not match. Nothing changed.");
      const result = await wallets.changePin(phone, oldPin, newPin);
      if (result === "changed") return end("PIN changed.");
      if (result === "trivial") return end(`That PIN is too easy to guess. ${PIN_RULES}`);
      return end(result.ok ? "Nothing changed." : refusal(result));
    }

    return end("That is not on the menu. Dial again.");
  }

  // Replies to recent webhooks, so a carrier retry gets the same answer. Memory only: keys are hashes.
  const replies = new Map<string, Promise<string>>();
  function once(key: string, run: () => Promise<string>): Promise<string> {
    let reply = replies.get(key);
    if (!reply) {
      reply = run();
      replies.set(key, reply);
      setTimeout(() => replies.delete(key), 3 * 60_000).unref();
      reply.catch(() => replies.delete(key));
    }
    return reply;
  }

  return {
    /** `text` is Africa's Talking style: every entry of the session so far, joined by "*". */
    ussd(phone: string, sessionId: string, text: string): Promise<string> {
      const session = box.requestId(`ussd|${phone}|${sessionId}`);
      return once(box.requestId(`${session}|${text}`), () => {
        db.run("DELETE FROM ussd_sessions WHERE created<?", Date.now() - 3_600_000);
        // The flow is fixed when the session opens, so finishing sign-up cannot turn a PIN into a menu choice.
        db.run("INSERT OR IGNORE INTO ussd_sessions(id,flow,created) VALUES(?,?,?)", session, wallets.byPhone(phone) ? "menu" : "signup", Date.now());
        const { flow } = db.get<{ flow: string }>("SELECT flow FROM ussd_sessions WHERE id=?", session)!;
        const parts = text === "" ? [] : text.split("*").map((p) => p.trim());
        return flow === "signup" ? signUp(phone, parts) : mainMenu(phone, parts, session);
      });
    },

    /** Handles one inbound SMS and replies by SMS. */
    sms(phone: string, message: string, messageId: string): Promise<string> {
      const request = box.requestId(`sms|${phone}|${messageId}`);
      return once(request, async () => {
        const reply = await answer(phone, message.trim().split(/\s+/), request);
        if (reply) await messaging.send(phone, reply);
        return reply;
      });
    },
  };

  async function answer(phone: string, words: string[], request: string): Promise<string> {
    const command = words[0]!.toUpperCase();
    const help = `Tuckdial: BAL pin, or SEND amount number pin. A PIN sent by SMS stays in your sent messages. Dialling ${config.ussdCode} is safer.`;
    const noWallet = `No wallet for this number yet. Dial ${config.ussdCode} to open one.`;
    if (command === "BAL" && words.length === 2) {
      const u = await wallets.unlock(phone, words[1]!);
      if (!u.ok) return u.reason === "none" ? noWallet : `Tuckdial: ${refusal(u)}`;
      return `Tuckdial: ${await balanceText(u).catch(() => "could not reach the network. Please try again.")}`;
    }
    if (command === "SEND" && words.length >= 4) {
      if (payments.existing(request)) return ""; // already accepted; its result is texted by the queue
      const amount = parseAmount(words[1]!);
      const to = parsePhone(words.slice(2, -1).join(" "), config.region);
      if (!amount || !to) return `Tuckdial: check the amount and number. SEND amount number pin`;
      const u = await wallets.unlock(phone, words.at(-1)!);
      if (!u.ok) return u.reason === "none" ? noWallet : `Tuckdial: ${refusal(u)}`;
      const result = payments.send(u.user, u.account, to, amount, request);
      return result === "queued" ? "" : `Tuckdial: ${SEND_RESULT[result]}`;
    }
    return help;
  }
}

export type Menu = ReturnType<typeof createMenu>;
