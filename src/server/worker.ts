import { createRuntime, unavailable } from "./app.ts";
import type { Env } from "./core.ts";
import { bootstrapConfiguredUsers } from "./identity/index.ts";
import { d1Store, r2Files, workerSmtp } from "./worker-ports.ts";

export interface Bindings {
  APP_ENV?: string;
  PUBLIC_ORIGIN?: string;
  DB: D1Database;
  FILES: R2Bucket;
  ASSETS: { fetch(request: Request): Promise<Response> };
}

const runtimes = new WeakMap<Bindings, { runtime: ReturnType<typeof createRuntime>; ready: boolean }>();

async function startup(bindings: Bindings, request?: Request) {
  const previewOrigin = bindings.APP_ENV === "dev" && !bindings.PUBLIC_ORIGIN && request
    ? new URL(request.url).origin : undefined;
  let state = runtimes.get(bindings);
  if (!state || (previewOrigin && state.runtime.env.PUBLIC_ORIGIN !== previewOrigin)) {
    const env: Env = {};
    for (const [key, value] of Object.entries(bindings)) if (typeof value === "string") env[key] = value;
    if (previewOrigin) env.PUBLIC_ORIGIN = previewOrigin;
    state = { runtime: createRuntime({ env, db: d1Store(bindings.DB), files: r2Files(bindings.FILES), mailTransport: workerSmtp(env) }), ready: false };
    runtimes.set(bindings, state);
  }
  if (!state.ready) {
    await state.runtime.startup();
    await bootstrapConfiguredUsers(state.runtime.system);
    state.ready = true;
  }
  return state.runtime;
}

export default {
  async fetch(request, env, ctx) {
    try {
      const runtime = await startup(env, request);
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
