import { z } from "zod";
import { id, invalid, num, str } from "../core.ts";
import type { Context, Router, Row } from "../core.ts";
import { decode, lower, splitClassifications, text, topicParts, trimSpace, utf8Length } from "./validation.ts";

type Kind = "subject" | "topic" | "tag";
type TaxonomyItem = { id: string; name: string; subjectId?: string; questionCount: number };

export const nullableStr = (row: Row, key: string): string | null => row[key] == null ? null : str(row, key);
export const nullableText = (value: string): string | null => trimSpace(value) || null;

async function listTaxonomy(c: Context) {
  const [subjects, topics, tags, untagged] = await Promise.all([
    c.db.query(`SELECT s.id, s.name, (SELECT COUNT(*) FROM question_subjects x JOIN questions q ON q.id = x.question_id
      WHERE x.subject_id = s.id AND q.deleted_at IS NULL) AS n FROM subjects s WHERE s.deleted_at IS NULL ORDER BY lower(s.name)`),
    c.db.query(`SELECT tp.id, tp.name, tp.subject_id, (SELECT COUNT(*) FROM question_topics x JOIN questions q ON q.id = x.question_id
      WHERE x.topic_id = tp.id AND q.deleted_at IS NULL) AS n FROM topics tp WHERE tp.deleted_at IS NULL ORDER BY lower(tp.name)`),
    c.db.query(`SELECT tg.id, tg.name, (SELECT COUNT(*) FROM question_tags qt JOIN questions q ON q.id = qt.question_id
      WHERE qt.tag_id = tg.id AND q.deleted_at IS NULL) AS n FROM tags tg WHERE tg.deleted_at IS NULL ORDER BY lower(tg.name)`),
    c.db.one("SELECT COUNT(*) AS n FROM questions WHERE deleted_at IS NULL AND subject_id IS NULL AND topic_id IS NULL AND has_tags = 0"),
  ]);
  const item = (r: Row): TaxonomyItem => ({ id: str(r, "id"), name: str(r, "name"), questionCount: num(r, "n") });
  return {
    subjects: subjects.map(item),
    topics: topics.map((r) => ({ ...item(r), subjectId: nullableStr(r, "subject_id") ?? undefined })),
    tags: tags.map(item),
    untaggedCount: untagged ? num(untagged, "n") : 0,
  };
}

export class TaxResolver {
  private readonly cache: Record<Kind, Map<string, string>> = { subject: new Map(), topic: new Map(), tag: new Map() };
  private readonly c: Context;

  constructor(c: Context) {
    this.c = c;
  }

  async resolve(kind: Kind, rawName: string, subjectId: string | null = null): Promise<string | null> {
    const name = trimSpace(rawName);
    if (!name) return null;
    const key = kind === "topic" ? `${subjectId ?? ""}|${lower(name)}` : lower(name);
    const cached = this.cache[kind].get(key);
    if (cached !== undefined) return cached;
    const { db, actor } = this.c;
    const find = () => kind === "topic"
      ? db.one("SELECT id FROM topics WHERE COALESCE(subject_id,'') = ? AND lower(name) = lower(?) AND deleted_at IS NULL", subjectId ?? "", name)
      : db.one(`SELECT id FROM ${kind}s WHERE lower(name) = lower(?) AND deleted_at IS NULL`, name);
    let row = await find();
    if (!row) {
      const now = this.c.now().toISOString();
      const uid = actor.userId || null;
      if (kind === "topic") {
        await db.exec("INSERT INTO topics(id, subject_id, name, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", id(), subjectId, name, now, uid, now);
      } else if (kind === "subject") {
        await db.exec("INSERT INTO subjects(id, name, created_at, created_by, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING", id(), name, now, uid, now);
      } else {
        await db.exec("INSERT INTO tags(id, name, created_at, created_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", id(), name, now, uid);
      }
      row = await find();
      if (!row) return null;
    }
    const resolved = str(row, "id");
    this.cache[kind].set(key, resolved);
    return resolved;
  }

  async classifications(subject: string, topic: string): Promise<{ subjects: string[]; topics: string[] }> {
    const subjects: string[] = [], topics: string[] = [];
    for (const name of splitClassifications(subject)) {
      const value = await this.resolve("subject", name);
      if (!value) throw invalid("subject", "Subject could not be resolved");
      subjects.push(value);
    }
    for (const entry of splitClassifications(topic)) {
      const [parent, name, qualified] = topicParts(entry);
      const subjectId = qualified ? await this.resolve("subject", parent) : subjects.length === 1 ? subjects[0]! : null;
      const value = await this.resolve("topic", name, subjectId);
      if (!value) throw invalid("topic", "Topic could not be resolved");
      topics.push(value);
    }
    return { subjects, topics };
  }

  async tags(names: string[]): Promise<string[]> {
    const ids: string[] = [];
    for (const name of names) {
      const value = await this.resolve("tag", name);
      if (value) ids.push(value);
    }
    return ids;
  }
}

const createSchema = z.object({ name: text, subjectId: text });
export function registerTaxonomy(router: Router): void {
  router.route("GET", "/api/v1/taxonomy", "staff", listTaxonomy);
  for (const kind of ["subject", "topic", "tag"] as const) {
    const plural = `${kind}s` as const;
    router.route("GET", `/api/v1/${plural}`, "staff", async (c) => (await listTaxonomy(c))[plural]);
    router.route("POST", `/api/v1/${plural}`, "staff", async (c) => {
      const input = decode(createSchema, await c.body());
      const name = trimSpace(input.name);
      if (!name || utf8Length(name) > 80) throw invalid("name", "Name is required (up to 80 characters)");
      const value = await new TaxResolver(c).resolve(kind, name, input.subjectId || null);
      return { id: value ?? "", name, questionCount: 0 };
    });
  }
}
