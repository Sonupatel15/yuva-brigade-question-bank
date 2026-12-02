import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, open, readFile, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { health } from "./admin.ts";
import { createRuntime, dailyCron, sweepCron } from "./app.ts";
import { auditStatement, str, type Context, type Env } from "./core.ts";
import { bootstrapAdmin, generateKey, seedUsers } from "./identity/index.ts";
import { passwordPolicy } from "./identity/crypto.ts";
import { diskFiles, localEnv, localEnvFile, nodeSmtp, parseLocalEnv } from "./node-ports.ts";
import { openSQLite } from "./sqlite.ts";
import { importSampleBank } from "./question-bank/imports.ts";

const configDir = fileURLToPath(new URL("../../config/", import.meta.url));
const seedFile = resolve(configDir, "seed.local.json");

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, write: { type: "string" }, file: { type: "string" }, to: { type: "string" },
    "sample-data": { type: "boolean" } },
});
const command = positionals.join(" ");

function setVar(text: string, key: string, value: string) {
  const pattern = new RegExp(`^(?:export\\s+)?${key}\\s*=.*$`, "m");
  return pattern.test(text) ? text.replace(pattern, () => `${key}=${JSON.stringify(value)}`)
    : `${text.trimEnd()}\n${key}=${JSON.stringify(value)}\n`;
}

async function setupFiles(): Promise<Env> {
  if (process.env.APP_ENV && process.env.APP_ENV !== "local" && process.env.APP_ENV !== "test") {
    throw new Error("setup is for local development only");
  }
  const envFile = localEnvFile();
  const exists = existsSync(envFile);
  const template = await readFile(".dev.vars.example", "utf8");
  const current = exists ? await readFile(envFile, "utf8") : template;
  const configured = parseLocalEnv(current);
  if (configured.APP_ENV && configured.APP_ENV !== "local" && configured.APP_ENV !== "test") {
    throw new Error("setup needs a local or test .dev.vars file");
  }
  let edited = current;
  for (const [key, create] of [
    ["JWT_PRIVATE_KEY_CURRENT", generateKey],
    ["ADMIN_DEFAULT_PASSWORD", () => `Adm#${randomBytes(6).toString("base64url")}`],
  ] as const) {
    if (!configured[key] && !process.env[key]) edited = setVar(edited, key, create());
  }
  if (!exists || edited !== current) await writeFile(envFile, edited, { mode: 0o600, flag: exists ? "w" : "wx" });
  const env = localEnv(envFile);
  if (!existsSync(seedFile)) {
    const defaults = parseLocalEnv(template);
    const accounts = [
      { prefix: "DEV_TEACHER_1", fullName: "Demo Teacher One", role: "setter" },
      { prefix: "DEV_TEACHER_2", fullName: "Demo Teacher Two", role: "setter" },
      { prefix: "DEV_STUDENT_1", fullName: "Demo Student One", role: "student", rollNumber: "DEMO-01" },
      { prefix: "DEV_STUDENT_2", fullName: "Demo Student Two", role: "student", rollNumber: "DEMO-02" },
    ];
    const sampleUsers = accounts.map(({ prefix, ...profile }) => {
      const emailKey = `${prefix}_EMAIL`;
      const passwordKey = `${prefix}_PASSWORD`;
      const result = z.email().safeParse((env[emailKey] ?? defaults[emailKey])?.trim().toLowerCase());
      if (!result.success) throw new Error(`${emailKey} must be a valid email address`);
      const password = env[passwordKey] ?? defaults[passwordKey] ?? "";
      const issue = passwordPolicy(password);
      if (issue) throw new Error(`${passwordKey}: ${issue}`);
      return { ...profile, email: result.data, password };
    });
    const emails = [env.ADMIN_EMAIL?.trim().toLowerCase(), ...sampleUsers.map(({ email }) => email)];
    if (new Set(emails).size !== emails.length) throw new Error("Development account email addresses must be distinct");
    await mkdir(configDir, { recursive: true });
    await writeFile(seedFile, JSON.stringify(sampleUsers, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  }
  return env;
}

async function rotateKey() {
  if (Boolean(values.out) === Boolean(values.write)) throw new Error("Use one of --out FILE or --write FILE");
  const key = generateKey();
  if (values.out) {
    await writeFile(values.out, `${key}\n`, { flag: "wx", mode: 0o600 });
    console.log("New JWT key written to", values.out);
  } else if (values.write) {
    const path = values.write;
    const exists = existsSync(path);
    let text = exists ? await readFile(path, "utf8") : "";
    const previous = parseLocalEnv(text).JWT_PRIVATE_KEY_CURRENT;
    if (previous) text = setVar(text, "JWT_PRIVATE_KEY_PREVIOUS", previous);
    await writeFile(path, setVar(text, "JWT_PRIVATE_KEY_CURRENT", key), { flag: exists ? "w" : "wx", mode: 0o600 });
    console.log("JWT key written to", path, previous ? "(the previous key remains configured)" : "");
  }
}

const commands = [
  "setup", "migrate", "keys generate", "bootstrap-admin", "seed",
  "mail test", "doctor", "jobs sweep", "jobs daily", "backup",
];

async function seedSampleQuestions(system: Context) {
  const admin = await system.db.one("SELECT id, email, full_name FROM users WHERE role = 'admin' AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1");
  if (!admin) throw new Error("Local setup must create an administrator before importing sample questions");
  const actor = { ...system.actor, userId: str(admin, "id"), email: str(admin, "email"), name: str(admin, "full_name"), role: "admin" };
  const context: Context = { ...system, actor,
    audit: (action, type, id, before, after) => auditStatement(actor, system.now(), action, type, id, before, after) };
  for (const name of ["sample_bank.json", "sample_bank_kn.json"]) {
    const raw = await readFile(new URL(`../../tests/fixtures/${name}`, import.meta.url), "utf8");
    const batch = await importSampleBank(context, name, raw);
    console.log(`${name}: ${batch.insertedRows} imported, ${batch.duplicateRows} skipped (matching questions)`);
  }
}

async function run() {
  if (!commands.includes(command)) throw new Error(`Use one of: ${commands.join(", ")}`);
  if (values["sample-data"] && command !== "setup") throw new Error("Use --sample-data with setup only");
  if (command === "keys generate") return rotateKey();
  const env = command === "setup" ? await setupFiles() : localEnv();
  const sqlite = openSQLite(env.DATABASE_URL);
  try {
    if (command === "setup" || command === "migrate") {
      const applied = sqlite.migrate();
      console.log(applied.length ? `Applied: ${applied.join(", ")}` : "SQLite migrations are up to date");
      if (command === "migrate") return;
    }
    if (command === "backup") {
      if (!values.out) throw new Error("Use backup --out FILE");
      const target = await open(values.out, "wx", 0o600);
      await target.close();
      try {
        await sqlite.backup(values.out);
      } catch (error) {
        await unlink(values.out);
        throw error;
      }
      console.log("SQLite backup written to", values.out);
      return;
    }
    const runtime = createRuntime({ db: sqlite.db, env, files: diskFiles(env.FILES_DIR), mailTransport: nodeSmtp(env), serving: false });
    await runtime.startup();
    switch (command) {
      case "setup":
        console.log(await bootstrapAdmin(runtime.system));
        console.log((await seedUsers(runtime.system, JSON.parse(await readFile(seedFile, "utf8")))).join("\n"));
        if (values["sample-data"]) await seedSampleQuestions(runtime.system);
        console.log(`Development credentials are in ${localEnvFile()} and config/seed.local.json; they were not printed.`);
        break;
      case "bootstrap-admin":
        console.log(await bootstrapAdmin(runtime.system));
        break;
      case "seed":
        if (runtime.env.APP_ENV !== "local" && runtime.env.APP_ENV !== "test") throw new Error("Seed is for local development and tests only");
        console.log((await seedUsers(runtime.system, JSON.parse(await readFile(values.file || seedFile, "utf8")))).join("\n"));
        break;
      case "mail test":
        await runtime.mail.sendTest(z.email().parse(values.to));
        console.log(runtime.mail.mock ? "Mock test passed; no email was delivered" : "SMTP accepted the test email; confirm receipt");
        break;
      case "doctor":
        console.log(JSON.stringify(await health(runtime.system), null, 2));
        break;
      case "jobs sweep":
      case "jobs daily":
        console.log(await runtime.scheduled(command === "jobs sweep" ? sweepCron : dailyCron));
        break;
    }
  } finally {
    sqlite.close();
  }
}

await run().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "The command failed");
  process.exitCode = 1;
});
