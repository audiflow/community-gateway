import type { WorkerEnv } from "./env";
import { handleRequest } from "./handler";
import { createAdminServices, createSubmissionServices } from "./services";

export default {
  fetch(request, env, ctx): Promise<Response> {
    return handleRequest(request, {
      siteKey: env.TURNSTILE_SITE_KEY,
      services: () => createSubmissionServices(env),
      admin: () => createAdminServices(env),
      now: () => Date.now(),
      newId: () => crypto.randomUUID(),
      waitUntil: (promise) => ctx.waitUntil(promise),
    });
  },
} satisfies ExportedHandler<WorkerEnv>;
