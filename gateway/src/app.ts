import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import type { Gateway } from "./gateway.ts";
import { log } from "./log.ts";
import { createMenu } from "./menu.ts";
import { isSim, parsePhone } from "./phone.ts";
import { createSimulator } from "./simulator.ts";

export function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createApp(gw: Gateway, menu = createMenu(gw)) {
  const { config } = gw;
  const app = new Hono();
  app.use(bodyLimit({ maxSize: 8 * 1024 }));
  app.onError((error, c) => {
    log("request_failed", undefined, error);
    return c.json({ error: "something went wrong" }, 500);
  });

  app.use("/api/*", cors({ origin: config.simOrigins, allowHeaders: ["authorization", "content-type"] }));

  app.get("/api/health", (c) =>
    c.json({ ok: true, chain: gw.chain.mode, messaging: gw.messaging.mode, chainId: gw.chain.deployment.chainId, contracts: gw.chain.deployment }),
  );

  // Africa's Talking does not sign callbacks, so the callback URL carries a shared secret.
  app.use("/webhooks/*", async (c, next) => {
    if (!config.webhookSecret || !sameSecret(c.req.query("key") ?? "", config.webhookSecret)) return c.text("unauthorised", 401);
    await next();
  });
  // In live messaging a webhook can never act for a simulated phone.
  const caller = (value: unknown) => {
    const phone = typeof value === "string" ? parsePhone(value, config.region) : null;
    return phone && (config.messagingMode === "mock" || !isSim(phone)) ? phone : null;
  };

  app.post("/webhooks/ussd", async (c) => {
    const form = await c.req.parseBody();
    const phone = caller(form.phoneNumber);
    if (!phone || typeof form.sessionId !== "string") return c.text("bad request", 400);
    return c.text(await menu.ussd(phone, form.sessionId, String(form.text ?? "")));
  });

  app.post("/webhooks/sms", async (c) => {
    const form = await c.req.parseBody();
    const phone = caller(form.from);
    if (!phone || typeof form.id !== "string" || typeof form.text !== "string") return c.text("bad request", 400);
    await menu.sms(phone, form.text, form.id);
    return c.text("ok");
  });

  if (config.simEnabled) {
    app.route("/api/sim", createSimulator(gw, menu));
  }

  return app;
}
