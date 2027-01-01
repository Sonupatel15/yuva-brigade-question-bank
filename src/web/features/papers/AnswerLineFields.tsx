import { footerArtworkReserve } from "../../../shared/paper-branding";
import { marginPoints, type TemplateDesign } from "../../../shared/paper-design";
import {
  answerFooterReserve, defaultDescriptivePerPage, descriptivePerPageOptions, descriptiveStartsOnNewPage, fillAnswerLines, maxAnswerLines, pageSizeOf,
  perPageLabel, validAnswerLines, answerLinesError,
} from "../../../shared/paper-layout";
import { Check, Segmented, SelectField, TextField } from "../../components/ui";

/** Editable form of AnswerLayout; the line count stays a string while the user types. */
export interface AnswerSpaceDraft {
  lines: boolean;
  perPage: number;
  linesPerQuestion: string;
  /** Per-sheet layout: run the answer space to the end of the page, over the footer artwork. */
  fillPage?: boolean;
  /** Start the descriptive section on a new page. Missing means the mode's default (see descriptiveStartsOnNewPage). */
  newPage?: boolean;
}

/** The line count is used in lines-per-question mode, and in per-sheet mode for the questions that follow the MCQs. */
const usesLineCount = (draft: AnswerSpaceDraft): boolean => draft.perPage === 0 || !descriptiveStartsOnNewPage(draft);

export function answerSpaceError(draft: AnswerSpaceDraft): string | undefined {
  return usesLineCount(draft) && !validAnswerLines(draft.linesPerQuestion) ? answerLinesError : undefined;
}

export function answerSpacePayload(draft: AnswerSpaceDraft) {
  return {
    lines: draft.lines, perPage: draft.perPage, linesPerQuestion: Number(draft.linesPerQuestion) || 4,
    fillPage: draft.perPage > 0 && draft.fillPage === true,
    newPage: descriptiveStartsOnNewPage(draft),
  };
}

export function answerSpaceSummary(draft: AnswerSpaceDraft): string {
  const space = draft.lines ? "ruled lines" : "blank space";
  const unit = draft.lines ? "lines" : "lines of blank space";
  const start = descriptiveStartsOnNewPage(draft) ? "starts on a new page" : "follows the MCQs";
  if (draft.perPage === 0) return `${draft.linesPerQuestion} ${unit} per question; descriptive section ${start}`;
  const after = descriptiveStartsOnNewPage(draft) ? "" : `; the first ${draft.perPage === 1 ? "question follows" : `${draft.perPage} follow`} the MCQs with ${draft.linesPerQuestion} ${unit}`;
  return `${perPageLabel(draft.perPage)}, ${space} ${draft.fillPage ? "to the end of the page (over the footer artwork)" : "stopping above the footer artwork"}${after}`;
}

/** Answer space under descriptive questions: questions per sheet or lines per question, and ruled lines or blank space. */
export function AnswerSpaceFields({ value, onChange, pageSize, fontSize = 11, design, hasFooterArtwork = false }: {
  value: AnswerSpaceDraft; onChange: (value: AnswerSpaceDraft) => void; pageSize: string; fontSize?: number; design?: TemplateDesign;
  /** The chosen template prints footer artwork (for example the India flag), which the space can stop above. */
  hasFooterArtwork?: boolean;
}): JSX.Element {
  const set = (patch: Partial<AnswerSpaceDraft>): void => onChange({ ...value, ...patch });
  const perSheet = value.perPage > 0;
  const fillPage = value.fillPage === true;
  const newPage = descriptiveStartsOnNewPage(value);
  const margin = marginPoints(design?.margins);
  const estimate = perSheet ? fillAnswerLines({
    pageSize, fontSize, margin, lineSpacing: Number(design?.lineSpacing) || 1, perPage: value.perPage, stemChars: 120,
    footerReserve: answerFooterReserve(hasFooterArtwork, fillPage, footerArtworkReserve(pageSizeOf(pageSize).width, margin)), fill: fillPage ? 0.95 : 0.9,
  }) : 0;
  const sheet = pageSizeOf(pageSize).label.split(" (")[0];
  const unit = value.lines ? "lines" : "blank lines";
  return (
    <div className="answer-space">
      <div className="field">
        <span className="label">Set the answer space by</span>
        <Segmented label="Set the answer space by" value={perSheet ? "sheet" : "lines"}
          onChange={(mode) => set({ perPage: mode === "sheet" ? defaultDescriptivePerPage : 0 })}
          options={[{ value: "sheet", label: "Questions per sheet" }, { value: "lines", label: "Lines per question" }]} />
      </div>
      <div className="grid cols-2 align-start">
        {perSheet ? <>
          <SelectField label="Descriptive questions per sheet" value={String(value.perPage)} onChange={(v) => set({ perPage: Number(v) })}
            options={descriptivePerPageOptions.filter((n) => n > 0).map((n) => ({ value: String(n), label: n === 1 ? "1 per sheet (default)" : perPageLabel(n) }))}
            hint={`Each group starts on a new ${sheet} sheet${newPage ? "" : ", except the first, which follows the MCQs"}.`} />
          <div className="field">
            <span className="label">Estimated answer space</span>
            <p className="small muted answer-space-estimate">
              About <strong>{estimate}</strong> {value.lines ? "ruled lines" : "lines of blank space"} per question on {sheet}. Longer questions get fewer lines.
            </p>
          </div>
        </> : null}
        {usesLineCount(value) ? (
          <TextField label={perSheet ? `${value.lines ? "Lines" : "Blank lines"} for the questions after the MCQs` : `${value.lines ? "Lines" : "Blank lines"} per question`}
            type="number" min={1} max={maxAnswerLines} value={value.linesPerQuestion} onChange={(linesPerQuestion) => set({ linesPerQuestion })}
            error={answerSpaceError(value)} hint={perSheet ? undefined : `Every descriptive question gets this many ${unit}.`} />
        ) : null}
      </div>
      <div className="check-group">
        <Check label="Include answer lines" checked={value.lines} onChange={(lines) => set({ lines })} />
        {!value.lines ? <p className="small muted check-hint">The answer space is left blank, the same height as the lines would take.</p> : null}
        <Check label="Start descriptive questions on a new page" checked={newPage} onChange={(next) => set({ newPage: next })} />
        <p className="small muted check-hint">
          {newPage ? "The descriptive section begins on a fresh page." : "The descriptive section continues right after the MCQs."}
        </p>
        {perSheet ? <>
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
