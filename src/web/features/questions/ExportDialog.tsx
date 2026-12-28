import { useState } from "react";
import { Button, Check, Dialog, Segmented, useUi } from "../../components/ui";
import { errorMessage } from "../../lib/api";
import { downloadBlob, fmtDateTime } from "../../lib/format";
import { languageOptions } from "../../lib/languages";
import { useTaxonomy } from "../../lib/taxonomy";
import type { Question, Taxonomy } from "../../lib/types";
import { writeXlsx } from "../../lib/xlsx";
import { excelSheets, exportFields, exportPresets, fetchAllQuestions, isMcq, type ExportField } from "./exportQuestions";
import { filterQuery, inclusionLabel, QuestionFilters, type QFilter } from "./filters";

type Scope = "all" | "filtered" | "selected";
type Format = "xlsx" | "pdf";

function describeFilter(f: QFilter, tax: Taxonomy | null): string {
  const names = (ids: string[], rows: Array<{ id: string; name: string }> = []): string =>
    ids.map((id) => id === "other" ? "Other" : rows.find((r) => r.id === id)?.name ?? id).join(", ");
  return [
    f.q ? `Search "${f.q}"` : "",
    f.subject.length ? `Subjects: ${names(f.subject, tax?.subjects)}` : "",
    f.topic.length ? `Topics: ${names(f.topic, tax?.topics)}` : "",
    f.tag.length ? `Tags: ${names(f.tag, tax?.tags)}` : "",
    f.difficulty.length ? `Difficulty: ${f.difficulty.join(", ")}` : "",
    f.language.length ? `Language: ${f.language.map((l) => languageOptions.find((o) => o.value === l)?.label ?? l).join(", ")}` : "",
    f.inclusion ? `Include in paper: ${inclusionLabel(f.inclusion)}` : "",
    f.usage === "used" ? "Used in papers" : f.usage === "unused" ? "Never used" : "",
  ].filter(Boolean).join(" · ");
}

/** Export questions to Excel or PDF with a chosen scope and choice of details (spec: question bank export). */
export function ExportDialog({ filter: initialFilter, selected, onClose }: { filter: QFilter; selected: Question[]; onClose: () => void }): JSX.Element {
  const tax = useTaxonomy();
  const { toast } = useUi();
  const [scope, setScope] = useState<Scope>(selected.length ? "selected" : "filtered");
  const [filter, setFilter] = useState<QFilter>(initialFilter);
  const [types, setTypes] = useState({ mcq: true, descriptive: true });
  const [format, setFormat] = useState<Format>("xlsx");
  const [fields, setFields] = useState<Set<ExportField>>(new Set(exportPresets[1].fields));
  const [progress, setProgress] = useState<string>("");
  const [error, setError] = useState("");

  const toggleField = (key: ExportField, on: boolean): void => {
    const next = new Set(fields);
    if (on) next.add(key);
    else next.delete(key);
    setFields(next);
  };
  const run = async (): Promise<void> => {
    setError("");
    setProgress("Loading questions");
    try {
      const type = types.mcq && types.descriptive ? undefined : types.mcq ? "mcq" : "descriptive";
      let questions: Question[];
      if (scope === "selected") questions = selected;
      else {
        const params = scope === "all" ? {} : filterQuery(filter);
        questions = await fetchAllQuestions({ ...params, ...(type ? { type } : {}) }, (done, total) => setProgress(`Loading questions ${done} / ${total}`));
      }
      questions = questions.filter((q) => (isMcq(q) ? types.mcq : types.descriptive));
      if (!questions.length) throw new Error("No questions match these choices.");
      const stamp = new Date().toISOString().slice(0, 10);
      setProgress(`Building ${format === "pdf" ? "PDF" : "Excel file"} for ${questions.length} question(s)`);
      if (format === "xlsx") {
        downloadBlob(await writeXlsx(excelSheets(questions, fields)), `question_bank_${stamp}.xlsx`);
      } else {
        const { buildQuestionBankPdf } = await import("../exports/questionBankPdf");
        const scopeText = scope === "selected" ? "Selected questions" : scope === "all" ? "All questions" : describeFilter(filter, tax) || "All questions";
        const summary = `${questions.length} question(s) · ${scopeText} · Exported ${fmtDateTime(new Date().toISOString())}`;
        downloadBlob(await buildQuestionBankPdf(questions, fields, "Question bank export", summary), `question_bank_${stamp}.pdf`);
      }
      toast(`${questions.length} question(s) exported`);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setProgress("");
    }
  };
  const busy = !!progress;
  return (
    <Dialog title="Export questions" wide onClose={onClose} footer={
      <>
        {progress ? <span className="small muted" role="status" style={{ marginRight: "auto" }}>{progress}...</span> : null}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" icon="download" busy={busy} disabled={!types.mcq && !types.descriptive} onClick={() => void run()}>
          Export {format === "pdf" ? "PDF" : "Excel"}
        </Button>
      </>
    }>
      {error ? <div className="alert error" role="alert">{error}</div> : null}
      <h3>Which questions</h3>
      <Segmented label="Which questions" value={scope} onChange={setScope} options={[
        { value: "all", label: "All questions" },
        { value: "filtered", label: "Choose subjects, topics, tags..." },
        ...(selected.length ? [{ value: "selected" as const, label: `Selected (${selected.length})` }] : []),
      ]} />
      {scope === "filtered" ? (
        <div style={{ marginTop: 12 }}>
          <QuestionFilters value={filter} onChange={setFilter} />
        </div>
      ) : null}
      <div className="row" style={{ marginTop: 8 }}>
        <Check label="MCQ" checked={types.mcq} onChange={(mcq) => setTypes({ ...types, mcq })} />
        <Check label="Descriptive" checked={types.descriptive} onChange={(descriptive) => setTypes({ ...types, descriptive })} />
      </div>

      <h3 style={{ marginTop: 16 }}>Format</h3>
      <Segmented label="Format" value={format} onChange={setFormat} options={[{ value: "xlsx", label: "Excel (.xlsx)" }, { value: "pdf", label: "PDF" }]} />
      <p className="small muted">
        {format === "xlsx"
          ? "One sheet per question type, with the same column names as the import template, so the file can be edited and imported again."
          : "A printable list grouped by MCQ and descriptive questions. Correct options are shown in bold when answers are included."}
      </p>

      <h3 style={{ marginTop: 16 }}>Details to include</h3>
      <p className="small muted">The question text is always included.</p>
      <div className="row" style={{ gap: 6, marginBottom: 8 }}>
        {exportPresets.map((p) => (
          <Button key={p.label} size="sm" onClick={() => setFields(new Set(p.fields))}>{p.label}</Button>
        ))}
        <Button size="sm" variant="ghost" onClick={() => setFields(new Set())}>Clear</Button>
      </div>
      <div className="grid cols-3" style={{ gap: 0 }}>
        {exportFields.map((f) => (
          <Check key={f.key} label={<>{f.label}{f.hint ? <small className="muted"> ({f.hint})</small> : null}</>}
            checked={fields.has(f.key)} onChange={(on) => toggleField(f.key, on)} />
        ))}
      </div>
    </Dialog>
  );
}
