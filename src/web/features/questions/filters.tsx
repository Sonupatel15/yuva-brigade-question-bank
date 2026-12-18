import { Check } from "../../components/ui";
import { languageOptions } from "../../lib/languages";
import { useTaxonomy } from "../../lib/taxonomy";

export interface QFilter {
  q: string;
  difficulty: string[];
  subject: string[];
  topic: string[];
  tag: string[];
  language: string[];
  usage: string;
  sort: string;
  inclusion: string;
}

/** Labels for the question bank's "Include in paper" column. */
export const inclusionOptions = [
  { value: "must_include", label: "Must include" },
  { value: "preferred", label: "Preferred" },
  { value: "optional", label: "Optional" },
] as const;
export const inclusionLabel = (value: string): string => inclusionOptions.find((o) => o.value === value)?.label ?? "Optional";

export const emptyFilter: QFilter = { q: "", difficulty: [], subject: [], topic: [], tag: [], language: [], usage: "", sort: "", inclusion: "" };
export function filterQuery(f: QFilter): Record<string, string | boolean> {
  return { ...f, difficulty: f.difficulty.join(","), subject: f.subject.join(","), topic: f.topic.join(","), tag: f.tag.join(","), language: f.language.join(",") };
}

export function LanguageFilter({ selected, onChange }: { selected: string[]; onChange: (languages: string[]) => void }): JSX.Element {
  return <FilterChecks label="Language" options={languageOptions.map((option) => ({ id: option.value, label: option.label }))} selected={selected} onChange={onChange} />;
}

export function FilterChecks({ label, options, selected, onChange, emptyLabel = "All" }: {
  label: string; options: { id: string; label: string; context?: string }[]; selected: string[]; onChange: (v: string[]) => void; emptyLabel?: string;
}): JSX.Element {
  const allSelected = options.length > 0 && options.every((option) => selected.includes(option.id));
  return (
    <details className="filter-checks">
      <summary>{label}: {allSelected ? "All selected" : selected.length ? `${selected.length} selected` : emptyLabel}</summary>
      <fieldset aria-label={label}>
        {options.length > 1 ? <Check label="Select all" checked={allSelected} onChange={(on) => onChange(on ? options.map((o) => o.id) : [])} /> : null}
        {options.length ? options.map((o) => (
          <Check key={o.id} label={<>{o.label}{o.context ? <small className="muted filter-context">{o.context}</small> : null}</>} checked={selected.includes(o.id)}
            onChange={(on) => onChange(on ? [...selected, o.id] : selected.filter((id) => id !== o.id))} />
        )) : <span className="small muted">No options available</span>}
      </fieldset>
    </details>
  );
}

/** Search and filters shared by the bank and the question picker (QB-03, GEN-05). */
export function QuestionFilters({ value: f, onChange, showUsage = true }: { value: QFilter; onChange: (f: QFilter) => void; showUsage?: boolean }): JSX.Element {
  const tax = useTaxonomy();
  const set = (p: Partial<QFilter>): void => onChange({ ...f, ...p });
  const other = { id: "other", label: "Other" };
  const options = (rows: { id: string; name: string; context?: string }[] = []) =>
    [...rows.map((r) => ({ id: r.id, label: r.name, context: r.context })), other];
  return (
    <>
      <div className="filters question-filters">
        <input aria-label="Search" type="search" placeholder="Search questions or answers" value={f.q} onChange={(e) => set({ q: e.target.value })} />
        <FilterChecks label="Difficulty" options={["1", "2", "3", "4", "5"].map((n) => ({ id: n, label: n }))} selected={f.difficulty} onChange={(difficulty) => set({ difficulty })} />
        <FilterChecks label="Subject" options={options(tax?.subjects)} selected={f.subject} onChange={(subject) => set({ subject })} />
        <FilterChecks label="Topic" options={options(tax?.topics.map((topic) => {
          return { ...topic, context: tax.subjects.find((s) => s.id === topic.subjectId)?.name };
        }))} selected={f.topic} onChange={(topic) => set({ topic })} />
        <FilterChecks label="Tag" options={options(tax?.tags)} selected={f.tag} onChange={(tag) => set({ tag })} />
        <LanguageFilter selected={f.language} onChange={(language) => set({ language })} />
      </div>
      <div className="row" style={{ marginTop: -8, marginBottom: 12 }}>
        <select aria-label="Include in paper" value={f.inclusion} onChange={(e) => set({ inclusion: e.target.value })} style={{ width: "auto" }}>
          <option value="">Any inclusion</option>
          {inclusionOptions.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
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
