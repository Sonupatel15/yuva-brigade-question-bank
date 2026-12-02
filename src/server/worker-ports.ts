import { connect } from "cloudflare:sockets";
import { Buffer } from "node:buffer";
import type { Env, Files } from "./core.ts";
import { SmtpAuthError } from "./mail.ts";
import type { Transport } from "./mail.ts";
import { normalizeArg, stmt } from "./store.ts";
import type { Row, Statement, Store } from "./store.ts";

type D1Row = Record<string, string | number | number[] | null>;

function rowValues(row: D1Row): Row {
  const result: Row = {};
  for (const [column, value] of Object.entries(row)) result[column] = Array.isArray(value) ? Uint8Array.from(value) : value;
  return result;
}

export function d1Store(db: D1Database): Store {
  const prepare = ({ sql, args }: Statement) => db.prepare(sql).bind(...args.map(normalizeArg)
    .map((arg) => arg instanceof Uint8Array ? Array.from(arg) : arg));
  const guardMismatch = "qp_guard_mismatch";
  const requireOneChange = stmt(`SELECT CASE WHEN changes() = 1 THEN NULL ELSE json_extract('{}', '${guardMismatch}') END`);
  const check = (result: D1Result) => {
    if (!result.success) throw new Error("D1 statement failed");
    return result;
  };
  const store: Store = {
    async query(sql, ...args) {
      const result = await prepare(stmt(sql, ...args)).all<D1Row>();
      check(result);
      return result.results.map(rowValues);
    },
    async one(sql, ...args) {
      const row = await prepare(stmt(sql, ...args)).first<D1Row>();
      return row === null ? undefined : rowValues(row);
    },
    async exec(sql, ...args) { return check(await prepare(stmt(sql, ...args)).run()).meta.changes; },
    async batch(...statements) {
      if (statements.length) for (const result of await db.batch(statements.map(prepare))) check(result);
    },
    async guarded(guard, ...rest) {
      // D1 rolls back the batch when the deliberately invalid JSON path is evaluated.
      try {
        await store.batch(guard, requireOneChange, ...rest);
        return true;
      } catch (error) {
        if (error instanceof Error && (error.message.includes(guardMismatch) ||
            (error.cause instanceof Error && error.cause.message.includes(guardMismatch)))) return false;
        throw error;
      }
    },
  };
  return store;
}

export function r2Files(bucket: R2Bucket): Files {
  return {
    async get(key) {
      const value = await bucket.get(key);
      return value ? { body: new Uint8Array(await value.arrayBuffer()), contentType: value.httpMetadata?.contentType ?? "application/octet-stream" } : undefined;
    },
    async put(key, body, contentType) { await bucket.put(key, Uint8Array.from(body), { httpMetadata: { contentType } }); },
  };
}

export function workerSmtp(env: Env): Transport {
  const hostname = env.SMTP_HOST?.trim();
  if (env.MAIL_MODE === "smtp" && (!hostname || env.SMTP_PORT !== "465")) {
    throw new Error("Workers SMTP requires SMTP_HOST and SMTP_PORT=465 (implicit TLS)");
  }
  return async (sender, message) => {
    if (!hostname) throw new Error("SMTP_HOST is required to send mail");
    if (!/^[^\s<>]+@[^\s<>]+$/.test(message.to) || !/^[^\s<>]+@[^\s<>]+$/.test(sender.email)) {
      throw new Error("Invalid SMTP address");
    }
    const socket = connect({ hostname, port: 465 }, { secureTransport: "on", allowHalfOpen: false });
    const reader = socket.readable.getReader();
    const writer = socket.writable.getWriter();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let remaining = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("SMTP delivery timed out")), 15_000);
    });

    async function line(): Promise<string> {
      for (;;) {
        const index = remaining.indexOf("\r\n");
        if (index >= 0) {
          const result = remaining.slice(0, index);
          remaining = remaining.slice(index + 2);
          return result;
        }
        const next = await reader.read();
        if (next.done) throw new Error("SMTP connection closed before a response");
        remaining += decoder.decode(next.value, { stream: true });
        if (remaining.length > 16_384) throw new Error("SMTP response too long");
      }
    }

    async function response(): Promise<number> {
      for (let i = 0; i < 50; i++) {
        const value = await line();
        if (/^\d{3} /.test(value)) return Number(value.slice(0, 3));
        if (!/^\d{3}-/.test(value)) throw new Error("Invalid SMTP response");
      }
      throw new Error("SMTP response too long");
    }

    async function send(command: string, ...expected: number[]) {
      await writer.write(encoder.encode(`${command}\r\n`));
      const code = await response();
      if (!expected.includes(code)) {
        if (command.startsWith("AUTH ") && (code === 534 || code === 535 || code === 538)) throw new SmtpAuthError("SMTP authentication failed");
        throw new Error(`SMTP rejected command (${code})`);
      }
    }

    const run = async () => {
      await socket.opened;
      if (await response() !== 220) throw new Error("SMTP server rejected connection");
      await send("EHLO qp-platform", 250);
      const auth = Buffer.from(`\0${sender.username ?? sender.email}\0${sender.appPassword}`).toString("base64");
      await send(`AUTH PLAIN ${auth}`, 235);
      await send(`MAIL FROM:<${sender.email}>`, 250);
      await send(`RCPT TO:<${message.to}>`, 250, 251);
      await send("DATA", 354);
      const encodedWord = (text: string) => `=?UTF-8?B?${Buffer.from(text).toString("base64")}?=`;
      const body = Buffer.from(message.body).toString("base64").match(/.{1,76}/g)?.join("\r\n") || "";
      await send([
        `From: ${encodedWord(message.fromName)} <${sender.email}>`, `To: <${message.to}>`, `Subject: ${encodedWord(message.subject)}`,
        `Date: ${new Date(message.sentAt).toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64", "", body, ".",
      ].join("\r\n"), 250);
    };
    try {
      await Promise.race([run(), timeout]);
    } finally {
      clearTimeout(timer);
      await socket.close();
    }
  };
}
