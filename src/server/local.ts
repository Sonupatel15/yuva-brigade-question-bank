import { createRuntime, dailyCron, sweepCron } from "./app.ts";
import type { Env } from "./core.ts";
import { diskFiles, nodeSmtp } from "./node-ports.ts";
import { openSQLite } from "./sqlite.ts";

export function isApiPath(path: string) {
  return path === "/api" || path.startsWith("/api/");
}

export async function startLocalApi(env: Env, migrate = false) {
  const sqlite = openSQLite(env.DATABASE_URL);
  try {
    if (migrate) sqlite.migrate();
    const runtime = createRuntime({ db: sqlite.db, files: diskFiles(env.FILES_DIR), env, mailTransport: nodeSmtp(env) });
    await runtime.startup();

    const pending = new Set<Promise<unknown>>();
    function track(job: Promise<unknown>) {
      pending.add(job);
      void job.finally(() => pending.delete(job)).catch(() => {});
    }
    let last = new Date().toISOString().slice(0, 16);
    const cron = setInterval(() => {
      const minute = new Date().toISOString().slice(0, 16);
      if (minute === last) return;
      last = minute;
      for (const [due, schedule] of [[minute.endsWith(":00") || minute.endsWith(":30"), sweepCron], [minute.endsWith("T02:00"), dailyCron]] as const) {
        if (due) track(runtime.scheduled(schedule).then(
          (report) => { console.log("Scheduled job", schedule, report); },
          (error: unknown) => { console.error("Scheduled job failed", schedule, error); },
        ));
      }
    }, 15_000);
    cron.unref();
    return {
      fetch: (request: Request, ip?: string) => runtime.fetch(request, { ip, after: track }),
      async close() {
        clearInterval(cron);
        await Promise.allSettled(pending);
        sqlite.close();
      },
    };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}
