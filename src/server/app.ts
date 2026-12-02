import { createHash } from "node:crypto";
import { Hono } from "hono";
import { ApiError, auditStatement, forbidden, hourBucket, id, invalid, notFound, num, readSettings, str } from "./core.ts";
import type { Actor, Context, Env, Files, Handler, Router, Store } from "./core.ts";
import { getConfig } from "./config.ts";
import { daily, maintenanceReadOnly, registerAdmin } from "./admin.ts";
import { authenticate, generateKey, registerIdentity, signGuest, validateKeys } from "./identity/index.ts";
import { registerBank } from "./question-bank/index.ts";
import { registerPapers } from "./papers/index.ts";
import { ensureBuiltInTemplates } from "./papers/templates.ts";
import { applyDue, gradePending, registerSessions } from "./sessions/index.ts";
import { registerSharing } from "./sharing.ts";
import { createMail } from "./mail.ts";
import type { Transport } from "./mail.ts";
import { schemaVersion, trackedStore } from "./store.ts";

type After = (job: Promise<unknown>) => void;
interface RequestOptions {
  after: After;
  ip?: string;
}

interface RuntimeOptions {
  db: Store;
  files: Files;
  mailTransport: Transport;
  env: Env;
  now?: () => Date;
  serving?: boolean;
}

const maxBody = 3 * 1024 * 1024;
const cachedPaths = new Set(["/api/v1/taxonomy", "/api/v1/templates"]);
export const sweepCron = "*/30 * * * *";
export const dailyCron = "0 2 * * *";

const noUser = (role = ""): Actor => ({
  userId: "", role, email: "", name: "", ip: "", requestId: "", userAgent: "",
  guestAttemptId: "", guestRoomId: "", mustChange: false,
});

async function decodeBody(request: Request) {
  if (!request.body) return {};
  const reader = request.body.getReader();
  const pieces: string[] = [];
  const decoder = new TextDecoder();
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBody) {
        await reader.cancel();
        throw invalid("body", "Request body too large or unreadable");
      }
      pieces.push(decoder.decode(value, { stream: true }));
    }
    pieces.push(decoder.decode());
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid("body", "Request body too large or unreadable");
  } finally {
    reader.releaseLock();
  }
  const text = pieces.join("");
  try {
    return text.trim() ? JSON.parse(text) : {};
  } catch {
    throw invalid("body", "Invalid JSON");
  }
}

function requestHeaders(): Headers {
  return new Headers({
    "X-Request-Id": id(),
    "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cache-Control": "no-store",
  });
}

function writeError(error: unknown, headers: Headers) {
  const requestId = headers.get("X-Request-Id");
  if (!(error instanceof ApiError)) {
    console.error("API request failed", { requestId, error });
    return Response.json({ error: {
      code: "internal", message: "Something went wrong. Please try again.", details: null, requestId,
    } }, { status: 500, headers });
  }
  return Response.json({ error: {
    code: error.code, message: error.message, details: error.details ?? null, requestId,
  } }, { status: error.status, headers });
}

export function unavailable(error: unknown) {
  const headers = requestHeaders();
  console.error("Application startup failed", { requestId: headers.get("X-Request-Id"), error });
  return Response.json({ error: { code: "internal", message: "Service is starting or misconfigured", requestId: headers.get("X-Request-Id") } },
    { status: 503, headers });
}

export function createRuntime(options: RuntimeOptions) {
  const env = getConfig(options.env, options.serving);
  env.JWT_PRIVATE_KEY_CURRENT ||= generateKey();
  validateKeys(env);
  const now = options.now ?? (() => new Date());
  const db = trackedStore(options.db, now);
  const mail = createMail(db, env, now, options.mailTransport);
  const app = new Hono<{ Bindings: RequestOptions }>();
  const routes: { method: string; path: string; access: Parameters<Router["route"]>[2]; handler: Handler }[] = [];
  const router: Router = { route: (method, path, access, handler) => { routes.push({ method, path, access, handler }); } };

  function makeContext(request: Request, actor: Actor, headers: Headers, parameters: (name: string) => string, requestOptions: RequestOptions): Context {
    const url = new URL(request.url);
    let settings: ReturnType<Context["settings"]> | undefined;
    let body: Promise<unknown> | undefined;
    const cookieSuffix = env.COOKIE_SECURE === "true" ? "; Secure" : "";
    const context: Context = {
      actor, db, env, files: options.files, mail, request, url, now, param: parameters,
      q: (name) => url.searchParams.get(name)?.trim() ?? "",
      body: () => body ??= decodeBody(request),
      settings: () => settings ??= readSettings(db, env),
      audit: (action, entityType, entityId, before, after) => auditStatement(actor, now(), action, entityType, entityId, before, after),
      async hit(scope, identity, limit) {
        const row = await db.one(`INSERT INTO counters(name, value) VALUES (?, 1)
          ON CONFLICT(name) DO UPDATE SET value = counters.value + 1 RETURNING value`,
        `rl:${hourBucket(now())}:${scope}:${identity.toLowerCase()}`);
        if (!row) throw new Error("Rate limit counter returned no value");
        return num(row, "value") <= limit;
      },
      async verifyTurnstile(token) {
        if (!env.TURNSTILE_SECRET) return true;
        if (!token.trim()) return false;
        const form = new URLSearchParams({ secret: env.TURNSTILE_SECRET, response: token });
        if (actor.ip) form.set("remoteip", actor.ip);
        const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST", body: form, signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) throw new Error(`Turnstile responded with ${response.status}`);
        const result: unknown = await response.json();
        return typeof result === "object" && result !== null && "success" in result && result.success === true;
      },
      async guestToken(attemptId, roomId, expires) {
        context.setCookie("qp_guest", await signGuest(context, attemptId, roomId, expires), "/api/v1/attempts", expires);
      },
      setCookie(name, value, path, expires) {
        headers.append("Set-Cookie", `${name}=${encodeURIComponent(value)}; Path=${path}; Expires=${expires.toUTCString()}; Max-Age=${Math.max(0, Math.floor((expires.valueOf() - now().valueOf()) / 1000))}; HttpOnly; SameSite=Strict${cookieSuffix}`);
      },
      clearCookie(name, path) {
        headers.append("Set-Cookie", `${name}=; Path=${path}; Max-Age=0; HttpOnly; SameSite=Strict${cookieSuffix}`);
      },
      cookie(name) {
        for (const cookie of request.headers.get("Cookie")?.split(";") ?? []) {
          const value = cookie.trim();
          if (value.startsWith(`${name}=`)) {
            try { return decodeURIComponent(value.slice(name.length + 1)); } catch { return ""; }
          }
        }
        return "";
      },
      after(job) {
        requestOptions.after(job.catch((error: unknown) => { console.error("Background task failed", error); }));
      },
    };
    return context;
  }

  registerIdentity(router);
  registerBank(router);
  registerPapers(router);
  registerSessions(router);
  registerSharing(router);
  registerAdmin(router, () => mail);

  routes.sort((a, b) => (a.path.match(/:/g)?.length ?? 0) - (b.path.match(/:/g)?.length ?? 0));
  for (const { method, path, access, handler } of routes) {
    app.on(method, path, async (route) => {
      const headers = requestHeaders();
      const actor = noUser();
      const opts = route.env;
      const c = makeContext(route.req.raw, actor, headers, (name) => route.req.param(name) ?? "", opts);
      actor.requestId = headers.get("X-Request-Id") ?? "";
      actor.ip = opts.ip ?? "";
      actor.userAgent = c.request.headers.get("User-Agent") ?? "";
      const write = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
      try {
        if (write) {
          if (c.request.headers.get("X-Requested-With") !== "qp-web") throw forbidden("Missing X-Requested-With header");
          const origin = c.request.headers.get("Origin");
          if (origin && origin !== env.PUBLIC_ORIGIN && origin !== c.url.origin) throw forbidden("Cross-origin request rejected");
          if (Number(c.request.headers.get("Content-Length")) > maxBody) throw invalid("body", "Request body too large or unreadable");
        }
        let expired = false;
        const accessToken = c.cookie("qp_at");
        const guestToken = c.cookie("qp_guest");
        if (accessToken || guestToken) {
          try {
            const user = await authenticate(c, accessToken || guestToken);
            if (user) Object.assign(actor, user);
            else if (accessToken && guestToken && accessToken !== guestToken) {
              const guest = await authenticate(c, guestToken);
              if (guest?.role === "guest") Object.assign(actor, guest);
            }
          } catch (error) {
            if (!(error instanceof ApiError) || error.code !== "token_expired") throw error;
            expired = true;
          }
        }
        if (access !== "public") {
          if (!actor.role || (actor.role === "guest" && access !== "guest")) {
            throw expired ? new ApiError(401, "token_expired", "Access token expired")
              : new ApiError(401, "unauthenticated", "Please log in");
          }
          if (actor.mustChange && access !== "must-change") {
            throw new ApiError(403, "password_change_required", "Please change your password first");
          }
          if ((access === "admin" && actor.role !== "admin") ||
              (access === "staff" && actor.role !== "admin" && actor.role !== "setter")) {
            throw forbidden("You do not have permission to do this");
          }
        }
        if (write && !c.url.pathname.startsWith("/api/v1/auth/") &&
            c.url.pathname !== "/api/v1/settings" && (await c.settings()).readOnly) throw maintenanceReadOnly();
        const result = await handler(c);
        if (result instanceof Response) {
          for (const [key, value] of result.headers) if (key !== "set-cookie") headers.set(key, value);
          for (const value of result.headers.getSetCookie()) headers.append("Set-Cookie", value);
          return new Response(result.body, { status: result.status, headers });
        }
        if (result === undefined) return new Response(null, { status: 204, headers });
        const json = JSON.stringify(result);
        if (method === "GET" && cachedPaths.has(path)) {
          const tag = `"${createHash("sha256").update(json).digest("hex").slice(0, 16)}"`;
          headers.set("ETag", tag);
          headers.set("Cache-Control", "private, no-cache");
          if (c.request.headers.get("If-None-Match") === tag) return new Response(null, { status: 304, headers });
        }
        headers.set("Content-Type", "application/json; charset=utf-8");
        return new Response(json, { headers });
      } catch (error) {
        return writeError(error, headers);
      }
    });
  }
  app.notFound(() => writeError(notFound("Endpoint"), requestHeaders()));

  const systemContext = () => makeContext(new Request(env.PUBLIC_ORIGIN ?? "http://localhost:8787"), noUser("system"),
    new Headers(), () => "", { after: () => {} });
  return {
    env, db, mail,
    get system() { return systemContext(); },
    async startup() {
      const version = await schemaVersion(db);
      if (version < Number(env.MIN_SCHEMA_VERSION)) {
        throw new Error(`Schema version ${version} is older than ${env.MIN_SCHEMA_VERSION}; apply migrations first`);
      }
      await mail.syncSenders();
      await ensureBuiltInTemplates(systemContext());
    },
    fetch(request: Request, requestOptions: RequestOptions) { return app.fetch(request, requestOptions); },
    async scheduled(cron: string) {
      const system = systemContext();
      if (cron === dailyCron) return daily(system);
      if (cron !== sweepCron) throw new Error(`Unknown cron schedule: ${cron}`);
      const timestamp = now().toISOString();
      let roomsChanged = 0;
      let attemptsGraded = 0;
      for (const row of await db.query(`SELECT * FROM rooms WHERE deleted_at IS NULL AND (status = 'open' OR
        (status = 'scheduled' AND (opens_at <= ? OR closes_at <= ?)))`, timestamp, timestamp)) {
        if (str(await applyDue(system, row), "status") !== str(row, "status")) roomsChanged++;
      }
      for (const row of await db.query(`SELECT DISTINCT room_id FROM attempts WHERE status IN ('submitted','auto_submitted')
        AND mcq_score IS NULL LIMIT 20`)) {
        attemptsGraded += await gradePending(system, str(row, "room_id"), 25);
      }
      return { roomsChanged, attemptsGraded, emailsSent: await mail.processDue(20) };
    },
  };
}
