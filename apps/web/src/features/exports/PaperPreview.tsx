import { Pagination } from "../../components/ui";
import { fmtMarks } from "../../lib/format";
import { useListPage } from "../../lib/hooks";
import type { RenderModel } from "../../lib/types";

/** Screen and print rendering of a render model (spec 19). The same model feeds the DOCX builder. */
export function PaperPreview({ model, logoUrls, paginated = false }: { model: RenderModel; logoUrls?: Record<string, string>; paginated?: boolean }): JSX.Element {
  const t = model.template;
  const p = model.paper;
  const isKey = model.kind === "answer_key";
  const page = useListPage(paginated ? model.sections.flatMap((section) => section.items) : [], 10);
  const numbers = new Set(page.items.map((item) => item.number));
  const sections = paginated
    ? model.sections.map((section) => ({ ...section, items: section.items.filter((item) => numbers.has(item.number)) })).filter((section) => section.items.length > 0)
    : model.sections;
  const logoBox = 64 * (t.logoScale ?? 100) / 100;
  const logo = (pos: string): JSX.Element => (
    <span className="logo-stack">
      {t.logos.filter((l) => l.position === pos).map((l) => (
        <img key={l.url} src={logoUrls?.[l.url] ?? l.url} alt="Logo" style={{ maxHeight: logoBox, maxWidth: `min(${logoBox}px, 22vw)` }} />
      ))}
    </span>
  );
  return (
    <article className="paper-sheet" style={{ fontSize: `${t.fontSize}pt` }}>
      <header className="ph">
        <div className="logos">
          {logo("left")}
          <div>
            {t.logos.some((l) => l.position === "centre") ? <div>{logo("centre")}</div> : null}
            <div className="inst">{t.institution}</div>
            {t.address ? <div>{t.address}</div> : null}
            {t.headerLines.map((h, i) => <div key={i}>{h}</div>)}
          </div>
          {logo("right")}
        </div>
        <div style={{ fontWeight: 700, marginTop: 8, fontSize: "1.1em" }}>{p.exam || p.title}</div>
        {p.exam && p.title !== p.exam ? <div>{p.title}</div> : null}
        {isKey ? <div style={{ fontWeight: 700, marginTop: 4, color: "#a00" }}>Answer Key - For Evaluator Use Only</div> : null}
      </header>
      <div className="meta">
        <span>{p.class ? `Class: ${p.class}` : ""}{p.subject ? `${p.class ? " | " : ""}Subject: ${p.subject}` : ""}</span>
        <span>{p.date ? `Date: ${p.date}` : ""}</span>
      </div>
      <div className="meta">
        <span>{p.durationMinutes ? `Time: ${p.durationMinutes} minutes` : ""}</span>
        <span>Maximum marks: {fmtMarks(p.totalMarks)}</span>
        {model.sections.length && model.setCode ? <span>Set {model.setCode}</span> : null}
      </div>
      {!isKey && t.candidateFields.length ? (
        <div className="cand">
          {t.candidateFields.map((f) => <span key={f}>{f}:</span>)}
        </div>
      ) : null}
      {!isKey && (t.instructions || p.instructions) ? (
        <div style={{ margin: "10px 0" }}>
          <strong>General instructions</strong>
          <div className="pre">{[t.instructions, p.instructions].filter(Boolean).join("\n")}</div>
        </div>
      ) : null}
      {paginated ? <Pagination {...page.controls} label={isKey ? "Answer key pages" : "Question paper pages"} /> : null}
      {sections.map((s) => (
        <section className="sec" key={s.key}>
          <h3>
            <span>{s.title}</span>
            <span>{fmtMarks(s.totalMarks)} marks</span>
          </h3>
          {s.instructions && !isKey ? <p style={{ fontStyle: "italic" }}>{s.instructions}</p> : null}
          {s.items.map((it) => (
            <div className="q" key={it.number}>
              <div className="qt">
                <span className="num">{it.number}.</span>
                <span className="txt">
                  {it.text}
                  {it.multi && !isKey ? <em> (more than one option may be correct)</em> : null}
                  {it.negativeMark ? <em> (−{fmtMarks(it.negativeMark)} if wrong)</em> : null}
                </span>
                {t.showMarks ? <span className="mk">[{fmtMarks(it.marks)}]</span> : null}
              </div>
              {it.options && !isKey ? (
                <div className={`opts ${t.optionLayout === "grid" ? "grid" : ""}`}>
                  {it.options.map((o) => (
                    <div key={o.label}>
                      ({o.label}) {o.text}
                    </div>
                  ))}
                </div>
              ) : null}
              {!isKey && it.answerLines ? (
                <div className="lines">
                  {Array.from({ length: it.answerLines }, (_, i) => <div key={i} />)}
                </div>
              ) : null}
              {isKey && it.answer ? (
                <div className="ans">
                  {it.answer.labels?.length ? <strong>Answer: {it.answer.text}</strong> : <span>Answer: {it.answer.text}</span>}
                  {it.answer.explanation ? <div><em>Explanation:</em> {it.answer.explanation}</div> : null}
                  {it.answer.notes ? <div><em>Note:</em> {it.answer.notes}</div> : null}
                </div>
              ) : null}
            </div>
          ))}
        </section>
      ))}
      <footer className="foot">
        <span>{t.footer}</span>
        {isKey ? <span className="mono">{model.publicId} / Set {model.setCode}</span> : <span />}
      </footer>
    </article>
  );
}
