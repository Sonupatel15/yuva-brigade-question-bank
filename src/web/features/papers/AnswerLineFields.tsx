import { marginPoints, type TemplateDesign } from "../../../shared/paper-design";
import {
  descriptivePerPageOptions, fillAnswerLines, maxAnswerLines, pageSizeOf, perPageLabel, validAnswerLines, answerLinesError,
} from "../../../shared/paper-layout";
import { Check, SelectField, TextField } from "../../components/ui";

/** Editable form of AnswerLayout; the line count stays a string while the user types. */
export interface AnswerSpaceDraft {
  lines: boolean;
  perPage: number;
  linesPerQuestion: string;
}

export function answerSpaceError(draft: AnswerSpaceDraft): string | undefined {
  return draft.perPage === 0 && !validAnswerLines(draft.linesPerQuestion) ? answerLinesError : undefined;
}

export function answerSpacePayload(draft: AnswerSpaceDraft) {
  return { lines: draft.lines, perPage: draft.perPage, linesPerQuestion: Number(draft.linesPerQuestion) || 4 };
}

export function answerSpaceSummary(draft: AnswerSpaceDraft): string {
  const space = draft.lines ? "ruled lines" : "blank space";
  return draft.perPage === 0 ? `Continuous, ${draft.linesPerQuestion} ${draft.lines ? "lines" : "lines of blank space"} per question`
    : `${perPageLabel(draft.perPage)}, ${space} filling the sheet`;
}

/** Answer space under descriptive questions: questions per sheet, and ruled lines or blank space. */
export function AnswerSpaceFields({ value, onChange, pageSize, fontSize = 11, design }: {
  value: AnswerSpaceDraft; onChange: (value: AnswerSpaceDraft) => void; pageSize: string; fontSize?: number; design?: TemplateDesign;
}): JSX.Element {
  const set = (patch: Partial<AnswerSpaceDraft>): void => onChange({ ...value, ...patch });
  const estimate = value.perPage > 0 ? fillAnswerLines({
    pageSize, fontSize, margin: marginPoints(design?.margins), lineSpacing: Number(design?.lineSpacing) || 1, perPage: value.perPage, stemChars: 120,
  }) : 0;
  const sheet = pageSizeOf(pageSize).label.split(" (")[0];
  return (
    <div className="answer-space">
      <div className="grid cols-2 align-end">
        <SelectField label="Descriptive questions per sheet" value={String(value.perPage)} onChange={(v) => set({ perPage: Number(v) })}
          options={descriptivePerPageOptions.map((n) => ({ value: String(n), label: n === 1 ? "1 per sheet (default)" : perPageLabel(n) }))}
          hint={value.perPage > 0 ? `Each group starts on a new ${sheet} sheet.` : "Questions follow each other without page breaks."} />
        {value.perPage === 0 ? (
          <TextField label={value.lines ? "Lines per question" : "Blank lines per question"} type="number" min={1} max={maxAnswerLines}
            value={value.linesPerQuestion} onChange={(linesPerQuestion) => set({ linesPerQuestion })} error={answerSpaceError(value)} />
        ) : (
          <p className="small muted answer-space-estimate">
            About <strong>{estimate}</strong> {value.lines ? "ruled lines" : "lines of blank space"} per question on {sheet}. Longer questions get fewer lines.
          </p>
        )}
      </div>
      <Check label="Include answer lines" checked={value.lines} onChange={(lines) => set({ lines })} />
      {!value.lines ? <p className="small muted">The answer space is left blank, without ruled lines.</p> : null}
    </div>
  );
}
