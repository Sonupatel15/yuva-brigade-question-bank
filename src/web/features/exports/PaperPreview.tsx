import type { CSSProperties } from "react";
import { Pagination } from "../../components/ui";
import { yuvaArtwork, yuvaLetterhead, type ArtworkSlot } from "../../../shared/paper-branding";
import { formatNumber } from "../../../shared/paper-design";
import { pageSizeOf } from "../../../shared/paper-layout";
import { fmtMarks } from "../../lib/format";
import { useListPage } from "../../lib/hooks";
import type { RenderModel } from "../../lib/types";
import { optionColumnsFor, paperDisplay } from "./paperDisplay";
import { PaperWatermarks } from "./PaperWatermarks";

export function PaperFooterArtwork({ model }: { model: RenderModel }): JSX.Element | null {
  const { footer, footerArtwork } = model.template;
  if (!footerArtwork) return null;
  const { keyLabel } = paperDisplay(model);
  return (
    <div className="paper-footer-artwork">
      <img src={footerArtwork} alt="" width={1488} height={455} />
      {footer || keyLabel ? (
        <div className="paper-footer-caption">
          {footer ? <div>{footer}</div> : null}
          {keyLabel ? <div className="mono">{keyLabel}</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Screen and print rendering of a render model (spec 19). The same model feeds the DOCX builder. */
export function PaperPreview({ model, logoUrls, paginated = false, onMoveWatermark }: {
  model: RenderModel; logoUrls?: Record<string, string>; paginated?: boolean;
  onMoveWatermark?: (slot: ArtworkSlot, x: number, y: number) => void;
}): JSX.Element {
  const t = model.template;
  const p = model.paper;
  const isKey = model.kind === "answer_key";
  const page = useListPage(paginated ? model.sections.flatMap((section) => section.items) : [], 10);
  const numbers = new Set(page.items.map((item) => item.number));
  const sections = paginated
    ? model.sections.map((section) => ({ ...section, items: section.items.filter((item) => numbers.has(item.number)) })).filter((section) => section.items.length > 0)
    : model.sections;
  const branded = t.letterhead === "yuva-brigade";
  const { metadata, instructions, candidateFields, keyLabel, design, examinerRows, labels, keepTogether, showSectionHeadings, showSectionMarks } = paperDisplay(model);
  const sheet = pageSizeOf(t.pageSize);
  const scale = (t.logoScale ?? 100) / 100;
  const logoBox = 64 * scale;
  const logo = (pos: string): JSX.Element => (
    <span className={`logo-stack logo-${pos}`}>
      {t.logos.filter((l) => l.position === pos).map((l) => (
        <img key={l.url} src={logoUrls?.[l.url] ?? l.url}
          alt={l.url === yuvaArtwork.left ? "Vande Mataram (Kannada)" : l.url === yuvaArtwork.right ? "Yuva Brigade" : "Logo"}
          style={{ maxHeight: logoBox, maxWidth: branded ? `${Math.min(1, yuvaLetterhead.logoWidth * scale) * 100}%` : `min(${logoBox}px, 22vw)` }} />
      ))}
    </span>
  );
  return (
    <article className={[
      "paper-sheet", branded ? "yuva-letterhead" : "", t.pageSize === "Letter" ? "letter-sheet" : "",
      `font-${design.fontFamily}`, `border-${design.pageBorder}`, `header-${design.headerAlign}`, `section-${design.sectionStyle}`,
      `lines-${design.answerLineStyle}`, `margins-${design.margins}`, keepTogether ? "" : "q-allow-break",
    ].filter(Boolean).join(" ")} style={{
      fontSize: `${t.fontSize}pt`, lineHeight: 1.45 * Number(design.lineSpacing), "--paper-accent": design.accentColor,
      "--page-ratio": `${sheet.width} / ${sheet.height}`,
    } as CSSProperties}>
      <PaperWatermarks marks={t.watermarks} onMove={onMoveWatermark} />
      {t.logos.length || t.institution || t.address || t.headerLines.length || p.exam || p.title || isKey ? <header className="ph">
        {t.logos.length || t.institution || t.address || t.headerLines.length ? <div className="logos" style={branded ? { gridTemplateColumns: yuvaLetterhead.columns.map((width) => `minmax(0, ${width}fr)`).join(" ") } : undefined}>
          {logo("left")}
          <div>
            {t.logos.some((l) => l.position === "centre") ? <div>{logo("centre")}</div> : null}
            {t.institution ? <div className="inst">{t.institution}</div> : null}
            {t.address ? <div>{t.address}</div> : null}
            {t.headerLines.map((h, i) => <div key={i}>{h}</div>)}
          </div>
          {logo("right")}
        </div> : null}
        {p.exam || p.title ? <div className="exam-title">{p.exam || p.title}</div> : null}
        {p.exam && p.title && p.title !== p.exam ? <div>{p.title}</div> : null}
        {isKey ? <div className="key-banner">{labels.answerKey}</div> : null}
      </header> : null}
      {metadata.map((row, i) => <div className="meta" key={i}>{row.map((entry) => <span key={entry}>{entry}</span>)}</div>)}
      {candidateFields.length ? (
        design.candidateStyle === "table" ? (
          <table className="cand-table"><tbody>
            {candidateFields.map((f) => <tr key={f}><th scope="row">{f}</th><td /></tr>)}
          </tbody></table>
        ) : (
          <div className="cand">
            {candidateFields.map((f) => <span key={f}>{f}:</span>)}
          </div>
        )
      ) : null}
      {instructions ? (
        <div className="general-instructions">
          <strong>{labels.generalInstructions}</strong>
          <div className="pre">{instructions}</div>
        </div>
      ) : null}
      {paginated ? <Pagination {...page.controls} label={isKey ? "Answer key pages" : "Question paper pages"} /> : null}
      {sections.map((s) => (
        <section className="sec" key={s.key}>
          {showSectionHeadings || showSectionMarks ? <h3>
            {showSectionHeadings ? <span>{s.title}</span> : <span />}
            {showSectionMarks ? <span className="sec-marks">{fmtMarks(s.totalMarks)} {labels.marks}</span> : null}
          </h3> : null}
          {s.instructions && !isKey ? <p className="sec-instructions">{s.instructions}</p> : null}
          {s.items.map((it) => (
            <div className={`q${it.pageBreakBefore ? " page-start" : ""}`} key={it.number}>
              {it.pageBreakBefore && !paginated ? <div className="page-divider" aria-hidden="true"><span>New sheet</span></div> : null}
              <div className="qt">
                <span className="num">{formatNumber(it.number, design.numbering)}</span>
                <span className="txt">
                  {it.text}
                  {it.multi && !isKey ? <em> ({labels.multipleCorrect})</em> : null}
                  {it.negativeMark ? <em> (−{fmtMarks(it.negativeMark)} {labels.ifWrong})</em> : null}
                </span>
                {t.showMarks ? <span className="mk">[{fmtMarks(it.marks)}]</span> : null}
              </div>
              {it.options && !isKey ? (
                <div className={`opts${optionColumnsFor(it, t.optionLayout) > 1 ? ` grid opt-cols-${optionColumnsFor(it, t.optionLayout)}` : ""}`}>
                  {it.options.map((o) => (
                    <div key={o.label} className="opt">
                      <span className="opt-label">({o.label})</span>
                      <span className="opt-text">{o.text}</span>
                    </div>
                  ))}
                </div>
              ) : null}
              {!isKey && it.answerLines ? (
                design.answerLineStyle === "box" ? <div className="answer-box" style={{ height: `${it.answerLines * 26}px` }} /> : (
                  <div className="lines">
                    {Array.from({ length: it.answerLines }, (_, i) => <div key={i} />)}
                  </div>
                )
              ) : null}
              {!isKey && it.answerSpace ? <div className="answer-blank" style={{ height: `${it.answerSpace * 26}px` }} /> : null}
              {isKey && it.answer ? (
                <div className="ans">
                  {it.answer.labels?.length ? <strong>{labels.answer}: {it.answer.text}</strong> : <span>{labels.answer}: {it.answer.text}</span>}
                  {it.answer.explanation ? <div><em>{labels.explanation}:</em> {it.answer.explanation}</div> : null}
                  {it.answer.notes ? <div><em>{labels.note}:</em> {it.answer.notes}</div> : null}
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ))}
      {examinerRows.length && !paginated ? (
        <section className="examiner-box" aria-label="For examiner use">
          <strong>{labels.examinerUse}</strong>
          <table>
            <thead><tr><th scope="col">{labels.question}</th>{examinerRows.map((r) => <th key={r.number} scope="col">{r.number}</th>)}<th scope="col">{labels.total}</th></tr></thead>
            <tbody>
              <tr><th scope="row">{labels.maximum}</th>{examinerRows.map((r) => <td key={r.number}>{fmtMarks(r.marks)}</td>)}<td>{fmtMarks(p.totalMarks)}</td></tr>
              <tr><th scope="row">{labels.awarded}</th>{examinerRows.map((r) => <td key={r.number} />)}<td /></tr>
            </tbody>
          </table>
        </section>
      ) : null}
      {!t.footerArtwork && (t.footer || keyLabel) ? (
        <footer className="foot">
          <span>{t.footer}</span>
          {keyLabel ? <span className="mono">{keyLabel}</span> : null}
        </footer>
      ) : null}
      {t.footerArtwork ? <PaperFooterArtwork model={model} /> : null}
    </article>
  );
}
