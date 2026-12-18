import { useEffect, useRef, useState } from "react";
import { yuvaLetterhead } from "../../../shared/paper-branding";
import { pageSizeOf } from "../../../shared/paper-layout";
import { Button, ErrorState, Loading } from "../../components/ui";
import { post } from "../../lib/api";
import { useQueryParam } from "../../lib/router";
import type { RenderModel } from "../../lib/types";
import { exportFileName, loadModel } from "./docx";
import { PaperFooterArtwork, PaperPreview } from "./PaperPreview";
import { PaperWatermarks } from "./PaperWatermarks";

/** Print-styled page; the browser's "Save as PDF" produces the PDF (spec 19.2, ADR-0008). */
export function PrintView({ id }: { id: string }): JSX.Element {
  const set = useQueryParam("set") || "A";
  const kind = useQueryParam("kind") === "answer_key" ? "answer_key" : "question_paper";
  const auto = useQueryParam("auto") === "1";
  const [model, setModel] = useState<RenderModel | null>(null);
  const [error, setError] = useState<unknown>(null);
  const preview = useRef<HTMLDivElement>(null);
  const [printing, setPrinting] = useState(false);
  const waitForArtwork = () => Promise.all(Array.from(preview.current?.querySelectorAll("img") ?? [], (img) => img.decode()));
  useEffect(() => {
    loadModel(id, set, kind).then(setModel).catch(setError);
  }, [id, set, kind]);
  useEffect(() => {
    if (!model) return;
    document.title = exportFileName(model, "pdf").replace(/\.pdf$/, "");
    const sheet = pageSizeOf(model.template.pageSize);
    const size = sheet.css;
    const pageWidth = sheet.width * 25.4 / 72;
    const pageHeight = sheet.height * 25.4 / 72;
    const watermarkHeight = (pageWidth - 28) * yuvaLetterhead.footerAspect;
    const style = document.createElement("style");
    style.textContent = `
      @page {
        size: ${size}; margin: 16mm 14mm 18mm;
        ${model.template.pageNumbers && model.template.footerArtwork ? `@bottom-center {
          content: "Page " counter(page) " of " counter(pages);
          vertical-align: top; font: 9pt sans-serif; color: #111;
        }` : ""}
      }
      @media screen {
        .print-letterhead, .print-letterhead tbody, .print-letterhead tr, .print-letterhead td { display: contents; }
        .print-letterhead tfoot, .print-footer-watermark { display: none; }
      }
      @media print {
        .no-print { display: none !important; }
        body { background: #fff; }
        .paper-sheet { border: 0; box-shadow: none; padding: 0; }
        .paper-sheet .q.page-start { break-before: page; page-break-before: always; }
        .paper-sheet .sec:has(> h3 + .q.page-start, > p + .q.page-start) { break-before: page; }
        .paper-sheet .sec:has(> h3 + .q.page-start, > p + .q.page-start) > .q.page-start:first-of-type { break-before: auto; }
        .paper-sheet .page-divider { display: none; }
        .print-content .paper-sheet, .print-content .paper-sheet.letter-sheet { aspect-ratio: auto; overflow: visible; position: relative; z-index: 1; background: transparent; }
        .paper-sheet .paper-watermarks { display: none; }
        .print-page-watermarks {
          display: block; position: fixed; inset: -16mm auto auto -14mm;
          width: ${pageWidth}mm; height: ${pageHeight}mm; max-height: none; z-index: 0;
        }
        .print-letterhead { border-collapse: collapse; width: 100%; }
        .print-letterhead td { padding: 0; }
        .print-letterhead .paper-sheet { overflow: visible; position: relative; z-index: 1; background: transparent; }
        .print-letterhead .paper-sheet .paper-footer-artwork { display: none; }
        .print-letterhead tfoot { display: table-footer-group; break-inside: avoid; }
        .print-letterhead tfoot td { height: 12mm; }
        .print-footer-watermark {
          position: fixed; bottom: -6mm; left: 0; width: 100%; height: ${watermarkHeight}mm;
        }
        .print-footer-watermark .paper-footer-artwork { display: block; margin: 0; }
        .print-footer-watermark img { height: ${watermarkHeight}mm; opacity: 0.65; }
        .print-footer-watermark .paper-footer-caption { position: absolute; bottom: 8mm; width: 100%; padding: 0 4mm; font-size: 9pt; }
      }`;
    document.head.appendChild(style);
    let active = true;
    if (auto) void waitForArtwork().then(() => { if (active) window.print(); }, (error: unknown) => { if (active) setError(error); });
    return () => { active = false; style.remove(); };
  }, [model, auto]);
  const print = async () => {
    setPrinting(true);
    try {
      await waitForArtwork();
      void post(`/papers/${id}/exports`, { setCode: set, kind, format: "pdf" }).catch(() => undefined);
      window.print();
    } catch (error) {
      setError(error);
    } finally {
      setPrinting(false);
    }
  };
  if (error) return <div className="content"><ErrorState error={error} /></div>;
  if (!model) return <Loading />;
  return (
    <div style={{ background: "#eef2f3", minHeight: "100vh", padding: "16px 0" }}>
      <div className="no-print row" style={{ maxWidth: 860, margin: "0 auto 12px", padding: "0 12px" }}>
        <Button variant="primary" icon="download" busy={printing} onClick={() => void print()}>Save as PDF / Print</Button>
        <Button onClick={() => window.close()}>Close</Button>
        <span className="small muted">Choose "Save as PDF" as the printer. Questions are never split from their options.</span>
      </div>
      <div ref={preview} className="print-content" style={{ maxWidth: 860, margin: "0 auto", padding: "0 12px" }}>
        {model.template.footerArtwork ? <div className="print-footer-watermark"><PaperFooterArtwork model={model} /></div> : null}
        <PaperWatermarks marks={model.template.watermarks} print />
        {model.template.footerArtwork ? (
          <table className="print-letterhead" role="presentation">
            <tbody><tr><td><PaperPreview model={model} /></td></tr></tbody>
            <tfoot aria-hidden="true"><tr><td /></tr></tfoot>
          </table>
        ) : <PaperPreview model={model} />}
      </div>
    </div>
  );
}
