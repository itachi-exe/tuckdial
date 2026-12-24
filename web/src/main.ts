import "./style.css";
import { api, ApiError, recentRequests, type Message, type PublicView, type Session, type Ussd } from "./api.ts";

interface Phone {
  number: string;
  name: string;
  mode: "menu" | "texts";
  /** Open menu session on the gateway, if any. */
  sessionId: string | null;
  screen: string;
  ended: boolean;
  typed: string;
  draft: string;
  busy: boolean;
  /** Bumped on hang up so a late reply is ignored. */
  turn: number;
  inbox: Message[] | null;
  sent: Message[];
  seen: number;
  balance: string | null;
  chain: PublicView | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: (Node | string)[]) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids);
  return el;
}
const short = (hex: string) => `${hex.slice(0, 8)}…${hex.slice(-6)}`;
const pretty = (n: string) => n.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 $1 $2 $3");
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/\.?$/, ".");

const STORE = "tuckdial-session";
let session: Session | null = null;
let phones: Phone[] = [];
let active = 0;
let generation = 0;
const me = () => phones[active];

const newPhone = (number: string, i: number): Phone => ({
  number, name: `Phone ${"ABC"[i]}`, mode: "menu", sessionId: null, screen: "", ended: false, typed: "", draft: "",
  busy: false, turn: 0, inbox: null, sent: [], seen: 0, balance: null, chain: null,
});

// ---------- notices and blocking states ----------

let noticeTimer = 0;
function notice(text: string, bad = false) {
  const el = $("notice");
  el.textContent = text;
  el.classList.toggle("bad", bad);
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => (el.textContent = ""), 7000);
}

function block(title: string, text: string, label: string, action: () => void) {
  generation++;
  $("blocker-title").textContent = title;
  $("blocker-text").textContent = text;
  const button = $<HTMLButtonElement>("blocker-action");
  button.textContent = label;
  button.onclick = () => {
    $("blocker").hidden = true;
    setInert(false);
    action();
  };
  $("blocker").hidden = false;
  setInert(true);
  button.focus({ preventScroll: true });
}
const setInert = (on: boolean) => document.querySelectorAll<HTMLElement>(".side, .device, .views").forEach((el) => (el.inert = on));

const expired = () => {
  sessionStorage.removeItem(STORE);
  block("This demo session ended", "Sessions last two hours and end when the gateway restarts. Start a new one to get three fresh phones.", "Start a new session", () => void start());
};
const offline = () =>
  block("The gateway is not answering", "The phone cannot reach Tuckdial. Check that the demo is running, then try again. A payment already sending will still be tracked by the gateway.", "Try again", () => void (session ? resume() : start()));

let pollPause = 0;
function fail(error: unknown) {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 0) offline();
  else if (error.status === 401) expired();
  else if (error.status === 429) {
    pollPause = Date.now() + 15_000;
    notice(`${sentence(error.message)} Wait a moment, then try again.`, true);
  } else notice(sentence(error.message), true);
}

// ---------- session ----------

async function start() {
  session = null;
  phones = [];
  active = 0;
  render();
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "null") as Session | null;
    const fresh = saved && saved.expiresAt > Date.now() ? saved : await api<Session>("/sim/sessions", undefined, {});
    sessionStorage.setItem(STORE, JSON.stringify(fresh));
    session = fresh;
    phones = fresh.phones.map(newPhone);
    render();
    await resume();
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      block("Too many demo sessions", "This gateway limits how many sessions can be opened in an hour. Try again later.", "Try again", () => void start());
    } else if (error instanceof ApiError && error.status === 404) {
      block("The simulator is switched off", "This gateway has the phone simulator turned off.", "Try again", () => void start());
    } else fail(error);
  }
}

/** Refresh every phone once, then let the poll loop carry on. */
async function resume() {
  const current = ++generation;
  try {
    for (const p of phones) {
      await refresh(p, true, true);
      p.seen = p.inbox?.length ?? 0;
    }
  } catch (error) {
    return fail(error);
  }
  render();
  void poll(current);
}

async function refresh(p: Phone, inbox: boolean, chain: boolean) {
  const q = `?phone=${encodeURIComponent(p.number)}`;
  if (inbox) p.inbox = (await api<{ messages: Message[] }>(`/sim/outbox${q}`, session!.token)).messages;
  if (chain) p.chain = await api<PublicView>(`/sim/public${q}`, session!.token);
}

/** About 40 requests a minute, leaving the rest of the gateway's 120 for what the visitor does. */
async function poll(current: number) {
  for (let tick = 1; current === generation; tick++) {
    await new Promise((r) => setTimeout(r, 1000));
    // Keep room under the gateway's limit: the visitor's own actions matter more than the background.
    const recent = recentRequests();
    if (current !== generation || document.hidden || Date.now() < pollPause || recent > 100) continue;
    // A fast visitor gets fewer background checks, but the phone in hand still gets its texts.
    const tight = recent > 60;
    try {
      for (const [i, p] of phones.entries()) {
        const mine = i === active;
        const inbox = tick % (mine ? 3 : 9) === 0 && (mine || !tight);
        const chain = mine && tick % 6 === 0 && !tight;
        if (!inbox && !chain) continue;
        const texts = p.inbox?.length ?? 0;
        await refresh(p, inbox, chain);
        // A new text usually means a payment settled, so show it on the chain side straight away.
        if (mine && !chain && (p.inbox?.length ?? 0) > texts) await refresh(p, false, true);
      }
      if (current === generation) renderLive();
    } catch (error) {
      if (current === generation) fail(error);
    }
  }
}

// ---------- phone actions ----------

const asksFor = (p: Phone) => {
  if (!p.sessionId || p.ended) return "code";
  if (/PIN/.test(p.screen) && /(:|again:)$/.test(p.screen.trim())) return "pin";
  if (/Enter the phone number/.test(p.screen)) return "number";
  if (/Enter the amount/.test(p.screen)) return "amount";
  return "choice";
};

async function ussd(p: Phone, input?: string) {
  const turn = ++p.turn;
  p.busy = true;
  render();
  try {
    const reply = await api<Ussd>("/sim/ussd", session!.token, {
      phone: p.number,
      ...(input === undefined ? {} : { sessionId: p.sessionId, input }),
    });
    if (turn !== p.turn) {
      if (!reply.done) await hangUp(p, reply.sessionId);
      return;
    }
    p.sessionId = reply.done ? null : reply.sessionId;
    p.screen = reply.screen;
    p.ended = reply.done;
    p.typed = "";
    const balance = /Balance: ([\d.]+)/.exec(reply.screen)?.[1];
    if (balance) p.balance = balance;
    if (reply.done) void refresh(p, true, true).then(renderLive).catch(fail);
  } catch (error) {
    if (turn !== p.turn) return;
    if (error instanceof ApiError && error.status === 410) {
      p.sessionId = null;
      p.ended = true;
      p.screen = "The menu timed out. Dial again.";
    } else fail(error);
  } finally {
    if (turn === p.turn) p.busy = false;
    render();
  }
}

const hangUp = (p: Phone, sessionId: string) => api("/sim/ussd", session!.token, { phone: p.number, sessionId, end: true }).catch(fail);

async function sendSms() {
  const p = me();
  const message = p?.draft.trim();
  if (!p || !message || p.busy) return;
  p.busy = true;
  p.draft = "";
  p.sent.push({ text: message, at: Date.now() });
  p.balance = null;
  render();
  try {
    await api("/sim/sms", session!.token, { phone: p.number, message });
    await refresh(p, true, true);
    const balance = /Balance: ([\d.]+)/.exec(p.inbox?.at(-1)?.text ?? "")?.[1];
    if (balance) p.balance = balance;
  } catch (error) {
    fail(error);
  } finally {
    p.busy = false;
    render();
  }
}

function press(key: string) {
  const p = me();
  if (!p || !session) return;
  if (p.mode === "texts") {
    if (key === "ok") return void sendSms();
    if (key === "end") return setMode("menu");
    p.draft = key === "back" ? p.draft.slice(0, -1) : (p.draft + key).slice(0, 160);
    return renderDevice();
  }
  if (key === "end") {
    p.turn++;
    if (p.sessionId) void hangUp(p, p.sessionId);
    Object.assign(p, { sessionId: null, screen: "", ended: false, typed: "", busy: false });
    return render();
  }
  if (p.busy) return;
  if (p.ended) {
    Object.assign(p, { ended: false, screen: "", typed: "" });
    if (key === "ok" || key === "back") return render();
  }
  if (key === "back") p.typed = p.typed.slice(0, -1);
  else if (key === "ok") {
    if (p.sessionId) {
      if (p.typed) return void ussd(p, p.typed);
      return notice("Type your answer on the keypad first.");
    }
    if (p.typed && p.typed !== session.ussdCode) {
      p.screen = `Only ${session.ussdCode} works here.`;
      p.ended = true;
      p.typed = "";
    } else {
      p.typed = "";
      return void ussd(p);
    }
  } else if (!p.sessionId) p.typed = (p.typed + key).slice(0, 16);
  else {
    const want = asksFor(p);
    const char = want === "amount" && key === "#" ? "." : key;
    const allowed = want === "amount" ? /[\d.]/ : /\d/;
    if (allowed.test(char)) p.typed = (p.typed + char).slice(0, want === "pin" ? 6 : want === "choice" ? 1 : 15);
  }
  renderDevice();
}

function setMode(mode: Phone["mode"]) {
  const p = me();
  if (!p) return;
  p.mode = mode;
  render();
}

async function fund() {
  const p = me();
  const button = $<HTMLButtonElement>("fund");
  if (!p || !session || button.ariaBusy === "true") return;
  button.ariaBusy = "true";
  button.textContent = `Adding to ${p.name}`;
  try {
    const { amount } = await api<{ amount: string }>("/sim/fund", session.token, { phone: p.number });
    p.balance = null;
    notice(`${amount} test dollars added to ${p.name}. Check the balance on the phone.`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) notice(`Open a wallet on ${p.name} first: call ${session.ussdCode} and set a PIN.`, true);
    else fail(error);
  } finally {
    button.ariaBusy = "false";
    render();
  }
}

// ---------- rendering ----------

const skeletons = (n: number) => Array.from({ length: n }, () => h("div", { className: "skeleton" }));
let lastBody = "";

function renderDevice() {
  const p = me();
  const body = $("scr-body");
  const entry = $("scr-entry");
  const sms = $<HTMLFormElement>("sms");
  const input = $<HTMLInputElement>("sms-input");
  const contacts = $("contacts");
  $("scr-name").textContent = p?.name ?? "";
  $("scr-number").textContent = p ? pretty(p.number) : "";
  document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => (b.ariaPressed = String(b.dataset.mode === (p?.mode ?? "menu"))));

  if (!p) {
    lastBody = "";
    body.replaceChildren(...skeletons(5));
    entry.hidden = sms.hidden = contacts.hidden = true;
    return;
  }
  const texts = p.mode === "texts";
  if (texts) p.seen = p.inbox?.length ?? 0;
  const unread = (p.inbox?.length ?? 0) - p.seen;
  $("unread").hidden = unread < 1;
  $("unread").textContent = String(unread);
  $("banner").hidden = texts || unread < 1;
  sms.hidden = !texts;
  if (input.value !== p.draft) input.value = p.draft;
  $("ok").textContent = texts ? "Send" : p.sessionId ? "OK" : p.ended ? "Done" : "Call";

  const want = asksFor(p);
  entry.hidden = texts || p.busy || p.ended || !p.sessionId;
  $("entry-text").textContent = want === "pin" ? "•".repeat(p.typed.length) : p.typed;
  entry.ariaLabel = want === "pin" ? `${p.typed.length} digits of PIN entered` : `Entered: ${p.typed || "nothing"}`;

  contacts.hidden = texts || p.busy || want !== "number";
  if (!contacts.hidden && contacts.dataset.for !== p.number) {
    contacts.dataset.for = p.number;
    contacts.replaceChildren(
      ...phones.filter((o) => o !== p).map((o) =>
        h("button", { type: "button", textContent: o.name, onclick: () => ((p.typed = o.number.slice(2)), renderDevice()) })),
    );
  }

  // Only rebuild the screen when its content changed, so scrolling and screen readers are left alone.
  const messages = [...(p.inbox ?? []), ...p.sent.map((m) => ({ ...m, mine: true }))].sort((a, b) => a.at - b.at);
  const signature = JSON.stringify([p.number, p.mode, p.busy, p.screen, p.ended, texts ? messages : [p.sessionId, p.sessionId ? "" : p.typed]]);
  if (signature === lastBody) return;
  lastBody = signature;

  if (texts) {
    body.replaceChildren(
      ...(messages.length
        ? messages.map((m) => h("p", { className: "mine" in m ? "msg mine" : "msg", textContent: m.text }))
        : [h("p", { textContent: "No texts yet." })]),
      ...(p.sent.length ? [h("p", { className: "hint", textContent: "A PIN sent by text stays here. The menu is safer." })] : []),
    );
    body.scrollTop = body.scrollHeight;
    return;
  }
  if (p.busy) body.replaceChildren(h("p", { className: "dots", textContent: "Working" }));
  else if (p.screen) {
    const warn = /^(Wrong PIN|Wallet locked|That PIN|The PINs|The new PINs|That is not|Could not|Only )/.test(p.screen);
    body.replaceChildren(h("p", { className: warn ? "warn" : "", textContent: p.screen }));
    if (p.ended) body.append(h("p", { className: "hint", textContent: "Menu closed. Press Done." }));
    if (want === "amount") body.append(h("p", { className: "hint", textContent: "# types a decimal point." }));
  } else {
    body.replaceChildren(
      p.typed
        ? h("p", { className: "big", textContent: p.typed })
        : h("p", { textContent: `Call ${session!.ussdCode}\nto open Tuckdial.` }),
      h("p", { className: "hint", textContent: p.typed ? "Press Call." : "Press Call to dial it." }),
    );
  }
  body.scrollTop = 0;
}

let lastLive = "";
function renderViews() {
  const p = me();
  $("owner-title").textContent = `What ${p?.name ?? "Phone A"}'s owner sees`;
  const owner = $("owner");
  const pub = $("public");
  const signature = JSON.stringify(p ? [p.number, p.balance, p.inbox, p.chain] : null);
  if (signature === lastLive) return;
  lastLive = signature;
  if (!p || !p.chain || !p.inbox) {
    owner.replaceChildren(...skeletons(3));
    pub.replaceChildren(...skeletons(5));
    return;
  }
  // Payment news only: balance and help replies are not payments.
  const money = p.inbox.filter((m) => !/BAL pin|Balance:|PIN/.test(m.text)).reverse().slice(0, 12);
  owner.replaceChildren(
    ...(p.balance ? [h("p", { className: "balance" }, "Balance when last checked with the PIN", h("b", { textContent: p.balance }))] : []),
    money.length
      ? h("ul", { className: "feed" }, ...money.map((m) => h("li", { textContent: m.text.replace(/^Tuckdial: (.)/, (_, first: string) => first.toUpperCase()) })))
      : h("p", { className: "empty", textContent: "Payment texts, with their amounts, show up here." }),
  );

  const view = p.chain;
  const hash = (value: string, link: boolean) =>
    link && view.chain === "live" && view.explorer
      ? h("a", { href: view.explorer + value, target: "_blank", rel: "noreferrer" }, h("code", { textContent: short(value) }))
      : h("code", { title: value, textContent: short(value) });
  const row = (label: string, value: Node) => h("div", {}, h("span", { textContent: label }), value);
  const amount = (handle: string | null) => h("code", { title: handle ?? "", textContent: handle ? `encrypted ${short(handle)}` : "encrypted, not mined yet" });
  pub.replaceChildren(
    ...(view.chain === "mock" ? [h("p", { className: "mocktag", textContent: "Local test chain records, not BNB testnet." })] : []),
    view.payments.length
      ? h("ul", { className: "records" }, ...view.payments.map((x) =>
          h("li", { className: "record" },
            h("h4", { textContent: x.kind === "claim" ? "Held for a new number" : "Payment" }),
            row("From", hash(x.from, false)),
            row("To", x.kind === "claim" ? h("code", { textContent: `escrow ${short(x.to)}` }) : hash(x.to, false)),
            row("Amount", amount(x.encryptedAmount)),
            row("Record", hash(x.txHash, true)),
            ...(x.release ? [row("Released", hash(x.release.to, false)), row("Record", hash(x.release.txHash, true))] : []),
          )))
      : h("p", { className: "empty", textContent: view.yourAddress ? "No payments from or to this phone yet." : "Nothing yet. This phone has no wallet." }),
  );
}

function renderSwitcher() {
  const holder = $("phones");
  if (!phones.length) return holder.replaceChildren(...skeletons(3));
  if (holder.querySelectorAll("button").length !== 3) {
    holder.replaceChildren(
      ...phones.map((_, i) =>
        h("button", { type: "button", onclick: () => ((active = i), render(), void refresh(me()!, true, true).then(renderLive).catch(fail)) })),
    );
  }
  holder.querySelectorAll("button").forEach((button, i) => {
    const p = phones[i]!;
    const unread = i === active ? 0 : (p.inbox?.length ?? 0) - p.seen;
    button.ariaPressed = String(i === active);
    button.ariaLabel = `${p.name}, ending ${p.number.slice(-4)}${unread > 0 ? `, ${unread} new texts` : ""}`;
    button.replaceChildren(h("strong", { textContent: p.name }), h("small", { textContent: `..${p.number.slice(-4)}` }));
    if (unread > 0) button.append(h("span", { className: "count", textContent: String(unread) }));
  });
}

function renderLive() {
  renderSwitcher();
  renderDevice();
  renderViews();
}

function render() {
  const note = $("chain-note");
  note.hidden = !session;
  note.textContent = session?.chain === "live"
    ? "Running on BNB Smart Chain testnet. Test money only."
    : "Running on a local test chain with stand-in encryption. Nothing here is on BNB testnet, and no real text is sent.";
  if (session) $("code").textContent = session.ussdCode;
  const button = $<HTMLButtonElement>("fund");
  if (button.ariaBusy !== "true") button.textContent = `Add 100.00 test dollars to ${me()?.name ?? "Phone A"}`;
  $("templates").replaceChildren(
    ...([
      ["Balance", "BAL "],
      ["Send", `SEND 5 ${phones[(active + 1) % 3]?.number ?? ""} `],
      ["Help", "HELP"],
    ] as const).map(([label, text]) =>
      h("button", { type: "button", textContent: label, onclick: () => {
        const p = me();
        if (!p) return;
        p.draft = text;
        renderDevice();
        $("sms-input").focus();
      } })),
  );
  renderLive();
}

// ---------- wiring ----------

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"];
const LETTERS: Record<string, string> = { "2": "abc", "3": "def", "4": "ghi", "5": "jkl", "6": "mno", "7": "pqrs", "8": "tuv", "9": "wxyz" };
$("keypad").append(
  ...KEYS.map((k) => {
    const b = h("button", { type: "button" }, h("b", { textContent: k }), ...(LETTERS[k] ? [h("small", { textContent: LETTERS[k] })] : []));
    b.dataset.key = k;
    return b;
  }),
);
$("handset").addEventListener("click", (event) => {
  const key = (event.target as HTMLElement).closest<HTMLElement>("[data-key]")?.dataset.key;
  if (key) press(key);
});
document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement;
  if (event.ctrlKey || event.metaKey || event.altKey || target.tagName === "INPUT") return;
  // Typing works when the simulator has focus, or nothing does.
  if (target !== document.body && !target.closest("#try")) return;
  const onControl = !!target.closest("button, a");
  const key = /^[\d*#]$/.test(event.key) ? event.key
    : event.key === "." ? "#"
    : event.key === "Backspace" ? "back"
    : event.key === "Escape" ? "end"
    : event.key === "Enter" && !onControl ? "ok"
    : null;
  if (!key) return;
  event.preventDefault();
  const button = document.querySelector<HTMLElement>(`#handset [data-key="${key}"]`);
  button?.classList.add("hit");
  setTimeout(() => button?.classList.remove("hit"), 90);
  press(key);
});
$("sms-input").addEventListener("input", (event) => {
  const p = me();
  if (p) p.draft = (event.target as HTMLInputElement).value;
});
$<HTMLFormElement>("sms").addEventListener("submit", (event) => {
  event.preventDefault();
  void sendSms();
});
document.querySelectorAll<HTMLButtonElement>("[data-mode]").forEach((b) => (b.onclick = () => setMode(b.dataset.mode as Phone["mode"])));
$("banner").onclick = () => setMode("texts");
$("fund").onclick = () => void fund();

void start();
