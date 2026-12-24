// A visitor who clicks fast must still get new texts promptly: ./demo.sh, then `node test/fast-visitor.mjs`.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const root = join(homedir(), ".cache/ms-playwright");
const chrome = process.env.CHROME ?? (existsSync(root) ? readdirSync(root) : []).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()
  .map((d) => join(root, d, "chrome-linux64/chrome")).find(existsSync);
const browser = await chromium.launch({ executablePath: chrome });
try {
  const page = await browser.newPage();
  await page.goto(process.env.SITE_URL ?? "http://127.0.0.1:4173");
  const phones = page.locator("#phones button");
  await phones.nth(2).waitFor();
  // Each switch makes two requests, so this passes 60 in a minute.
  for (let i = 0; i < 32; i++) await phones.nth(i % 2).click();
  await phones.nth(0).click();
  await page.waitForTimeout(1500);
  // A text reaches Phone A without the page's own code knowing about it.
  const status = await page.evaluate(async () => {
    const s = JSON.parse(sessionStorage.getItem("tuckdial-session"));
    const r = await fetch("/api/sim/sms", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${s.token}` }, body: JSON.stringify({ phone: s.phones[0], message: "HELP" }) });
    return r.status;
  });
  assert.equal(status, 200);
  const from = Date.now();
  await page.locator("#banner").waitFor({ timeout: 12_000 });
  console.log(`PASS new text shown after ${((Date.now() - from) / 1000).toFixed(1)}s`);
} finally {
  await browser.close();
}
