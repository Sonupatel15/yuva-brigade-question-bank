# ADR-0001: TypeScript on Node.js and Cloudflare Workers

**Status:** Accepted; replaces the Go/WebAssembly runtime decision.

Use one TypeScript package with Next.js App Router for pages and shared HTTP handlers for `/api`. Run both on one Node.js listener locally. On Cloudflare, one Worker sends page requests to OpenNext and API requests to the D1-backed handlers, so cookies and browser requests use one origin.

Use Node's built-in SQLite module locally and Cloudflare D1 in production. Keep the existing migration history, auth token formats, password formats, and API wire contract. SQLite transactions and D1 batches keep related writes together; D1 guarded updates abort a batch if a version predicate does not change exactly one row. Disk and R2 remain runtime-specific adapters for logos.

Benefits: one language and package manager, no Go/Wasm build, no split frontend deployment, and no new database service. Constraints: Workers are not a Node process and cannot open local SQLite files; `node:sqlite` is only imported by the Node entry point. Test hosted D1, SMTP and Worker limits in an isolated environment before cutover.
