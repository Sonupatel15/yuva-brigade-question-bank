import { maxAnswerLines } from "../../../shared/paper-layout";
import { Check, TextField } from "../../components/ui";

export function AnswerLineFields({ enabled, count, onToggle, onCount, error }: {
  enabled: boolean; count: string; onToggle: (value: boolean) => void; onCount: (value: string) => void; error?: string;
}): JSX.Element {
  return (
    <>
      <Check label="Include answer lines for descriptive questions" checked={enabled} onChange={onToggle} />
      {enabled ? (
        <TextField label="Lines per descriptive question" type="number" min={1} max={maxAnswerLines} value={count} onChange={onCount} error={error}
          hint="The same number appears beneath every descriptive question, in every set." />
      ) : <p className="small muted">No answer lines. Students can write on separate answer sheets.</p>}
    </>
  );
}
