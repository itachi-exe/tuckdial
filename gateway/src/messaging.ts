import type { Config } from "./config.ts";
import { isSim } from "./phone.ts";

export interface OutboxMessage {
  to: string;
  text: string;
  at: number;
}

/**
 * Simulated phones (reserved 555-01XX numbers) always go to the in-memory outbox.
 * In mock mode everything does. Live mode sends real numbers through Africa's Talking.
 */
export function createMessaging(config: Config, fetcher: typeof fetch = fetch) {
  const outbox: OutboxMessage[] = [];
  const host = config.at.username === "sandbox" ? "api.sandbox.africastalking.com" : "api.africastalking.com";
  return {
    mode: config.messagingMode,
    outbox,
    async send(to: string, text: string): Promise<void> {
      if (config.messagingMode === "mock" || isSim(to)) {
        outbox.push({ to, text, at: Date.now() });
        if (outbox.length > 2000) outbox.shift();
        return;
      }
      const body = new URLSearchParams({ username: config.at.username, to, message: text });
      if (config.at.sender) body.set("from", config.at.sender);
      const res = await fetcher(`https://${host}/version1/messaging`, {
        method: "POST",
        headers: { apiKey: config.at.apiKey, accept: "application/json" },
        body,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`sms send failed with status ${res.status}`);
    },
  };
}

export type Messaging = ReturnType<typeof createMessaging>;
