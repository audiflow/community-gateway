import { defineConfig } from "vitest/config";

// Pure modules and the handler with fakes; D1 and the Workers runtime are not needed, so
// plain Node is enough until a test needs @cloudflare/vitest-pool-workers. mac-triage's
// tests use fake `claude` and `gh` runners, so they need nothing installed either.
export default defineConfig({
  test: { include: ["test/**/*.test.ts", "mac-triage/test/**/*.test.ts"] },
});
