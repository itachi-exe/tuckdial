import { defineConfig } from "vite";

// The site calls /api on its own origin; vite forwards it to the gateway, so no CORS setup is needed locally.
const proxy = { "/api": { target: process.env.GATEWAY_URL ?? "http://127.0.0.1:8787" } };

export default defineConfig({
  server: { host: "127.0.0.1", proxy },
  preview: { host: "127.0.0.1", proxy },
});
