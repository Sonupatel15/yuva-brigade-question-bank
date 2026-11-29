import { useState } from "react";
import { Badge, Button, Difficulty, ErrorState, Loading, Pagination, Tabs } from "../../components/ui";
import { fmtMarks } from "../../lib/format";
import { useCursorPage, useDebounced } from "../../lib/hooks";
import type { Question } from "../../lib/types";
import { emptyFilter, filterQuery, QuestionFilters, type QFilter } from "./filters";

/** Bank browser with checkboxes, used for manual/mixed papers and "add from bank" (GEN-05, ED-05). */
export function QuestionPicker({ selected, onToggle, exclude = [], single }: {
  selected: Map<string, Question>;
  onToggle: (q: Question) => void;
  exclude?: string[];
  single?: "mcq" | "descriptive";
}): JSX.Element {
  const [tab, setTab] = useState<"mcq" | "descriptive">(single ?? "mcq");
  const [filter, setFilter] = useState<QFilter>(emptyFilter);
  const f = useDebounced(filter, 300);
  const base = { type: tab, ...filterQuery(f), status: "active", limit: 30, exclude: exclude.slice(0, 40).join(",") };
  const { data: page, error, loading, reload, controls } = useCursorPage<Question>("/questions", base);
  return (
    <div>
      {!single ? (
        <Tabs value={tab} onChange={setTab} tabs={[{ value: "mcq", label: "MCQ" }, { value: "descriptive", label: "Descriptive" }]} />
      ) : null}
      <QuestionFilters value={filter} onChange={setFilter} showUsage={false} />
      <Pagination {...controls} />
      {error ? <ErrorState error={error} onRetry={reload} /> : null}
      {loading ? <Loading /> : null}
      {page?.items.length === 0 ? <p className="muted">No matching active questions.</p> : null}
      {page?.items.map((q) => (
        <label key={q.id} className="item-row" style={{ cursor: "pointer" }}>
          <input type="checkbox" checked={selected.has(q.id)} onChange={() => onToggle(q)} style={{ width: 22, height: 22, accentColor: "var(--primary)" }} />
          <div className="body">
            <div>{q.stem.length > 200 ? q.stem.slice(0, 200) + "..." : q.stem}</div>
            <div className="row small muted" style={{ gap: 8, marginTop: 4 }}>
              <Difficulty value={q.difficulty} /> {fmtMarks(q.marks)} mark(s)
              {q.topicName ? <Badge tone="gray">{q.topicName}</Badge> : q.untagged ? <Badge tone="gray">Untagged</Badge> : null}
              {q.usageCount ? <span>used {q.usageCount}x</span> : <span>never used</span>}
            </div>
          </div>
        </label>
      ))}
      <Button variant="ghost" size="sm" onClick={() => setFilter(emptyFilter)}>
        Reset filters
      </Button>
    </div>
  );
}
