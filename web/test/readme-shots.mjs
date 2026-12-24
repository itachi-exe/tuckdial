// Takes every README screenshot from the live site, with real BSC testnet payments.
//   SITE_URL=https://tuckdial.vercel.app WIDTH=1440 SHOTS=../docs/screenshots node test/readme-shots.mjs
import { mkdirSync } from "node:fs";
import { site, browser, page, errors, shot, see, press, key, answer, pick, mode, dial, signUp, balance, send } from "./phone.mjs";

const out = process.env.SHOTS ?? "../docs/screenshots";
mkdirSync(out, { recursive: true });
const take = async (name, selector) => {
  if (selector) await page.locator(selector).evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 24));
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log("shot", name);
};
const text = () => page.locator("#banner").waitFor({ timeout: 150_000 });
try {
  await page.goto(site);
  await page.locator("#phones button").nth(2).waitFor();
  await take("landing");
  await dial("Create a PIN");
  await take("open-wallet", "#try");
  await key("end");
  await signUp("4071");
  await pick("Phone B");
  await signUp("5802");
  await pick("Phone A");
  await press(page.locator("#fund"));
  await page.locator("#notice", { hasText: "100.00 test dollars added" }).waitFor({ timeout: 90_000 });
  await balance("4071", "100.00");
  await take("balance", "#try");
  await dial();
  await answer("2");
  await see("Enter the phone number");
  await press(page.locator("#contacts button", { hasText: "Phone B" }));
  await key("ok");
  await see("Enter the amount");
  await answer("12#50");
  await see("1 Confirm");
  await take("confirm", "#try");
  await key("end");
  await send("4071", "Phone B", "12.50");
  await text();
  await page.locator("a[href*='testnet.bscscan.com/tx/']").first().waitFor({ timeout: 90_000 });
  console.log("transfer", await page.locator("a[href*='testnet.bscscan.com/tx/']").first().getAttribute("href"));
  await balance("4071", "87.50");
  await take("paid", "#try");
  await send("4071", "Phone C", "20");
  await page.waitForTimeout(45_000);
  await pick("Phone C");
  await page.locator("[data-mode=texts]").click();
  await page.locator("#scr-body", { hasText: "Tuckdial" }).waitFor({ timeout: 120_000 });
  await take("invite", "#try");
  await page.locator("[data-mode=menu]").click();
  await signUp("6913");
  for (let i = 0; ; i++) {
    await page.waitForTimeout(12_000);
    try { await balance("6913", "20.00"); break; } catch (e) { if (i === 4) throw e; await key("ok").catch(() => {}); }
  }
  await take("claimed", "#try");
  await take("who-sees-what", "#see");
  console.log("links", await page.locator("a[href*='testnet.bscscan.com/tx/']").evaluateAll((a) => a.map((x) => x.href)));
  console.log("PASS", errors);
} catch (error) {
  console.log("LCD:", await page.locator("#scr-body").innerText().catch(() => "?"));
  await page.screenshot({ path: `${out}/failed.png` });
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
