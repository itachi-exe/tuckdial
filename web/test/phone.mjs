// Shared by the browser tests: opens the site and works the simulated phone like a person would.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

export const site = process.env.SITE_URL ?? "http://127.0.0.1:4173";
export const shots = process.env.SHOTS;
if (shots) mkdirSync(shots, { recursive: true });

function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const root = join(homedir(), ".cache/ms-playwright");
  const dirs = existsSync(root) ? readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  return dirs.map((d) => join(root, d, "chrome-linux64/chrome")).find(existsSync);
}

export const width = Number(process.env.WIDTH ?? 1440);
export const small = width < 760;
export const browser = await chromium.launch({ executablePath: findChrome() });
export const context = await browser.newContext({ viewport: { width, height: small ? 844 : 900 }, hasTouch: small, isMobile: small });
export const page = await context.newPage();
export const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(`${m.text()} ${m.location().url}`));
page.on("pageerror", (e) => errors.push(String(e)));

export const screen = page.locator("#scr-body");
export const step = (name) => console.log(`ok ${name}`);
export const shot = async (name, target = page) => {
  if (!shots) return;
  await page.waitForTimeout(300);
  await target.screenshot({ path: join(shots, `${width}-${name}.png`) });
};
export const see = (text) => screen.filter({ hasText: text }).waitFor({ timeout: 90_000 });
export const press = (locator) => (small ? locator.tap() : locator.click());
export const key = (k) => press(page.locator(`#handset [data-key="${k}"]`));
export const answer = async (digits) => {
  for (const d of digits) await key(d);
  await key("ok");
};
export const pick = (name) => press(page.locator("#phones button", { hasText: name }));
export const mode = (name) => press(page.locator(`[data-mode="${name}"]`));
export const dial = async (menuText = "1 Check balance") => {
  await key("end");
  await key("ok");
  await see(menuText);
};
export async function signUp(pin) {
  await dial("Create a PIN");
  await answer(pin);
  await see("again");
  await answer(pin);
  await see("Your wallet");
}
export async function balance(pin, expected) {
  await dial();
  await answer("1");
  await see("Enter your PIN");
  await answer(pin);
  await see(`Balance: ${expected}`);
}
export async function send(pin, contact, amount) {
  await dial();
  await answer("2");
  await see("Enter the phone number");
  await press(page.locator("#contacts button", { hasText: contact }));
  await key("ok");
  await see("Enter the amount");
  await answer(amount.replace(".", "#"));
  await see("1 Confirm");
  await answer("1");
  await see("Enter your PIN");
  await answer(pin);
  // Either the result or "a text will follow" ends the menu.
  await page.locator("#ok", { hasText: "Done" }).waitFor({ timeout: 90_000 });
  console.log(`   screen: ${(await screen.innerText()).replace(/\n+/g, " / ")}`);
}
export const noSideScroll = async (label) => {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.equal(over, 0, `${label}: horizontal overflow of ${over}px`);
};
