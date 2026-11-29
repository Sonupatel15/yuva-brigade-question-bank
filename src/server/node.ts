import { createServer } from "node:http";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { getRequestListener } from "@hono/node-server";
import { isApiPath, startLocalApi } from "./local.ts";
import { localEnv } from "./node-ports.ts";
import { webHeaders } from "./web-headers.ts";

const next: typeof import("next/dist/server/next.js").default = createRequire(import.meta.url)("next");

async function main() {
  const { values } = parseArgs({ options: {
    dev: { type: "boolean" }, port: { type: "string" }, hostname: { type: "string" },
  } });
  const dev = values.dev ?? false;
  const env = localEnv();
  const address = (dev ? process.env.LISTEN_ADDR : env.LISTEN_ADDR) || `127.0.0.1:${dev ? 3000 : 8787}`;
  const parsed = /^(.*):(\d+)$/.exec(address);
  if (!parsed) throw new Error("LISTEN_ADDR must be host:port");
  const port = Number(values.port ?? parsed[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid HTTP port");
  const hostname = values.hostname ?? ((parsed[1] || "127.0.0.1").replace(/^\[|\]$/g, ""));
  env.PUBLIC_ORIGIN ||= `http://localhost:${port}`;

  const server = createServer();
  const app = next({ dev, webpack: true, httpServer: server, hostname, port });
  const api = await startLocalApi(env, dev);
  try {
    await app.prepare();
    const handlePage = app.getRequestHandler();
    const handleApi = getRequestListener((request, { incoming }) => api.fetch(request, incoming.socket.remoteAddress),
      { overrideGlobalObjects: false });
    server.on("request", (request, response) => {
      const path = (request.url ?? "").split("?", 1)[0];
      if (isApiPath(path)) {
        void handleApi(request, response).catch((error: unknown) => {
          console.error("Could not serve the API request", error);
          response.destroy();
        });
        return;
      }
      const headers = webHeaders(dev);
      request.headers["content-security-policy"] = headers["Content-Security-Policy"];
      for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
      void handlePage(request, response).catch((error: unknown) => {
        console.error("Could not serve the Next.js request", error);
        if (response.headersSent) { response.destroy(); return; }
        response.statusCode = 500;
        response.end("Something went wrong. Please try again.");
      });
    });
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(port, hostname, () => {
        server.off("error", reject);
        ready();
      });
    });
    console.log(`Question Paper Platform listening on http://${hostname}:${port}`);

    function shutdown() {
      server.close(() => {
        void Promise.all([api.close(), app.close()]).catch((error: unknown) => {
          console.error("Could not close the application", error);
        });
      });
    }
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  } catch (error) {
    await Promise.all([api.close(), app.close()]);
    throw error;
  }
}

await main();
