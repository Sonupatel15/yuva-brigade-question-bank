import { createRuntime, unavailable } from "./app.ts";
import type { Env } from "./core.ts";
import { bootstrapAdmin, bootstrapAdmins } from "./identity/index.ts";
import { d1Store, r2Files, workerSmtp } from "./worker-ports.ts";

export interface Bindings {
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const runtimes = new WeakMap<Bindings, { runtime: ReturnType<typeof createRuntime>; ready: boolean }>();

async function startup(bindings: Bindings) {
  let state = runtimes.get(bindings);
  if (!state) {
    const env: Env = {};
    for (const [key, value] of Object.entries(bindings)) if (typeof value === "string") env[key] = value;
    state = { runtime: createRuntime({ env, db: d1Store(bindings.DB), files: r2Files(bindings.FILES), mailTransport: workerSmtp(env) }), ready: false };
    runtimes.set(bindings, state);
  }
  if (!state.ready) {
    await state.runtime.startup();
    if (state.runtime.env.BOOTSTRAP_ADMIN === "true") {
      if (!state.runtime.env.ADMIN_EMAIL || !state.runtime.env.ADMIN_DEFAULT_PASSWORD) {
        throw new Error("BOOTSTRAP_ADMIN requires ADMIN_EMAIL and ADMIN_DEFAULT_PASSWORD");
      }
      await bootstrapAdmin(state.runtime.system);
    }
    if (state.runtime.env.BOOTSTRAP_ADMINS?.trim()) {
      for (const message of await bootstrapAdmins(state.runtime.system, state.runtime.env.BOOTSTRAP_ADMINS)) {
        if (message.endsWith("created")) console.log("Bootstrap admin", message);
      }
    }
    state.ready = true;
  }
  return state.runtime;
}

export default {
  async fetch(request, env, ctx) {
    try {
      const runtime = await startup(env);
      return await runtime.fetch(request, { ip: request.headers.get("CF-Connecting-IP") ?? undefined, after: (job) => ctx.waitUntil(job) });
    } catch (error) {
      return unavailable(error);
    }
  },
  async scheduled(event, env) {
    const runtime = await startup(env);
    console.log("Scheduled job", event.cron, await runtime.scheduled(event.cron));
  },
} satisfies ExportedHandler<Bindings>;
