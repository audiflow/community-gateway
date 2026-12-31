import { defineConfig } from "vitest/config";

// Pure modules and the handler with fakes; D1 and the Workers runtime are not needed, so
// plain Node is enough until a test needs @cloudflare/vitest-pool-workers.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
