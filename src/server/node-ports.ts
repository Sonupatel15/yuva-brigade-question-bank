import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import nodemailer from "nodemailer";
import type { Env, Files } from "./core.ts";
import { SmtpAuthError } from "./mail.ts";
import type { Transport } from "./mail.ts";

export function parseLocalEnv(text: string): Env {
  // The old setup wrote values such as Adm#... without quotes. Only whole lines are comments.
  return Object.fromEntries(text.split(/\r?\n/).flatMap((line) => {
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line.trim());
    if (!match) return [];
    const [, key, raw] = match;
    const value = raw.trim();
    return [[key, /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value]];
  }));
}

const legacyRoot = resolve("apps", "api");

export function localEnvFile() {
  const legacyFile = resolve(legacyRoot, ".dev.vars");
  const legacyData = existsSync(resolve(legacyRoot, ".data", "local.db"));
  return !existsSync(".dev.vars") && (existsSync(legacyFile) || legacyData) ? legacyFile : ".dev.vars";
}

export function localEnv(file = localEnvFile()): Env {
  let vars: Env = {};
  try {
    vars = parseLocalEnv(readFileSync(file, "utf8"));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  if (dirname(file) === legacyRoot) {
    const database = vars.DATABASE_URL || "file:.data/local.db";
    if (database.startsWith("file:") && !database.startsWith("file://") && database !== "file::memory:") {
      vars.DATABASE_URL = `file:${resolve(legacyRoot, database.slice(5))}`;
    }
    vars.FILES_DIR = resolve(legacyRoot, vars.FILES_DIR || ".data/files");
  }
  return { ...vars, ...process.env };
}

export function diskFiles(directory = ".data/files"): Files {
  const root = resolve(directory);
  const path = (key: string) => {
    const segments = key.split("/");
    if (segments.some((segment) => !/^[a-z0-9._-]+$/i.test(segment) || segment === "." || segment === "..")) {
      throw new Error("Invalid file key");
    }
    return resolve(root, ...segments);
  };
  return {
    async get(key) {
      const filename = path(key);
      let body: Uint8Array;
      try {
        body = await readFile(filename);
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
        throw error;
      }
      return { body, contentType: (await readFile(`${filename}.type`, "utf8")).trim() };
    },
    async put(key, body, contentType) {
      const filename = path(key);
      await mkdir(dirname(filename), { recursive: true });
      await writeFile(`${filename}.type`, contentType);
      await writeFile(filename, body);
    },
  };
}

export function nodeSmtp(env: Env): Transport {
  const port = Number(env.SMTP_PORT || "587");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid SMTP_PORT");
  return async (sender, message) => {
    const transport = nodemailer.createTransport({
      host: env.SMTP_HOST || "smtp.gmail.com",
      port,
      secure: port === 465,
      requireTLS: port !== 465,
      auth: { user: sender.username ?? sender.email, pass: sender.appPassword },
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000,
    });
    try {
      await transport.sendMail({ from: { name: message.fromName, address: message.from }, to: message.to, subject: message.subject, text: message.body });
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EAUTH") throw new SmtpAuthError("SMTP authentication failed");
      throw error;
    } finally {
      transport.close();
    }
  };
}
