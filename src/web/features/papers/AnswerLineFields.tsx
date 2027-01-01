import { footerArtworkReserve } from "../../../shared/paper-branding";
import { marginPoints, type TemplateDesign } from "../../../shared/paper-design";
import {
  answerFooterReserve, descriptivePerPageOptions, fillAnswerLines, maxAnswerLines, pageSizeOf, perPageLabel, validAnswerLines, answerLinesError,
} from "../../../shared/paper-layout";
import { Check, SelectField, TextField } from "../../components/ui";

/** Editable form of AnswerLayout; the line count stays a string while the user types. */
export interface AnswerSpaceDraft {
  lines: boolean;
  perPage: number;
  linesPerQuestion: string;
  /** Per-sheet layout: run the answer space to the end of the page, over the footer artwork. */
  fillPage?: boolean;
}

export function answerSpaceError(draft: AnswerSpaceDraft): string | undefined {
  return draft.perPage === 0 && !validAnswerLines(draft.linesPerQuestion) ? answerLinesError : undefined;
}

export function answerSpacePayload(draft: AnswerSpaceDraft) {
  return {
    lines: draft.lines, perPage: draft.perPage, linesPerQuestion: Number(draft.linesPerQuestion) || 4,
    fillPage: draft.perPage > 0 && draft.fillPage === true,
  };
}

export function answerSpaceSummary(draft: AnswerSpaceDraft): string {
  const space = draft.lines ? "ruled lines" : "blank space";
  return draft.perPage === 0 ? `Continuous, ${draft.linesPerQuestion} ${draft.lines ? "lines" : "lines of blank space"} per question`
    : `${perPageLabel(draft.perPage)}, ${space} ${draft.fillPage ? "to the end of the page (over the footer artwork)" : "filling the sheet"}`;
}

/** Answer space under descriptive questions: questions per sheet, and ruled lines or blank space. */
export function AnswerSpaceFields({ value, onChange, pageSize, fontSize = 11, design, hasFooterArtwork = false }: {
  value: AnswerSpaceDraft; onChange: (value: AnswerSpaceDraft) => void; pageSize: string; fontSize?: number; design?: TemplateDesign;
  /** The chosen template prints footer artwork (for example the India flag), which the space normally stops above. */
  hasFooterArtwork?: boolean;
}): JSX.Element {
  const set = (patch: Partial<AnswerSpaceDraft>): void => onChange({ ...value, ...patch });
  const fillPage = value.fillPage === true;
  const margin = marginPoints(design?.margins);
  const estimate = value.perPage > 0 ? fillAnswerLines({
    pageSize, fontSize, margin, lineSpacing: Number(design?.lineSpacing) || 1, perPage: value.perPage, stemChars: 120,
    footerReserve: answerFooterReserve(hasFooterArtwork, fillPage, footerArtworkReserve(pageSizeOf(pageSize).width, margin)), fill: fillPage ? 0.95 : 0.9,
  }) : 0;
  const sheet = pageSizeOf(pageSize).label.split(" (")[0];
  return (
    <div className="answer-space">
      <div className="grid cols-2 align-start">
        <SelectField label="Descriptive questions per sheet" value={String(value.perPage)} onChange={(v) => set({ perPage: Number(v) })}
          options={descriptivePerPageOptions.map((n) => ({ value: String(n), label: n === 1 ? "1 per sheet (default)" : perPageLabel(n) }))}
          hint={value.perPage > 0 ? `Each group starts on a new ${sheet} sheet.` : "Questions follow each other without page breaks."} />
        {value.perPage === 0 ? (
          <TextField label={value.lines ? "Lines per question" : "Blank lines per question"} type="number" min={1} max={maxAnswerLines}
            value={value.linesPerQuestion} onChange={(linesPerQuestion) => set({ linesPerQuestion })} error={answerSpaceError(value)} />
        ) : (
          <div className="field">
            <span className="label">Estimated answer space</span>
            <p className="small muted answer-space-estimate">
              About <strong>{estimate}</strong> {value.lines ? "ruled lines" : "lines of blank space"} per question on {sheet}. Longer questions get fewer lines.
            </p>
          </div>
        )}
      </div>
      <div className="check-group">
        <Check label="Include answer lines" checked={value.lines} onChange={(lines) => set({ lines })} />
        {!value.lines ? <p className="small muted check-hint">The answer space is left blank, without ruled lines.</p> : null}
        {value.perPage > 0 ? <>
          <Check label="Extend answer lines to the end of the page (over the footer logo or flag)" checked={fillPage}
            onChange={(next) => set({ fillPage: next })} />
          <p className="small muted check-hint">
            {fillPage ? "Lines run down to the bottom margin and print over the footer artwork."
              : "Lines stop above the footer artwork so it stays clear."}
          </p>
        </> : null}
      </div>
    </div>
  );
}
