// Drives the real page against a running demo: ./demo.sh, then `npm run e2e` in web/.
import assert from "node:assert/strict";
import { site, shots, width, browser, page, errors, screen, step, shot, see, press, key, answer, pick, mode, dial, signUp, balance, send, noSideScroll } from "./phone.mjs";

try {
  await page.goto(site);
  await page.locator("#phones button", { hasText: "Phone C" }).waitFor();
  await page.locator("#chain-note", { hasText: "local test chain" }).waitFor();
  await noSideScroll("first paint");
  await shot("1-landing");
  step("landing and session");

  await signUp("2468");
  step("Phone A signs up");
  await press(page.locator("#fund"));
  await page.locator("#notice", { hasText: "100.00 test dollars added" }).waitFor({ timeout: 90_000 });
  await balance("2468", "100.00");
  await shot("2-balance", page.locator(".device"));
  step("Phone A funded, balance 100.00");

  await pick("Phone B");
  await signUp("1357");
  await pick("Phone A");
  await send("2468", "Phone B", "12.50");
  step("A sends 12.50 to member B");

  await send("2468", "Phone C", "7.25");
  step("A sends 7.25 to C, who has no wallet");
  await pick("Phone C");
  await press(page.locator("#banner"));
  await see("sent you money");
  await shot("3-invite-text", page.locator(".device"));
  await mode("menu");
  await signUp("8642");
  await mode("texts");
  await see("is in your wallet");
  step("C joins and the held money is released");

  await mode("menu");
  await balance("8642", "7.25");
  await pick("Phone B");
  await balance("1357", "12.50");
  await pick("Phone A");
  await balance("2468", "80.25");
  step("final balances: A 80.25, B 12.50, C 7.25");

  await page.locator("#public .record", { hasText: "Released" }).waitFor();
  assert.equal(await page.locator("#public a").count(), 0, "mock records must not link to an explorer");
  assert.ok(!/7\.25|12\.50/.test(await page.locator("#public").innerText()), "public view leaks an amount");
  step("public view shows the records, no amounts, no explorer links");
  await noSideScroll("after payments");
  await shot("4-balance-and-chain", page.locator("#try"));

  await dial();
  await answer("3");
  await see("Enter your PIN");
  await answer("2468");
  await see("12.50");
  step("recent payments");

  await dial();
  await answer("4");
  await see("PIN");
  await answer("2468");
  await see(/new PIN/i);
  await answer("9753");
  await see(/again/i);
  await answer("9753");
  await see(/changed/i);
  await balance("9753", "80.25");
  step("PIN change");

  // Keyboard only: dial, pick from the menu and enter the PIN.
  await key("end");
  await page.locator("#handset").focus();
  await page.keyboard.press("Enter");
  await see("1 Check balance");
  await page.keyboard.press("1");
  await page.keyboard.press("Enter");
  await see("Enter your PIN");
  await page.keyboard.type("9753");
  await page.keyboard.press("Enter");
  await see("Balance: 80.25");
  step("keyboard");

  await mode("texts");
  await page.fill("#sms-input", "BAL 9753");
  await page.press("#sms-input", "Enter");
  await screen.locator(".msg:not(.mine)", { hasText: "80.25" }).last().waitFor();
  await page.fill("#sms-input", "HELP");
  await page.press("#sms-input", "Enter");
  await screen.locator(".msg:not(.mine)", { hasText: "SEND" }).last().waitFor();
  await shot("5-texts", page.locator(".device"));
  step("SMS commands");

  await mode("menu");
  // The script is far quicker than a person; let the gateway's one-minute request window pass.
  await page.waitForTimeout(61_000);
  for (let i = 0; i < 8; i++) {
    await dial();
    await answer("1");
    await see(/Enter your PIN|locked/i);
    if (/locked/i.test(await screen.innerText())) break;
    await answer("0000");
    await see(/Wrong PIN|locked/i);
    if (/locked/i.test(await screen.innerText())) break;
  }
  await see(/locked/i);
  await shot("6-locked", page.locator(".device"));
  step("wrong PIN leads to lockout");

  assert.deepEqual(errors, [], "console errors");
  step("no console errors");

  // Failures the page must survive, faked at the network edge.
  const stub = (status, error) =>
    page.route("**/api/sim/fund", (r) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error }) }), { times: 1 });
  await stub(429, "too many requests");
  await press(page.locator("#fund"));
  await page.locator("#notice", { hasText: "Wait a moment" }).waitFor();
  step("rate limit notice");
  await stub(401, "session expired");
  await press(page.locator("#fund"));
  await page.locator("#blocker", { hasText: "session ended" }).waitFor();
  await shot("7-expired");
  await press(page.locator("#blocker-action"));
  await page.locator("#phones button", { hasText: "Phone C" }).waitFor();
  await page.locator("#blocker").waitFor({ state: "hidden" });
  step("expired session starts again");
  await page.route("**/api/**", (r) => r.abort());
  // Either the background poll notices first or this click does.
  await page.locator("#fund").click({ timeout: 3000 }).catch(() => {});
  await page.locator("#blocker", { hasText: "not answering" }).waitFor({ timeout: 30_000 });
  await shot("8-offline");
  await page.unroute("**/api/**");
  await press(page.locator("#blocker-action"));
  await page.locator("#blocker").waitFor({ state: "hidden" });
  step("gateway offline and recovery");
  console.log(`PASS at ${width}px`);
} catch (error) {
  if (shots) await page.screenshot({ path: join(shots, `${width}-failure.png`), fullPage: true });
  console.log("screen:", await screen.innerText().catch(() => ""), "| console:", errors.slice(0, 5));
  throw error;
} finally {
  await browser.close();
}
