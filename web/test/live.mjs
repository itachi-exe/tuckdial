// Runs against a gateway in live mode: real BSC testnet transactions, so allow a few minutes.
//   SITE_URL=https://tuckdial.vercel.app WIDTH=390 node test/live.mjs
import { site, browser, page, errors, shot, press, pick, signUp, balance, send, noSideScroll } from "./phone.mjs";

const started = Date.now();
const at = (what) => console.log(`${((Date.now() - started) / 1000).toFixed(1)}s ${what}`);
try {
  await page.goto(site);
  await page.locator("#phones button").nth(2).waitFor();
  await signUp("4071");
  await pick("Phone B");
  await signUp("5802");
  await pick("Phone A");
  await press(page.locator("#fund"));
  await page.locator("#notice", { hasText: "100.00 test dollars added" }).waitFor({ timeout: 90_000 });
  await balance("4071", "100.00");
  at("funded, balance 100.00");
  await send("4071", "Phone B", "12.50");
  await page.locator("#banner").waitFor({ timeout: 120_000 });
  at("payment text arrived");
  const link = page.locator("a[href*='testnet.bscscan.com/tx/']").first();
  await link.waitFor({ timeout: 90_000 });
  at(await link.getAttribute("href"));
  await balance("4071", "87.50");
  await pick("Phone B");
  await balance("5802", "12.50");
  at("both balances exact");
  await noSideScroll("live");
  if (errors.length) throw new Error(errors.join("\n"));
  console.log("PASS");
} catch (error) {
  console.log("LCD:", await page.locator("#scr-body").innerText().catch(() => "?"));
  await shot("live-fail");
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
}
