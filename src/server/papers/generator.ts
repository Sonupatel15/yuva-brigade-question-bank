import { z } from "zod";
import { isLabelLanguage } from "../../shared/paper-labels.ts";
import { isOptionLayout, isQuestionBreak, maxAnswerLines, maxPaperFooterLength, pageSizeNames } from "../../shared/paper-layout.ts";
import { maxMultiSets } from "../../shared/paper-combinations.ts";
import { maxPaperSets } from "../../shared/paper-sets.ts";
import { ApiError, num, str, type Context, type SqlValue } from "../core.ts";

export const text = z.string().nullish().transform((v) => v ?? "");
export const int = z.number().int().nullish().transform((v) => v ?? 0);
export const decimal = z.number().nullish().transform((v) => v ?? 0);
export const flag = z.boolean().nullish().transform((v) => v ?? false);
export const texts = z.array(z.string()).nullish().transform((v) => v ?? null);
const customCounts = z.record(z.string(), z.number().int()).nullish().transform((v) => v ?? null);
export const answerLinesSchema = z.number().int().min(0).max(maxAnswerLines);
export const answerLayoutSchema = z.object({
  lines: z.boolean().default(true),
  perPage: z.number().int().min(0).max(4).default(1),
  linesPerQuestion: z.number().int().min(1).max(maxAnswerLines).default(4),
  fillPage: z.boolean().default(false),
  newPage: z.boolean().optional(),
});
export const pageSizeSchema = z.enum(pageSizeNames as [string, ...string[]]);
export const inclusionSchema = z.object({
  enabled: z.boolean().default(false),
  percent: z.number().int().min(0).max(100).default(0),
  /** Use mcqPercent and descriptivePercent instead of one share for both sections. */
  separate: z.boolean().default(false),
  mcqPercent: z.number().int().min(0).max(100).optional(),
  descriptivePercent: z.number().int().min(0).max(100).optional(),
});
export type InclusionConfig = z.output<typeof inclusionSchema>;

/** The must-include share for one section: its own percentage when the sections are kept separate. */
export function inclusionPercent(inclusion: InclusionConfig | undefined, section: "mcq" | "descriptive"): number {
  if (!inclusion?.enabled) return 0;
  if (!inclusion.separate) return inclusion.percent;
  return (section === "mcq" ? inclusion.mcqPercent : inclusion.descriptivePercent) ?? inclusion.percent;
}
/** Multiple-set generation: every set draws its own combination of questions from the paper's question pool. */
export const multiSetSchema = z.object({
  mcqPerSet: z.number().int().min(0).max(500),
  descriptivePerSet: z.number().int().min(0).max(200),
  maxSimilarity: z.number().int().min(0).max(100),
  printSetSerial: z.boolean().default(false),
  printSimilarity: z.boolean().default(false),
});
export const inclusionRank: Record<string, number> = { must_include: 0, preferred: 1, optional: 2 };

const detailsObject = z.object({
  title: text, examName: text, className: text, subject: text, date: text,
  durationMinutes: int, instructions: text,
  mcqInstructions: z.string().optional(),
  descriptiveInstructions: z.string().optional(),
  footerText: z.string().trim().max(maxPaperFooterLength).optional(),
  /** Paper-level overrides of template defaults. Missing means "use the template". */
  labelLanguage: z.string().optional().transform((v) => isLabelLanguage(v) ? v : undefined),
  questionBreak: z.string().optional().transform((v) => isQuestionBreak(v) ? v : undefined),
  optionLayout: z.string().optional().transform((v) => isOptionLayout(v) ? v : undefined),
  /** Marks after each question on the question paper; missing means the template's setting. */
  showMarks: z.boolean().optional(),
  showSetNumber: z.boolean().optional(),
});
export const detailsSchema = detailsObject.nullish().transform((v): z.output<typeof detailsObject> => v ?? ({
  title: "", examName: "", className: "", subject: "", date: "", durationMinutes: 0, instructions: "",
  labelLanguage: undefined, questionBreak: undefined, optionLayout: undefined,
}));
export type PaperDetails = z.output<typeof detailsSchema>;

const emptyFilters = {
  languages: null, includeSubjectIds: null, excludeSubjectIds: null, includeTopicIds: null,
  excludeTopicIds: null, includeTagIds: null, excludeTagIds: null, includeUntagged: null,
};
const filtersSchema = z.object({
  languages: texts, includeSubjectIds: texts, excludeSubjectIds: texts, includeTopicIds: texts,
  excludeTopicIds: texts, includeTagIds: texts, excludeTagIds: texts,
  includeUntagged: z.boolean().nullish().transform((v) => v ?? null),
}).nullish().transform((v) => v ?? emptyFilters);

export const generateSchema = z.object({
  selectionMode: text, pinnedQuestionIds: texts, mcqCount: int, descriptiveCount: int,
  difficultyMode: text, level: int,
  custom: z.object({ mcq: customCounts, descriptive: customCounts }).nullish()
    .transform((v) => v ?? { mcq: null, descriptive: null }),
  filters: filtersSchema, excludeUsedWithinDays: int,
  marksOverride: z.object({ mcq: decimal, descriptive: decimal }).nullish().transform((v) => v ?? null),
  negativeMarkOverride: z.number().nullish().transform((v) => v ?? undefined),
  negativeMarkMode: z.enum(["absolute", "percentage"]).optional(),
  answerLines: answerLinesSchema.default(0),
  answerLayout: answerLayoutSchema.optional(),
  pageSize: pageSizeSchema.optional(),
  inclusion: inclusionSchema.nullish().transform((v) => v ?? undefined),
  multiSet: multiSetSchema.nullish().transform((v) => v ?? undefined),
  sets: int, shuffleQuestions: z.boolean().nullish().transform((v) => v ?? true),
  shuffleOptions: flag, order: text, templateId: text, details: detailsSchema, seed: int,
});
export type GenerateInput = z.output<typeof generateSchema>;
export type Section = "mcq" | "descriptive";
export type Candidate = { id: string; usage: number; rank?: number };
type Shortfall = { type: string; requested: number; available: number; missing: number; availablePerDifficulty: number[] };

export const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
export const round2 = (n: number) => Math.sign(n) * Math.round(Math.abs(n) * 100) / 100;
export const isMCQ = (t: string) => t === "mcq_single" || t === "mcq_multi";
export const sectionOf = (t: string): Section => isMCQ(t) ? "mcq" : "descriptive";
export const groupTypes = (section: Section) => section === "mcq" ? ["mcq_single", "mcq_multi"] : ["descriptive"];
export const classificationMatch = (kind: "subject" | "topic" | "tag", condition: string) =>
  `EXISTS (SELECT 1 FROM question_${kind}s x WHERE x.question_id = q.id AND x.${kind}_id${condition})`;
export const insufficientQuestions = (details: unknown) =>
  new ApiError(422, "insufficient_questions", "Not enough questions match the selected filters", details);

export function normaliseGenerate(input: GenerateInput): GenerateInput {
  const errors: { field: string; message: string }[] = [];
  const add = (field: string, message: string) => errors.push({ field, message });
  if (input.marksOverride && Object.values(input.marksOverride).some((n) => n < 0 || n > 1000 || Math.abs(n - round2(n)) > 1e-9)) {
    add("marksOverride", "Marks per question must be between 0 and 1,000, with at most two decimal places");
  }
  const deduction = input.negativeMarkOverride;
  if (deduction === undefined ? input.negativeMarkMode === "percentage"
    : deduction < 0 || deduction > 100 || Math.abs(deduction - round2(deduction)) > 1e-9) {
    const unit = input.negativeMarkMode === "percentage" ? "percent" : "marks";
    add("negativeMarkOverride", `Enter a deduction from 0 to 100 ${unit}, with at most two decimal places`);
  }
  if (!["auto", "manual", "mixed"].includes(input.selectionMode)) {
    add("selectionMode", "Choose automatic, manual or mixed");
  }
  input.details.title = input.details.title.trim();
  input.details.examName = input.details.examName.trim();
  input.sets ||= 1;
  const setLimit = input.multiSet ? maxMultiSets : maxPaperSets;
  if (input.sets < 1 || input.sets > setLimit) add("sets", `1 to ${setLimit} sets`);
  if (input.multiSet) {
    const { mcqPerSet, descriptivePerSet } = input.multiSet;
    if (mcqPerSet + descriptivePerSet === 0) add("multiSet.mcqPerSet", "Each set needs at least one question");
    // In manual mode the pool is the picked questions; it is checked once they are loaded.
    if (input.selectionMode !== "manual" && (mcqPerSet > input.mcqCount || descriptivePerSet > input.descriptiveCount)) {
      add("multiSet.mcqPerSet", "Questions per set cannot exceed the questions in the pool");
    }
  }
  if (input.mcqCount < 0 || input.mcqCount > 500 || input.descriptiveCount < 0 || input.descriptiveCount > 200) {
    add("mcqCount", "Counts must be between 0 and 500");
  }
  const pins = input.pinnedQuestionIds?.length ?? 0;
  if (input.selectionMode === "manual") {
    if (!pins) add("pinnedQuestionIds", "Pick at least one question");
    input.order ||= "as_picked";
  } else if (input.mcqCount + input.descriptiveCount === 0) {
    add("mcqCount", "At least one of the two counts must be above 0");
  }
  if (input.difficultyMode === "custom") {
    if (input.selectionMode !== "manual") {
      for (const [section, count] of [["mcq", input.mcqCount], ["descriptive", input.descriptiveCount]] as const) {
        const sum = Object.values(input.custom[section] ?? {}).reduce((a, b) => a + b, 0);
        if (sum !== count) add(`custom.${section}`, `Counts per difficulty must add up to ${count}`);
      }
    }
  } else {
    input.difficultyMode = "level";
    if (input.level < 1 || input.level > 5) input.level = 3;
  }
  input.order ||= "difficulty";
  if (pins > 500) add("pinnedQuestionIds", "At most 500 questions");
  if (errors.length) throw new ApiError(422, "validation_failed", "Some fields are invalid", errors);
  return input;
}

export function newSeed() {
  const random = crypto.getRandomValues(new Uint32Array(2));
  return (random[0]! & 0xFFFFF) * 0x100000000 + random[1]!;
}

const uint64 = (n: bigint) => BigInt.asUintN(64, n);

// PCG64-DXSM and the bounded draw used by Go's rand/v2 preserve existing seed behavior.
export class PaperRandom {
  private state: bigint;

  constructor(seed: number | bigint) {
    const word = uint64(BigInt(seed));
    this.state = (word << 64n) | (word ^ 0x9E3779B97F4A7C15n);
  }

  private next() {
    const multiplier = (2549297995355413924n << 64n) | 4865540595714422341n;
    const increment = (6364136223846793005n << 64n) | 1442695040888963407n;
    this.state = BigInt.asUintN(128, this.state * multiplier + increment);
    const high = this.state >> 64n;
    const mixed = uint64((high ^ (high >> 32n)) * 0xda942042e4dd58b5n);
    return uint64((mixed ^ (mixed >> 48n)) * (uint64(this.state) | 1n));
  }

  index(length: number): number {
    const n = BigInt(length);
    if ((n & (n - 1n)) === 0n) return Number(this.next() & (n - 1n));
    let value = this.next() * n;
    const threshold = (1n << 64n) % n;
    while (uint64(value) < threshold) value = this.next() * n;
    return Number(value >> 64n);
  }

  shuffle<T>(values: T[], start = 0, end = values.length): T[] {
    for (let i = end - 1; i > start; i--) {
      const j = start + this.index(i - start + 1);
      [values[i], values[j]] = [values[j]!, values[i]!];
    }
    return values;
  }
}

export const levels = [1, 2, 3, 4, 5] as const;
export const identity = (n: number) => Array.from({ length: n }, (_, i) => i);

export function distribute(count: number, percentages: number[]): number[] {
  const pct = levels.map((d) => percentages[d - 1] ?? 0);
  const sum = pct.reduce((a, b) => a + b, 0);
  if (count <= 0 || sum === 0) return levels.map(() => 0);
  const exact = pct.map((p) => count * p / sum);
  const counts = exact.map(Math.trunc);
  const remainders = exact.map((value, i) => ({ i, fraction: value - counts[i]! }))
    .sort((a, b) => b.fraction - a.fraction);
  const unassigned = count - counts.reduce((a, b) => a + b, 0);
  for (let i = 0; i < unassigned; i++) {
    const target = remainders[i % levels.length]!.i;
    counts[target] = counts[target]! + 1;
  }
  return counts;
}

export function borrowOrder(level: number): number[] {
  const order: number[] = [];
  for (let step = 1; step < levels.length; step++) {
    if (level + step <= levels.length) order.push(level + step);
    if (level - step >= 1) order.push(level - step);
  }
  return order;
}

export function select(
  type: string, count: number, targets: number[], pinned: number[], candidates: Candidate[][], rng: PaperRandom,
): { picked: string[]; notes: string[] } | { shortfall: Shortfall } {
  const remaining = Math.max(0, count - pinned.reduce((a, b) => a + b, 0));
  const perLevel = candidates.map((list) => list.length);
  const available = perLevel.reduce((a, b) => a + b, 0);
  if (available < remaining) {
    return { shortfall: { type, requested: remaining, available, missing: remaining - available, availablePerDifficulty: perLevel } };
  }

  const needed = levels.map((d) => Math.max(0, targets[d - 1]! - pinned[d - 1]!));
  // Trim the largest target first; tied targets lose one in difficulty order.
  let low = 0, high = Math.max(...needed);
  while (low < high) {
    const mid = low + Math.floor((high - low + 1) / 2);
    if (needed.reduce((sum, n) => sum + Math.min(n, mid), 0) <= remaining) low = mid;
    else high = mid - 1;
  }
  const trimmed = needed.map((n) => Math.min(n, low));
  let unmatched = remaining - trimmed.reduce((a, b) => a + b, 0);
  for (let i = levels.length - 1; i >= 0 && unmatched > 0; i--) {
    if (needed[i]! > low) {
      trimmed[i] = trimmed[i]! + 1;
      unmatched--;
    }
  }
  trimmed[2] = trimmed[2]! + unmatched;

  const used = perLevel.map((n, i) => Math.min(n, trimmed[i]!));
  const take = used.map((n, i) => levels.map((_, j) => i === j ? n : 0));
  const notes: string[] = [];
  for (const level of levels) {
    const i = level - 1;
    let short = trimmed[i]! - take[i]![i]!;
    if (!short) continue;
    const parts: string[] = [];
    for (const source of borrowOrder(level)) {
      const j = source - 1;
      const n = Math.min(short, perLevel[j]! - used[j]!);
      if (!n) continue;
      take[i]![j] = n;
      used[j] = used[j]! + n;
      short -= n;
      parts.push(`${n} taken from level ${source}`);
    }
    const detail = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`
      : parts[0] ?? "no other level had spare questions";
    notes.push(`Only ${take[i]![i]} level-${level} ${type} available; ${detail}`);
  }

  const ordered = candidates.map((candidates) => {
    const list = [...candidates].sort((a, b) => a.usage - b.usage || compare(a.id, b.id));
    for (let start = 0; start < list.length;) {
      let end = start + 1;
      while (end < list.length && list[end]!.usage === list[start]!.usage) end++;
      rng.shuffle(list, start, end);
      start = end;
    }
    return list;
  });
  const picked: string[] = [];
  const cursor = levels.map(() => 0);
  for (const quota of take) {
    quota.forEach((n, i) => {
      picked.push(...ordered[i]!.slice(cursor[i], cursor[i]! + n).map((question) => question.id));
      cursor[i] = cursor[i]! + n;
    });
  }
  return { picked, notes };
}

export async function paperCandidates(c: Context, section: Section, filters: GenerateInput["filters"], days: number, excluded: Set<string>) {
  const where = ["q.deleted_at IS NULL", "q.status = 'active'"];
  const args: SqlValue[] = [];
  if (filters.languages?.length) {
    where.push("q.language IN (SELECT value FROM json_each(?))");
    args.push(JSON.stringify(filters.languages));
  }
  const match = (kind: "subject" | "topic" | "tag", ids: string[]) => {
    args.push(JSON.stringify(ids));
    return classificationMatch(kind, " IN (SELECT value FROM json_each(?))");
  };
  const untagged = "(q.subject_id IS NULL AND q.topic_id IS NULL AND q.has_tags = 0)";
  const includes: string[] = [];
  if (filters.includeSubjectIds?.length) includes.push(match("subject", filters.includeSubjectIds));
  if (filters.includeTopicIds?.length) includes.push(match("topic", filters.includeTopicIds));
  if (filters.includeTagIds?.length) includes.push(match("tag", filters.includeTagIds));
  const tagged = includes.length ? `(NOT ${untagged} AND ${includes.join(" AND ")})` : `NOT ${untagged}`;
  where.push(filters.includeUntagged === false ? tagged : `(${untagged} OR ${tagged})`);
  if (filters.excludeSubjectIds?.length) where.push(`NOT ${match("subject", filters.excludeSubjectIds)}`);
  if (filters.excludeTopicIds?.length) where.push(`NOT ${match("topic", filters.excludeTopicIds)}`);
  if (filters.excludeTagIds?.length) where.push(`NOT ${match("tag", filters.excludeTagIds)}`);
  if (days > 0) {
    where.push("(q.last_used_at IS NULL OR q.last_used_at < ?)");
    args.push(new Date(Math.max(-8.64e15, c.now().getTime() - days * 86_400_000)).toISOString());
  }
  const types = groupTypes(section);
  where.push(`q.type IN (${types.map(() => "?").join(",")})`);
  const rows = await c.db.query(`SELECT q.id, q.difficulty, q.usage_count, q.inclusion FROM questions q WHERE ${where.join(" AND ")}`, ...args, ...types);
  const groups = levels.map((): Candidate[] => []);
  for (const row of rows) {
    const id = str(row, "id");
    const difficulty = num(row, "difficulty");
    if (!excluded.has(id)) groups[difficulty - 1]?.push({ id, usage: num(row, "usage_count"), rank: inclusionRank[str(row, "inclusion")] ?? 2 });
  }
  return groups;
}

/**
 * Picks questions for one section, first filling a quota with must-include questions (topped up with
 * preferred ones), then the rest from everything else. Both passes reuse select(), so difficulty targets
 * and borrowing behave exactly as without the quota. A short must-include pool only adds a note.
 */
export function selectWithInclusion(
  type: string, count: number, targets: number[], pinned: number[], candidates: Candidate[][], rng: PaperRandom,
  inclusion: Pick<InclusionConfig, "enabled" | "percent"> | undefined, pinnedMust = 0,
): ReturnType<typeof select> {
  if (!inclusion?.enabled || inclusion.percent <= 0) return select(type, count, targets, pinned, candidates, rng);
  const remaining = Math.max(0, count - pinned.reduce((a, b) => a + b, 0));
  const quota = Math.min(remaining, Math.max(0, Math.ceil(count * inclusion.percent / 100) - pinnedMust));
  const level = new Map(candidates.flatMap((list, i) => list.map((cand) => [cand.id, i] as const)));
  const picked: string[] = [];
  const pool = (rank: number) => candidates.map((list) => list.filter((cand) => (cand.rank ?? 2) === rank && !picked.includes(cand.id)));
  const size = (groups: Candidate[][]) => groups.reduce((n, list) => n + list.length, 0);
  const take = (groups: Candidate[][], n: number) => {
    if (n <= 0) return 0;
    const result = select(type, n, distribute(n, targets), levels.map(() => 0), groups, rng);
    if ("picked" in result) picked.push(...result.picked);
    return "picked" in result ? result.picked.length : 0;
  };
  const notes: string[] = [];
  const must = take(pool(0), Math.min(quota, size(pool(0))));
  if (must < quota) {
    const preferred = take(pool(1), Math.min(quota - must, size(pool(1))));
    const missing = quota - must - preferred;
    notes.push(`Must-include quota for ${type}: ${quota} wanted, ${must} must-include available`
      + (preferred ? `, ${preferred} taken from preferred` : "")
      + (missing ? `, ${missing} filled from other questions` : ""));
  }
  const used = levels.map((_, i) => pinned[i]! + picked.filter((key) => level.get(key) === i).length);
  const rest = candidates.map((list) => list.filter((cand) => !picked.includes(cand.id)));
  const result = select(type, count, targets, used, rest, rng);
  if ("shortfall" in result) return result;
  return { picked: [...picked, ...result.picked], notes: [...notes, ...result.notes] };
}
