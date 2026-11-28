import { useEffect, useState } from "react";
import { Button, ErrorState, FormError, Loading, PageHead, useUi } from "../../components/ui";
import { ApiError, patch, post } from "../../lib/api";
import { useApi } from "../../lib/hooks";
import { Link, navigate, setNavigationBlocker, useQueryParam } from "../../lib/router";
import { refreshTaxonomy } from "../../lib/taxonomy";
import type { Question } from "../../lib/types";
import { draftFromQuestion, draftToPayload, emptyDraft, QuestionForm, type QuestionDraft } from "./QuestionForm";

export function QuestionEditorPage({ id }: { id?: string }): JSX.Element {
  const typeParam = useQueryParam("type");
  const existing = useApi<Question>(id ? `/questions/${id}` : null);
  const [draft, setDraft] = useState<QuestionDraft | null>(id ? null : emptyDraft(typeParam === "descriptive" ? "descriptive" : "mcq"));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [conflict, setConflict] = useState<Question | null>(null);
  const { toast } = useUi();

  useEffect(() => {
    if (existing.data && !draft) setDraft(draftFromQuestion(existing.data));
  }, [existing.data, draft]);
  useEffect(() => {
    setNavigationBlocker(dirty ? () => window.confirm("You have unsaved changes. Leave this page?") : null);
    const onUnload = (e: BeforeUnloadEvent): void => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", onUnload);
    return () => {
      setNavigationBlocker(null);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [dirty]);

  if (id && existing.loading && !draft) return <Loading />;
  if (id && existing.error) return <ErrorState error={existing.error} onRetry={existing.reload} />;
  if (!draft) return <Loading />;
  const fe = error instanceof ApiError ? error.fieldErrors() : {};
  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    setConflict(null);
    try {
      const q = id
        ? await patch<Question>(`/questions/${id}`, draftToPayload(draft, existing.data?.version))
        : await post<Question>("/questions", draftToPayload(draft));
      setDirty(false);
      setNavigationBlocker(null);
      void refreshTaxonomy();
      toast(id ? "Question saved" : "Question added to the bank");
      navigate(`/questions/${q.id}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "version_conflict") setConflict(e.details as Question);
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const dupId = error instanceof ApiError && error.code === "duplicate" ? (error.details as { existingId?: string } | undefined)?.existingId : undefined;
  return (
    <>
      <PageHead
        crumbs={
          <>
            <Link to="/questions">Question bank</Link> / {id ? "Edit question" : "New question"}
          </>
        }
        title={id ? "Edit question" : "New question"}
      />
      {existing.data?.usedInPapers ? (
        <div className="alert info">
          Used in {existing.data.usedInPapers} paper(s). Editing here never changes existing papers; they keep their own copy.
        </div>
      ) : null}
      {conflict ? (
        <div className="alert warn">
          <strong>Someone else saved this question while you were editing.</strong> Their version is shown below. Review it, then reload to edit the latest version.
          <div className="card tight" style={{ marginTop: 8 }}>
            <div className="pre">{conflict.stem}</div>
            {conflict.options?.map((o, i) => (
              <div key={i}>
                {o.correct ? "✓" : "•"} {o.text}
              </div>
            ))}
          </div>
          <Button size="sm" onClick={() => window.location.reload()}>
            Reload latest version
          </Button>
        </div>
      ) : null}
      {dupId ? (
        <div className="alert warn">
          This question already exists in the bank. <Link to={`/questions/${dupId}`}>Open the existing question</Link>
        </div>
      ) : error && !Object.keys(fe).length && !conflict ? (
        <FormError error={error} />
      ) : null}
      <div className="card">
        <QuestionForm value={draft} onChange={(d) => {
          setDraft(d);
          setDirty(true);
        }} errors={fe} allowTypeChange={!id} />
      </div>
      <div className="row end">
        <Link className="btn" to={id ? `/questions/${id}` : "/questions"}>
          Cancel
        </Link>
        <Button variant="primary" busy={busy} onClick={() => void save()}>
          {id ? "Save changes" : "Add question"}
        </Button>
      </div>
    </>
  );
}
