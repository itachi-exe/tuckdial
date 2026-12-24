import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { createMessaging } from "../src/messaging.ts";

const live = {
  MESSAGING_MODE: "live",
  GATEWAY_PEPPER: "p".repeat(32),
  WEBHOOK_SECRET: "w".repeat(24),
  AT_USERNAME: "sandbox",
  AT_API_KEY: "test-key",
};

test("live mode refuses to start without the pepper or the webhook secret", () => {
  assert.throws(() => loadConfig({ ...live, GATEWAY_PEPPER: "" }), /GATEWAY_PEPPER/);
  assert.throws(() => loadConfig({ ...live, GATEWAY_PEPPER: "short" }), /32/);
  assert.throws(() => loadConfig({ ...live, WEBHOOK_SECRET: "" }), /WEBHOOK_SECRET/);
  assert.throws(() => loadConfig({ CHAIN_MODE: "live" }), /GATEWAY_PEPPER/);
  assert.equal(loadConfig(live).messagingMode, "live");
});

test("live SMS goes to Africa's Talking, simulated phones never do", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const messaging = createMessaging(loadConfig(live), (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response("{}", { status: 201 });
  }) as typeof fetch);
  await messaging.send("+12025550101", "sim");
  assert.equal(calls.length, 0);
  await messaging.send("+442079460018", "hello");
  assert.equal(calls[0]!.url, "https://api.sandbox.africastalking.com/version1/messaging");
  assert.equal((calls[0]!.init.headers as Record<string, string>).apiKey, "test-key");
  assert.equal((calls[0]!.init.body as URLSearchParams).get("to"), "+442079460018");
});
