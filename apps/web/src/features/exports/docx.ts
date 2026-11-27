// DOCX builder (EXP-01..EXP-07): runs in the browser from the same render model as the print view,
// so numbering and answers always match. The docx library is loaded on demand.
import { get } from "../../lib/api";
import { fmtMarks, safeFileName } from "../../lib/format";
import type { RenderModel } from "../../lib/types";

async function logoData(url: string): Promise<{ data: ArrayBuffer; type: "png" | "jpg" } | null> {
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) return null;
    const ct = res.headers.get("Content-Type") ?? "";
    return { data: await res.arrayBuffer(), type: ct.includes("png") ? "png" : "jpg" };
  } catch {
    return null;
  }
}

export async function buildDocx(model: RenderModel): Promise<Blob> {
  const d = await import("docx");
  const { Document, Packer, Paragraph, TextRun, AlignmentType, Table, TableRow, TableCell, WidthType, BorderStyle, Footer, PageNumber, ImageRun, Header } = d;
  const t = model.template;
  const p = model.paper;
  const isKey = model.kind === "answer_key";
  const size = t.fontSize * 2;
  const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  const noBorders = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
  const para = (text: string, opts: { bold?: boolean; italic?: boolean; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; keepNext?: boolean; size?: number; indent?: number; color?: string; spacingAfter?: number } = {}): InstanceType<typeof Paragraph> =>
    new Paragraph({
      alignment: opts.align,
      keepNext: opts.keepNext,
      keepLines: true,
      indent: opts.indent ? { left: opts.indent } : undefined,
      spacing: { after: opts.spacingAfter ?? 60 },
      children: text.split("\n").flatMap((line, i) => [
        ...(i > 0 ? [new TextRun({ break: 1 })] : []),
        new TextRun({ text: line, bold: opts.bold, italics: opts.italic, size: opts.size ?? size, color: opts.color }),
      ]),
    });
  const header: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  const logos = await Promise.all(t.logos.map(async (l) => ({ pos: l.position, img: await logoData(l.url) })));
  const imgRun = (pos: string): InstanceType<typeof ImageRun> | null => {
    const l = logos.find((x) => x.pos === pos && x.img);
    return l?.img ? new ImageRun({ type: l.img.type, data: l.img.data, transformation: { width: 64, height: 64 } }) : null;
  };
  const centreBlock = [
    para(t.institution, { bold: true, align: AlignmentType.CENTER, size: size + 8 }),
    ...(t.address ? [para(t.address, { align: AlignmentType.CENTER })] : []),
    ...t.headerLines.map((h) => para(h, { align: AlignmentType.CENTER })),
  ];
  if (logos.some((l) => l.img)) {
    const cell = (pos: string, align: (typeof AlignmentType)[keyof typeof AlignmentType]): InstanceType<typeof TableCell> => {
      const r = imgRun(pos);
      return new TableCell({ borders: noBorders, width: { size: 20, type: WidthType.PERCENTAGE }, children: [new Paragraph({ alignment: align, children: r ? [r] : [] })] });
    };
    const centreLogo = imgRun("centre");
    header.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      borders: noBorders,
      rows: [new TableRow({ children: [cell("left", AlignmentType.LEFT),
        new TableCell({ borders: noBorders, width: { size: 60, type: WidthType.PERCENTAGE }, children: [...(centreLogo ? [new Paragraph({ alignment: AlignmentType.CENTER, children: [centreLogo] })] : []), ...centreBlock] }),
        cell("right", AlignmentType.RIGHT)] })],
    }));
  } else {
    header.push(...centreBlock);
  }
  header.push(para(p.exam || p.title, { bold: true, align: AlignmentType.CENTER, size: size + 4 }));
  if (p.exam && p.title !== p.exam) header.push(para(p.title, { align: AlignmentType.CENTER }));
  if (isKey) header.push(para("Answer Key - For Evaluator Use Only", { bold: true, align: AlignmentType.CENTER, color: "AA0000" }));
  const meta = [p.class && `Class: ${p.class}`, p.subject && `Subject: ${p.subject}`, p.date && `Date: ${p.date}`].filter(Boolean).join("    ");
  if (meta) header.push(para(meta, { align: AlignmentType.CENTER }));
  header.push(para([p.durationMinutes ? `Time: ${p.durationMinutes} minutes` : "", `Maximum marks: ${fmtMarks(p.totalMarks)}`, `Set ${model.setCode}`].filter(Boolean).join("    "),
    { align: AlignmentType.CENTER, bold: true, spacingAfter: 160 }));
  if (!isKey && t.candidateFields.length) header.push(para(t.candidateFields.map((f) => `${f}: ____________________`).join("   "), { spacingAfter: 160 }));
  if (!isKey && (t.instructions || p.instructions)) {
    header.push(para("General instructions", { bold: true, keepNext: true }));
    header.push(para([t.instructions, p.instructions].filter(Boolean).join("\n"), { spacingAfter: 160 }));
  }
  const body: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  for (const s of model.sections) {
    body.push(para(`${s.title}    (${fmtMarks(s.totalMarks)} marks)`, { bold: true, keepNext: true, size: size + 2, spacingAfter: 80 }));
    if (s.instructions && !isKey) body.push(para(s.instructions, { italic: true, keepNext: true }));
    for (const it of s.items) {
      const marks = t.showMarks ? `  [${fmtMarks(it.marks)}]` : "";
      const multi = it.multi && !isKey ? " (more than one option may be correct)" : "";
      const hasMore = (!isKey && ((it.options?.length ?? 0) > 0 || (it.answerLines ?? 0) > 0)) || (isKey && !!it.answer);
      body.push(para(`${it.number}. ${it.text}${multi}${marks}`, { keepNext: hasMore, spacingAfter: 40 }));
      if (it.options && !isKey) {
        if (t.optionLayout === "grid") {
          const rows: InstanceType<typeof TableRow>[] = [];
          for (let i = 0; i < it.options.length; i += 2) {
            const pair = it.options.slice(i, i + 2);
            rows.push(new TableRow({ cantSplit: true, children: [0, 1].map((k) => new TableCell({ borders: noBorders, width: { size: 50, type: WidthType.PERCENTAGE },
              children: [pair[k] ? para(`(${pair[k].label}) ${pair[k].text}`, { keepNext: i + 2 < it.options!.length }) : new Paragraph("")] })) }));
          }
          body.push(new Table({ width: { size: 95, type: WidthType.PERCENTAGE }, borders: noBorders, rows }));
        } else {
          it.options.forEach((o, i) => body.push(para(`(${o.label}) ${o.text}`, { indent: 400, keepNext: i < (it.options?.length ?? 0) - 1, spacingAfter: 20 })));
        }
      }
      if (!isKey && it.answerLines) {
        for (let i = 0; i < it.answerLines; i++) body.push(para("_".repeat(90), { color: "999999", keepNext: i < it.answerLines - 1, spacingAfter: 0 }));
      }
      if (isKey && it.answer) {
        body.push(para(it.answer.labels?.length ? `Answer: ${it.answer.text}` : it.answer.text, { indent: 400, bold: !!it.answer.labels?.length, keepNext: !!(it.answer.explanation || it.answer.notes) }));
        if (it.answer.explanation) body.push(para(`Explanation: ${it.answer.explanation}`, { indent: 400, italic: true }));
        if (it.answer.notes) body.push(para(`Note: ${it.answer.notes}`, { indent: 400, italic: true }));
      }
      body.push(new Paragraph({ spacing: { after: 80 }, children: [] }));
    }
  }
  const footerChildren = [
    new TextRun({ text: [t.footer, isKey ? `${model.publicId} / Set ${model.setCode}` : ""].filter(Boolean).join("    "), size: 18 }),
    ...(t.pageNumbers ? [new TextRun({ text: "    Page ", size: 18 }), new TextRun({ children: [PageNumber.CURRENT], size: 18 }), new TextRun({ text: " of ", size: 18 }), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18 })] : []),
  ];
  const letter = t.pageSize === "Letter";
  const doc = new Document({
    creator: "Question Paper Platform",
    title: `${p.title} - ${isKey ? "Answer key" : "Question paper"} - Set ${model.setCode}`,
    styles: { default: { document: { run: { font: "Calibri" } } } },
    sections: [{
      properties: { page: { size: letter ? { width: 12240, height: 15840 } : { width: 11906, height: 16838 }, margin: { top: 1000, bottom: 1000, left: 1000, right: 1000 } } },
      headers: { default: new Header({ children: [] }) },
      footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: footerChildren })] }) },
      children: [...header, ...body],
    }],
  });
  return Packer.toBlob(doc);
}

export function exportFileName(model: RenderModel, ext: "docx" | "pdf"): string {
  const exam = safeFileName(model.paper.exam || model.paper.title);
  const subject = model.paper.subject ? `_${safeFileName(model.paper.subject)}` : "";
  return `${exam}${subject}_Set${model.setCode}_${model.kind === "answer_key" ? "AnswerKey" : "QuestionPaper"}.${ext}`;
}

export async function loadModel(paperId: string, set: string, kind: "question_paper" | "answer_key"): Promise<RenderModel> {
  return get<RenderModel>(`/papers/${paperId}/render-model?set=${set}&kind=${kind}`);
}

/** All sets and keys as one ZIP built in the browser (EXP-07). */
export async function buildZip(paperId: string, sets: string[], onProgress?: (n: number, total: number) => void): Promise<{ blob: Blob; name: string }> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  let name = "Papers";
  const total = sets.length * 2;
  let done = 0;
  for (const s of sets) {
    for (const kind of ["question_paper", "answer_key"] as const) {
      const m = await loadModel(paperId, s, kind);
      name = safeFileName(m.paper.exam || m.paper.title);
      zip.file(exportFileName(m, "docx"), await buildDocx(m));
      onProgress?.(++done, total);
    }
  }
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${name}_AllSets.zip` };
}
