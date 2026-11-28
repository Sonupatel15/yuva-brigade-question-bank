import { useEffect, useState } from "react";
import { Button, ErrorState, Loading } from "../../components/ui";
import { post } from "../../lib/api";
import { useQueryParam } from "../../lib/router";
import type { RenderModel } from "../../lib/types";
import { exportFileName, loadModel } from "./docx";
import { PaperPreview } from "./PaperPreview";

/** Print-styled page; the browser's "Save as PDF" produces the PDF (spec 19.2, ADR-0008). */
export function PrintView({ id }: { id: string }): JSX.Element {
  const set = useQueryParam("set") || "A";
  const kind = useQueryParam("kind") === "answer_key" ? "answer_key" : "question_paper";
  const auto = useQueryParam("auto") === "1";
  const [model, setModel] = useState<RenderModel | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    loadModel(id, set, kind).then(setModel).catch(setError);
  }, [id, set, kind]);
  useEffect(() => {
    if (!model) return;
    document.title = exportFileName(model, "pdf").replace(/\.pdf$/, "");
    const size = model.template.pageSize === "Letter" ? "letter" : "A4";
    const style = document.createElement("style");
    style.textContent = `@page { size: ${size}; margin: 16mm 14mm 18mm; } @media print { .no-print { display: none !important; } body { background: #fff; } .paper-sheet { border: 0; box-shadow: none; padding: 0; } }`;
    document.head.appendChild(style);
    if (auto) setTimeout(() => window.print(), 400);
    return () => style.remove();
  }, [model, auto]);
  const print = (): void => {
    void post(`/papers/${id}/exports`, { setCode: set, kind, format: "pdf" }).catch(() => undefined);
    window.print();
  };
  if (error) return <div className="content"><ErrorState error={error} /></div>;
  if (!model) return <Loading />;
  return (
    <div style={{ background: "#eef2f3", minHeight: "100vh", padding: "16px 0" }}>
      <div className="no-print row" style={{ maxWidth: 860, margin: "0 auto 12px", padding: "0 12px" }}>
        <Button variant="primary" icon="download" onClick={print}>Save as PDF / Print</Button>
        <Button onClick={() => window.close()}>Close</Button>
        <span className="small muted">Choose "Save as PDF" as the printer. Questions are never split from their options.</span>
      </div>
      <div style={{ maxWidth: 860, margin: "0 auto", padding: "0 12px" }}>
        <PaperPreview model={model} />
      </div>
    </div>
  );
}
