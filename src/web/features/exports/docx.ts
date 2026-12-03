// DOCX builder (EXP-01..EXP-07): runs in the browser from the same render model as the print view,
// so numbering and answers always match. The docx library is loaded on demand.
import { yuvaLetterhead } from "../../../shared/paper-branding";
import { get } from "../../lib/api";
import { fmtMarks, safeFileName } from "../../lib/format";
import { scriptRuns } from "../../lib/languages";
import type { RenderModel } from "../../lib/types";
import { paperDisplay } from "./paperDisplay";
import { watermarkImage } from "./watermarkImage";

async function imageData(url: string, maxWidth: number, maxHeight = maxWidth, cover = false): Promise<{ data: ArrayBuffer; type: "png" | "jpg"; transformation: { width: number; height: number } }> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`Could not load a template image (HTTP ${res.status}).`);
  const blob = await res.blob();
  const image = await createImageBitmap(blob);
  if (cover) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(maxWidth * 2);
    canvas.height = Math.round(maxHeight * 2);
    const ctx = canvas.getContext("2d");
    if (!ctx) { image.close(); throw new Error("Could not prepare the footer image."); }
    const scale = Math.max(canvas.width / image.width, canvas.height / image.height);
    const width = image.width * scale, height = image.height * scale;
    ctx.globalAlpha = 0.65;
    ctx.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height);
    image.close();
    const cropped = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Could not encode the footer image.")), "image/png"));
    return { data: await cropped.arrayBuffer(), type: "png", transformation: { width: Math.round(maxWidth), height: Math.round(maxHeight) } };
  }
  const scale = Math.min(maxWidth / image.width, maxHeight / image.height);
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  image.close();
  return { data: await blob.arrayBuffer(), type: blob.type.includes("png") ? "png" : "jpg", transformation: { width, height } };
}

export async function buildDocx(model: RenderModel): Promise<Blob> {
  const d = await import("docx");
  const { Document, Packer, Paragraph, TextRun, AlignmentType, Table, TableRow, TableCell, WidthType, BorderStyle, Footer, PageNumber, ImageRun, Header } = d;
  const t = model.template;
  const p = model.paper;
  const isKey = model.kind === "answer_key";
  const size = t.fontSize * 2;
  const letter = t.pageSize === "Letter";
  const branded = t.letterhead === "yuva-brigade";
  const { metadata, instructions, candidateFields, keyLabel } = paperDisplay(model);
  const pageHeight = letter ? 15840 : 16838;
  const footerInset = 420;
  const pageWidth = (letter ? 12240 : 11906) - 2000;
  const contentWidth = Math.floor(pageWidth / 15);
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
        ...scriptRuns(line).map(({ text, script }) => new TextRun({ text, bold: opts.bold, italics: opts.italic, size: opts.size ?? size,
          sizeComplexScript: opts.size ?? size, color: opts.color, font: script ? `Noto Sans ${script}` : undefined })),
      ]),
    });
  const header: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  const scale = (t.logoScale ?? 100) / 100;
  const widths = branded ? yuvaLetterhead.columns : [20, 60, 20];
  const positions = ["left", "centre", "right"];
  const [logos, artwork] = await Promise.all([
    Promise.all(t.logos.map(async (l) => {
      const box = 64 * scale;
      const column = widths[positions.indexOf(l.position)] ?? widths[1];
      const width = branded ? contentWidth * column / 100 * Math.min(1, yuvaLetterhead.logoWidth * scale) : box;
      return { pos: l.position, img: await imageData(l.url, width, box) };
    })),
    t.footerArtwork ? imageData(t.footerArtwork, contentWidth, contentWidth * yuvaLetterhead.footerAspect, true) : undefined,
  ]);
  const logoParagraphs = (pos: string, alignment: (typeof AlignmentType)[keyof typeof AlignmentType]): InstanceType<typeof Paragraph>[] =>
    logos.filter((l) => l.pos === pos).map((l) => new Paragraph({ alignment, children: [new ImageRun(l.img)] }));
  const centreBlock = [
    ...(t.institution ? [para(t.institution, { bold: true, align: AlignmentType.CENTER, size: size + 8 })] : []),
    ...(t.address ? [para(t.address, { align: AlignmentType.CENTER })] : []),
    ...t.headerLines.map((h) => para(h, { align: AlignmentType.CENTER })),
  ];
  if (logos.length) {
    const columnWidths = widths.map((pct) => Math.round(pageWidth * pct / 100));
    header.push(new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      ...(branded ? { columnWidths, layout: d.TableLayoutType.FIXED, margins: { left: 0, right: 0 } } : {}),
      borders: noBorders,
      rows: [new TableRow({ children: positions.map((position, i) => {
        const children = logoParagraphs(position, [AlignmentType.LEFT, AlignmentType.CENTER, AlignmentType.RIGHT][i]);
        if (i === 1) children.push(...centreBlock);
        return new TableCell({
          borders: noBorders,
          width: branded ? { size: columnWidths[i], type: WidthType.DXA } : { size: widths[i], type: WidthType.PERCENTAGE },
          verticalAlign: branded ? d.VerticalAlign.BOTTOM : undefined,
          children: children.length ? children : [new Paragraph("")],
        });
      }) })],
    }));
  } else {
    header.push(...centreBlock);
  }
  if (branded && header.length) header.push(new Paragraph({
    border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: "111111" } },
    spacing: { line: 40, lineRule: d.LineRuleType.EXACT, after: 120 },
  }));
  if (p.exam || p.title) header.push(para(p.exam || p.title, { bold: true, align: AlignmentType.CENTER, size: size + 4 }));
  if (p.exam && p.title && p.title !== p.exam) header.push(para(p.title, { align: AlignmentType.CENTER }));
  if (isKey) header.push(para("Answer Key - For Evaluator Use Only", { bold: true, align: AlignmentType.CENTER, color: "AA0000" }));
  metadata.forEach((row) => header.push(para(row.join("    "), { align: AlignmentType.CENTER })));
  if (candidateFields.length) header.push(para(candidateFields.map((f) => `${f}: ____________________`).join("   "), { spacingAfter: 160 }));
  if (instructions) {
    header.push(para("General instructions", { bold: true, keepNext: true }));
    header.push(para(instructions, { spacingAfter: 160 }));
  }
  const body: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
  for (const s of model.sections) {
    const heading = [t.display?.sectionHeadings !== false ? s.title : "", t.display?.maximumMarks !== false ? `(${fmtMarks(s.totalMarks)} marks)` : ""].filter(Boolean).join("    ");
    if (heading) body.push(para(heading, { bold: true, keepNext: true, size: size + 2, spacingAfter: 80 }));
    if (s.instructions && !isKey) body.push(para(s.instructions, { italic: true, keepNext: true }));
    for (const it of s.items) {
      const marks = t.showMarks ? `  [${fmtMarks(it.marks)}]` : "";
      const deduction = it.negativeMark ? `  (−${fmtMarks(it.negativeMark)} if wrong)` : "";
      const multi = it.multi && !isKey ? " (more than one option may be correct)" : "";
      const hasMore = (!isKey && ((it.options?.length ?? 0) > 0 || (it.answerLines ?? 0) > 0)) || (isKey && !!it.answer);
      if (isKey) {
        const numberWidth = 680;
        const marksWidth = t.showMarks ? 960 : 0;
        const widths = [numberWidth, pageWidth - numberWidth - marksWidth, ...(t.showMarks ? [marksWidth] : [])];
        const cells = [
          para(`${it.number}.`, { bold: true, keepNext: hasMore, spacingAfter: 40 }),
          para(`${it.text}${deduction}`, { keepNext: hasMore, spacingAfter: 40 }),
          ...(t.showMarks ? [para(marks.trim(), { align: AlignmentType.RIGHT, keepNext: hasMore, spacingAfter: 40 })] : []),
        ];
        body.push(new Table({
          width: { size: pageWidth, type: WidthType.DXA }, columnWidths: widths, layout: d.TableLayoutType.FIXED,
          borders: noBorders, margins: { left: 0, right: 0 },
          rows: [new TableRow({ children: cells.map((cell, i) => new TableCell({
            width: { size: widths[i], type: WidthType.DXA }, children: [cell],
          })) })],
        }));
      } else {
        body.push(para(`${it.number}. ${it.text}${multi}${marks}${deduction}`, { keepNext: hasMore, spacingAfter: 40 }));
      }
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
        for (let i = 0; i < it.answerLines; i++) body.push(new Paragraph({
          indent: { left: 400 },
          spacing: { line: 360, lineRule: d.LineRuleType.EXACT },
          tabStops: [{ type: d.TabStopType.RIGHT, position: pageWidth - 80, leader: d.LeaderType.UNDERSCORE }],
          children: [new TextRun({ children: [new d.Tab()], color: "888888" })],
        }));
      }
      if (isKey && it.answer) {
        body.push(para(`Answer: ${it.answer.text}`, { indent: 680, bold: !!it.answer.labels?.length, keepNext: !!(it.answer.explanation || it.answer.notes) }));
        if (it.answer.explanation) body.push(para(`Explanation: ${it.answer.explanation}`, { indent: 680, italic: true }));
        if (it.answer.notes) body.push(para(`Note: ${it.answer.notes}`, { indent: 680, italic: true }));
      }
    }
  }
  const footerChildren = [
    ...scriptRuns([t.footer, keyLabel].filter(Boolean).join("    "))
      .map(({ text, script }) => new TextRun({ text, size: 18, sizeComplexScript: 18, font: script ? `Noto Sans ${script}` : undefined })),
    ...(t.pageNumbers ? [new TextRun({ text: "    Page ", size: 18 }), new TextRun({ children: [PageNumber.CURRENT], size: 18 }), new TextRun({ text: " of ", size: 18 }), new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18 })] : []),
  ];
  const artworkHeight = (artwork?.transformation.height ?? 0) * 15;
  const footerArt = artwork ? new ImageRun({ ...artwork, floating: {
    behindDocument: true, allowOverlap: true, wrap: { type: d.TextWrappingType.NONE },
    horizontalPosition: { relative: d.HorizontalPositionRelativeFrom.PAGE, align: d.HorizontalPositionAlign.CENTER },
    verticalPosition: { relative: d.VerticalPositionRelativeFrom.PAGE, offset: (pageHeight - footerInset - artworkHeight) * 635 },
  } }) : undefined;
  const watermarks = await Promise.all((t.watermarks ?? []).map(async (mark) => {
    const width = (pageWidth + 2000) * mark.size / 100;
    const size = Math.round(width / 15);
    return new ImageRun({
      type: "png", data: await watermarkImage(mark), transformation: { width: size, height: size },
      floating: {
        behindDocument: true, allowOverlap: true, wrap: { type: d.TextWrappingType.NONE },
        horizontalPosition: { relative: d.HorizontalPositionRelativeFrom.PAGE, offset: Math.round(((pageWidth + 2000) * mark.x / 100 - width / 2) * 635) },
        verticalPosition: { relative: d.VerticalPositionRelativeFrom.PAGE, offset: Math.round((pageHeight * mark.y / 100 - width / 2) * 635) },
      },
    });
  }));
  const doc = new Document({
    creator: "Question Paper Platform",
    title: `${p.title || p.exam || model.publicId} - ${isKey ? "Answer key" : "Question paper"} - Set ${model.setCode}`,
    styles: { default: { document: { run: { font: "Calibri" } } } },
    sections: [{
      properties: { page: { size: { width: pageWidth + 2000, height: pageHeight },
        margin: { top: 1000, bottom: artwork ? 1280 : 1000, left: 1000, right: 1000,
          ...(artwork ? { footer: 740 } : {}) } } },
      headers: { default: new Header({ children: watermarks.length ? [new Paragraph({ children: watermarks })] : [] }) },
      footers: { default: new Footer({ children: [
        new Paragraph({ alignment: AlignmentType.CENTER, children: footerArt ? [footerArt, ...footerChildren] : footerChildren }),
      ] }) },
      children: [...header, ...body],
    }],
  });
  return Packer.toBlob(doc);
}

export function exportFileName(model: RenderModel, ext: "docx" | "pdf"): string {
  const exam = safeFileName(model.paper.exam || model.paper.title || model.publicId);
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
