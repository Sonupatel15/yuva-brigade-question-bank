import { useId } from "react";
import { Check, Field } from "../../components/ui";
import { useTaxonomy } from "../../lib/taxonomy";

export interface QFilter {
  q: string;
  difficulty: string;
  subject: string;
  topic: string;
  tag: string;
  untagged: boolean;
  usage: string;
  sort: string;
}

export const emptyFilter: QFilter = { q: "", difficulty: "", subject: "", topic: "", tag: "", untagged: false, usage: "", sort: "" };

export function filterQuery(f: QFilter): Record<string, string | boolean> {
  return { q: f.q, difficulty: f.difficulty, subject: f.subject, topic: f.topic, tag: f.tag, untagged: f.untagged, usage: f.usage, sort: f.sort };
}

/** Search and filters shared by the bank and the question picker (QB-03, GEN-05). */
export function QuestionFilters({ value: f, onChange, showUsage = true }: { value: QFilter; onChange: (f: QFilter) => void; showUsage?: boolean }): JSX.Element {
  const tax = useTaxonomy();
  const id = useId();
  const set = (p: Partial<QFilter>): void => onChange({ ...f, ...p });
  return (
    <>
      <div className="filters">
        <Field label="Search" htmlFor={`${id}-q`}>
          <input id={`${id}-q`} type="search" placeholder="Search question, options or answer" value={f.q} onChange={(e) => set({ q: e.target.value })} />
        </Field>
        <Field label="Difficulty" htmlFor={`${id}-d`}>
          <select id={`${id}-d`} value={f.difficulty} onChange={(e) => set({ difficulty: e.target.value })}>
            <option value="">All</option>
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Subject" htmlFor={`${id}-s`}>
          <select id={`${id}-s`} value={f.subject} onChange={(e) => set({ subject: e.target.value, topic: "" })}>
            <option value="">All</option>
            {tax?.subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.questionCount})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Topic" htmlFor={`${id}-t`}>
          <select id={`${id}-t`} value={f.topic} onChange={(e) => set({ topic: e.target.value })}>
            <option value="">All</option>
            {tax?.topics.filter((t) => !f.subject || t.subjectId === f.subject).map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.questionCount})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Tag" htmlFor={`${id}-g`}>
          <select id={`${id}-g`} value={f.tag} onChange={(e) => set({ tag: e.target.value })}>
            <option value="">All</option>
            {tax?.tags.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name} ({t.questionCount})
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="row" style={{ marginTop: -8, marginBottom: 12 }}>
        <Check label={`Untagged (Others)${tax ? ` - ${tax.untaggedCount}` : ""}`} checked={f.untagged} onChange={(v) => set({ untagged: v })} />
        {showUsage ? (
          <>
            <select aria-label="Usage" value={f.usage} onChange={(e) => set({ usage: e.target.value })} style={{ width: "auto" }}>
              <option value="">Any usage</option>
              <option value="unused">Never used</option>
              <option value="used">Used in papers</option>
            </select>
            <select aria-label="Sort" value={f.sort} onChange={(e) => set({ sort: e.target.value })} style={{ width: "auto" }}>
              <option value="">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="difficulty">Difficulty</option>
              <option value="usage">Least used first</option>
            </select>
          </>
        ) : null}
      </div>
    </>
  );
}
