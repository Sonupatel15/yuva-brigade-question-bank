// DOCX builder (EXP-01..EXP-07): runs in the browser from the same render model as the print view,
// so numbering and answers always match. The docx library is loaded on demand.
import { yuvaLetterhead } from "../../../shared/paper-branding";
import { docxColor, formatNumber, lineSpacingFactor, marginPoints } from "../../../shared/paper-design";
import { linePitch, pageSizeOf, twips } from "../../../shared/paper-layout";
import { get } from "../../lib/api";
import { fmtMarks, safeFileName } from "../../lib/format";
import { scriptRuns } from "../../lib/languages";
import type { RenderModel } from "../../lib/types";
import { candidateRows, optionColumnsFor, paperDisplay } from "./paperDisplay";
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
  return buildCombinedDocx([model]);
}

/** Builds a single DOCX containing one or more sets (each set is its own Word section starting on a new page). */
export async function buildCombinedDocx(models: RenderModel[]): Promise<Blob> {
  if (!models.length) throw new Error("At least one set is required to build a DOCX.");
  const d = await import("docx");
  const { Document, Packer, Paragraph, TextRun, AlignmentType, Table, TableRow, TableCell, WidthType, BorderStyle, Footer, PageNumber, ImageRun, Header } = d;
  const first = models[0]!;
  const t = first.template;
  const size = t.fontSize * 2;
  const branded = t.letterhead === "yuva-brigade";
  const firstDisplay = paperDisplay(first);
  const { design } = firstDisplay;
  const sheet = pageSizeOf(t.pageSize);
  const margin = twips(marginPoints(design.margins));
  const lineFactor = lineSpacingFactor(design.lineSpacing);
  const accent = docxColor(design.accentColor);
  const headerAlign = design.headerAlign === "left" ? AlignmentType.LEFT : AlignmentType.CENTER;
  const pageHeight = twips(sheet.height);
  const footerInset = 420;
  const pageWidth = twips(sheet.width) - margin * 2;
  const contentWidth = Math.floor(pageWidth / 15);
  const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  const noBorders = { top: none, bottom: none, left: none, right: none, insideHorizontal: none, insideVertical: none };
  const scale = (t.logoScale ?? 100) / 100;
  const widths = branded ? yuvaLetterhead.columns : [20, 60, 20];
  const positions = ["left", "centre", "right"];
  const [logos, artwork, watermarkBuffers] = await Promise.all([
    Promise.all(t.logos.map(async (l) => {
      const box = 64 * scale;
      const column = widths[positions.indexOf(l.position)] ?? widths[1];
      const width = branded ? contentWidth * column / 100 * Math.min(1, yuvaLetterhead.logoWidth * scale) : box;
      return { pos: l.position, img: await imageData(l.url, width, box) };
    })),
    t.footerArtwork ? imageData(t.footerArtwork, contentWidth, contentWidth * yuvaLetterhead.footerAspect, true) : undefined,
    Promise.all((t.watermarks ?? []).map(async (mark) => {
      const width = (pageWidth + margin * 2) * mark.size / 100;
      const px = Math.round(width / 15);
      return { mark, width, px, data: await watermarkImage(mark) };
    })),
  ]);
  const artworkHeight = (artwork?.transformation.height ?? 0) * 15;
  const pageBorder = design.pageBorder === "none" ? undefined
    : { style: design.pageBorder === "double" ? BorderStyle.DOUBLE : BorderStyle.SINGLE, size: design.pageBorder === "double" ? 6 : 8, color: accent, space: 24 };
  const thin = { style: BorderStyle.SINGLE, size: 4, color: "666666" };
  const boxBorders = { top: thin, bottom: thin, left: thin, right: thin };
  const instructionLine = { style: BorderStyle.SINGLE, size: 4, color: "888888", space: 4 };
  const sectionInstructionLine = { style: BorderStyle.SINGLE, size: 4, color: "999999", space: 4 };
  const accentLine = { style: BorderStyle.SINGLE, size: 8, color: accent };
  const pitch = Math.round(twips(linePitch(t.fontSize, lineFactor)));
  const multiSet = models.length > 1;

  type ParaOptions = {
    bold?: boolean; italic?: boolean; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; keepNext?: boolean; size?: number;
    indent?: number; color?: string; spacingAfter?: number; pageBreakBefore?: boolean;
    /** Text printed at the right margin after a right-aligned tab (for example the marks). */
    right?: string;
    border?: ConstructorParameters<typeof Paragraph>[0] extends infer O ? O extends { border?: infer B } ? B : never : never;
    shading?: { fill: string; type: (typeof d.ShadingType)[keyof typeof d.ShadingType]; color: string };
  };
  const headingStyle: Partial<ParaOptions> = design.sectionStyle === "band"
    ? { color: "FFFFFF", shading: { fill: accent, type: d.ShadingType.CLEAR, color: "auto" } }
    : design.sectionStyle === "boxed" ? { color: accent, border: { top: accentLine, bottom: accentLine, left: accentLine, right: accentLine } }
      : design.sectionStyle === "underline" ? { color: accent, border: { bottom: accentLine } } : { color: accent };

  const docSections = models.map((model, modelIndex) => {
    const p = model.paper;
    const isKey = model.kind === "answer_key";
    const { metadata, instructions, candidateFields, keyLabel, examinerRows, labels, keepTogether, showSectionHeadings, showSectionMarks } = paperDisplay(model);
    const para = (text: string, opts: ParaOptions = {}): InstanceType<typeof Paragraph> =>
      new Paragraph({
        alignment: opts.align,
        keepNext: opts.keepNext,
        keepLines: keepTogether,
        pageBreakBefore: opts.pageBreakBefore,
        border: opts.border,
        shading: opts.shading,
        indent: opts.indent ? { left: opts.indent } : undefined,
        spacing: { after: opts.spacingAfter ?? 60, line: Math.round(240 * lineFactor) },
        tabStops: opts.right ? [{ type: d.TabStopType.RIGHT, position: pageWidth - (opts.indent ?? 0) }] : undefined,
        children: [...text.split("\n").flatMap((line, i) => [
          ...(i > 0 ? [new TextRun({ break: 1 })] : []),
          ...scriptRuns(line).map(({ text, script }) => new TextRun({ text, bold: opts.bold, italics: opts.italic, size: opts.size ?? size,
            sizeComplexScript: opts.size ?? size, color: opts.color, font: script ? `Noto Sans ${script}` : undefined })),
        ]), ...(opts.right ? [new TextRun({ children: [new d.Tab(), opts.right], size: opts.size ?? size })] : [])],
      });
    const header: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
    const logoParagraphs = (pos: string, alignment: (typeof AlignmentType)[keyof typeof AlignmentType]): InstanceType<typeof Paragraph>[] =>
      logos.filter((l) => l.pos === pos).map((l) => new Paragraph({ alignment, children: [new ImageRun(l.img)] }));
    const centreBlock = [
      ...(t.institution ? [para(t.institution, { bold: true, align: headerAlign, size: size + 8, color: accent })] : []),
      ...(t.address ? [para(t.address, { align: headerAlign })] : []),
      ...t.headerLines.map((h) => para(h, { align: headerAlign })),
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
      border: { bottom: { style: BorderStyle.SINGLE, size: 12, color: accent } },
      spacing: { line: 40, lineRule: d.LineRuleType.EXACT, after: 120 },
    }));
    if (p.exam || p.title) header.push(para(p.exam || p.title, { bold: true, align: headerAlign, size: size + 4 }));
    if (p.exam && p.title && p.title !== p.exam) header.push(para(p.title, { align: headerAlign }));
    if (isKey) {
      const banner = multiSet ? `${labels.answerKey} (${labels.set} ${model.setCode})` : labels.answerKey;
      header.push(para(banner, { bold: true, align: AlignmentType.CENTER, color: "AA0000" }));
    } else if (multiSet && !metadata.some((row) => row.some((entry) => entry.includes(`${labels.set} ${model.setCode}`)))) {
      header.push(para(`${labels.set} ${model.setCode}`, { bold: true, align: headerAlign }));
    }
    metadata.forEach((row) => header.push(para(row.join("    "), { align: headerAlign })));
    if (candidateFields.length && design.candidateStyle === "table") {
      header.push(new Table({
        width: { size: pageWidth, type: WidthType.DXA }, columnWidths: [2200, pageWidth - 2200], layout: d.TableLayoutType.FIXED,
        rows: candidateFields.map((field) => new TableRow({ children: [
          new TableCell({ borders: boxBorders, width: { size: 2200, type: WidthType.DXA }, children: [para(field, { bold: true, spacingAfter: 40 })] }),
          new TableCell({ borders: boxBorders, width: { size: pageWidth - 2200, type: WidthType.DXA }, children: [new Paragraph("")] }),
        ] })),
      }), new Paragraph({ spacing: { after: 120 } }));
    } else if (candidateFields.length) {
      // Two fields per row; a right tab with an underscore leader rules the blank to the end of each half.
      const half = Math.floor(pageWidth / 2);
      // A field alone on the last row spans both columns, so a long label stays on one line.
      const field = (name: string, span = 1) => new TableCell({ borders: noBorders, columnSpan: span, width: { size: half * span, type: WidthType.DXA }, children: [new Paragraph({
        spacing: { before: 60, after: 60 },
        tabStops: [{ type: d.TabStopType.RIGHT, position: half * span - 240, leader: d.LeaderType.UNDERSCORE }],
        children: [...scriptRuns(`${name}: `).map(({ text, script }) => new TextRun({ text, size, sizeComplexScript: size, font: script ? `Noto Sans ${script}` : undefined })),
          new TextRun({ children: [new d.Tab()], color: "444444" })],
      })] });
      header.push(new Table({
        width: { size: half * 2, type: WidthType.DXA }, columnWidths: [half, half], layout: d.TableLayoutType.FIXED, borders: noBorders,
        margins: { left: 0, right: 0 },
        rows: candidateRows(candidateFields).map(([a, b]) => new TableRow({ children: b ? [field(a!), field(b)] : [field(a!, 2)] })),
      }), new Paragraph({ spacing: { after: 120 } }));
    }
    if (instructions) {
      header.push(para(labels.generalInstructions, { bold: true, keepNext: true }));
      header.push(para(instructions, { spacingAfter: 140, border: { bottom: instructionLine } }));
    }
    const body: Array<InstanceType<typeof Paragraph> | InstanceType<typeof Table>> = [];
    for (const s of model.sections) {
      const heading = [showSectionHeadings ? s.title : "", showSectionMarks ? `(${fmtMarks(s.totalMarks)} ${labels.marks})` : ""].filter(Boolean).join("    ");
      const firstBreaks = !isKey && !!s.items[0]?.pageBreakBefore;
      if (heading) body.push(para(heading, { bold: true, keepNext: true, size: size + 2, spacingAfter: 80, pageBreakBefore: firstBreaks, ...headingStyle }));
      if (s.instructions && !isKey) body.push(para(s.instructions, {
        italic: true, keepNext: true, spacingAfter: 100, border: { bottom: sectionInstructionLine },
        pageBreakBefore: firstBreaks && !heading,
      }));
      for (const [index, it] of s.items.entries()) {
        const breakHere = !isKey && !!it.pageBreakBefore && (index > 0 || (!heading && !(s.instructions && !isKey)));
        const number = formatNumber(it.number, design.numbering);
        const marks = t.showMarks ? `  [${fmtMarks(it.marks)}]` : "";
        const deduction = it.negativeMark ? `  (−${fmtMarks(it.negativeMark)} ${labels.ifWrong})` : "";
        const multi = it.multi && !isKey ? ` (${labels.multipleCorrect})` : "";
        // keepNext chains a question to its options so Word moves them to the next page together.
        const hasMore = keepTogether && ((!isKey && ((it.options?.length ?? 0) > 0 || (it.answerLines ?? 0) > 0)) || (isKey && !!it.answer));
        if (isKey) {
          const numberWidth = 680;
          const marksWidth = t.showMarks ? 960 : 0;
          const colWidths = [numberWidth, pageWidth - numberWidth - marksWidth, ...(t.showMarks ? [marksWidth] : [])];
          const cells = [
            para(number, { bold: true, keepNext: hasMore, spacingAfter: 40 }),
            para(`${it.text}${deduction}`, { keepNext: hasMore, spacingAfter: 40 }),
            ...(t.showMarks ? [para(marks.trim(), { align: AlignmentType.RIGHT, keepNext: hasMore, spacingAfter: 40 })] : []),
          ];
          body.push(new Table({
            width: { size: pageWidth, type: WidthType.DXA }, columnWidths: colWidths, layout: d.TableLayoutType.FIXED,
            borders: noBorders, margins: { left: 0, right: 0 },
            rows: [new TableRow({ children: cells.map((cell, i) => new TableCell({
              width: { size: colWidths[i], type: WidthType.DXA }, children: [cell],
            })) })],
          }));
        } else {
          body.push(para(`${number} ${it.text}${multi}${deduction}`, { keepNext: hasMore, spacingAfter: 40, pageBreakBefore: breakHere, right: marks.trim() || undefined }));
        }
        if (it.options && !isKey) {
          const perRow = optionColumnsFor(it, t.optionLayout);
          if (perRow > 1) {
            const rows: InstanceType<typeof TableRow>[] = [];
            const columns = Array.from({ length: perRow }, (_, k) => k);
            const cellWidth = Math.floor((pageWidth - 400) / perRow);
            for (let i = 0; i < it.options.length; i += perRow) {
              const row = it.options.slice(i, i + perRow);
              rows.push(new TableRow({ cantSplit: keepTogether, children: columns.map((k) => new TableCell({ borders: noBorders, width: { size: cellWidth, type: WidthType.DXA },
                children: [row[k] ? para(`(${row[k].label}) ${row[k].text}`, { keepNext: keepTogether && i + perRow < it.options!.length, spacingAfter: 20 }) : new Paragraph("")] })) }));
            }
            body.push(new Table({ width: { size: cellWidth * perRow, type: WidthType.DXA }, columnWidths: columns.map(() => cellWidth),
              layout: d.TableLayoutType.FIXED, indent: { size: 400, type: WidthType.DXA }, borders: noBorders, margins: { left: 0, right: 100 }, rows }));
          } else {
            it.options.forEach((o, i) => body.push(para(`(${o.label}) ${o.text}`, { indent: 400, keepNext: keepTogether && i < (it.options?.length ?? 0) - 1, spacingAfter: 20 })));
          }
        }
        if (!isKey && it.answerLines && design.answerLineStyle === "box") {
          body.push(new Table({
            width: { size: pageWidth - 400, type: WidthType.DXA }, columnWidths: [pageWidth - 400], indent: { size: 400, type: WidthType.DXA },
            rows: [new TableRow({ height: { value: it.answerLines * pitch, rule: d.HeightRule.EXACT }, cantSplit: true,
              children: [new TableCell({ borders: boxBorders, children: [new Paragraph("")] })] })],
          }));
        } else if (!isKey && it.answerLines) {
          for (let i = 0; i < it.answerLines; i++) body.push(new Paragraph({
            indent: { left: 400 },
            spacing: { line: pitch, lineRule: d.LineRuleType.EXACT },
            tabStops: [{ type: d.TabStopType.RIGHT, position: pageWidth - 80,
              leader: design.answerLineStyle === "dotted" ? d.LeaderType.DOT : d.LeaderType.UNDERSCORE }],
            children: [new TextRun({ children: [new d.Tab()], color: "888888" })],
          }));
        }
        if (!isKey && it.answerSpace) body.push(new Paragraph({ spacing: { before: it.answerSpace * pitch } }));
        if (isKey && it.answer) {
          body.push(para(`${labels.answer}: ${it.answer.text}`, { indent: 680, bold: !!it.answer.labels?.length, keepNext: keepTogether && !!(it.answer.explanation || it.answer.notes) }));
          if (it.answer.explanation) body.push(para(`${labels.explanation}: ${it.answer.explanation}`, { indent: 680, italic: true }));
          if (it.answer.notes) body.push(para(`${labels.note}: ${it.answer.notes}`, { indent: 680, italic: true }));
        }
      }
    }
    if (examinerRows.length) {
      const cols = examinerRows.length + 2;
      const width = Math.floor(pageWidth / cols);
      const cell = (value: string, bold = false) => new TableCell({ borders: boxBorders, width: { size: width, type: WidthType.DXA },
        children: [para(value, { bold, align: AlignmentType.CENTER, spacingAfter: 0, size: size - 2 })] });
      body.push(para(labels.examinerUse, { bold: true, keepNext: true, spacingAfter: 60 }), new Table({
        width: { size: width * cols, type: WidthType.DXA }, columnWidths: Array<number>(cols).fill(width), layout: d.TableLayoutType.FIXED,
        rows: [
          new TableRow({ children: [cell(labels.question, true), ...examinerRows.map((r) => cell(String(r.number), true)), cell(labels.total, true)] }),
          new TableRow({ children: [cell(labels.maximum, true), ...examinerRows.map((r) => cell(fmtMarks(r.marks))), cell(fmtMarks(p.totalMarks))] }),
          new TableRow({ children: [cell(labels.awarded, true), ...examinerRows.map(() => cell("")), cell("")] }),
        ],
      }));
    }
    function pageNumberRuns(): InstanceType<typeof TextRun>[] {
      const parts = `    ${labels.page}`.split(/(\{page\}|\{pages\})/);
      return parts.filter(Boolean).flatMap((part) => part === "{page}" ? [new TextRun({ children: [PageNumber.CURRENT], size: 18 })]
        : part === "{pages}" ? [new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 18 })]
          : scriptRuns(part).map(({ text, script }) => new TextRun({ text, size: 18, sizeComplexScript: 18, font: script ? `Noto Sans ${script}` : undefined })));
    }
    const footerKeyLabel = isKey && multiSet ? `${model.publicId} / ${labels.set} ${model.setCode}` : keyLabel;
    const footerChildren = [
      ...scriptRuns([t.footer, footerKeyLabel].filter(Boolean).join("    "))
        .map(({ text, script }) => new TextRun({ text, size: 18, sizeComplexScript: 18, font: script ? `Noto Sans ${script}` : undefined })),
      ...(t.pageNumbers ? pageNumberRuns() : []),
    ];
    const footerArt = artwork ? new ImageRun({ ...artwork, floating: {
      behindDocument: true, allowOverlap: true, wrap: { type: d.TextWrappingType.NONE },
      horizontalPosition: { relative: d.HorizontalPositionRelativeFrom.PAGE, align: d.HorizontalPositionAlign.CENTER },
      verticalPosition: { relative: d.VerticalPositionRelativeFrom.PAGE, offset: (pageHeight - footerInset - artworkHeight) * 635 },
    } }) : undefined;
    const watermarks = watermarkBuffers.map(({ mark, width, px, data }) => new ImageRun({
      type: "png", data, transformation: { width: px, height: px },
      floating: {
        behindDocument: true, allowOverlap: true, wrap: { type: d.TextWrappingType.NONE },
        horizontalPosition: { relative: d.HorizontalPositionRelativeFrom.PAGE, offset: Math.round(((pageWidth + margin * 2) * mark.x / 100 - width / 2) * 635) },
        verticalPosition: { relative: d.VerticalPositionRelativeFrom.PAGE, offset: Math.round((pageHeight * mark.y / 100 - width / 2) * 635) },
      },
    }));
    return {
      properties: {
        ...(modelIndex > 0 ? { type: d.SectionType.NEXT_PAGE } : {}),
        page: {
          size: { width: pageWidth + margin * 2, height: pageHeight },
          margin: { top: margin, bottom: artwork ? Math.max(1280, margin) : margin, left: margin, right: margin,
            ...(artwork ? { footer: 740 } : {}) },
          ...(pageBorder ? { borders: { pageBorders: { display: d.PageBorderDisplay.ALL_PAGES, offsetFrom: d.PageBorderOffsetFrom.TEXT },
            pageBorderTop: pageBorder, pageBorderBottom: pageBorder, pageBorderLeft: pageBorder, pageBorderRight: pageBorder } } : {}),
        },
      },
      headers: { default: new Header({ children: watermarks.length ? [new Paragraph({ children: watermarks })] : [] }) },
      footers: { default: new Footer({ children: [
        new Paragraph({ alignment: AlignmentType.CENTER, children: footerArt ? [footerArt, ...footerChildren] : footerChildren }),
      ] }) },
      children: [...header, ...body],
    };
  });

  const isKey = first.kind === "answer_key";
  const setSuffix = multiSet ? `All Sets (${models[0]!.setCode}-${models.at(-1)!.setCode})` : `Set ${first.setCode}`;
  const doc = new Document({
    creator: "Question Paper Platform",
    title: `${first.paper.title || first.paper.exam || first.publicId} - ${isKey ? "Answer key" : "Question paper"} - ${setSuffix}`,
    styles: { default: { document: { run: { font: design.fontFamily === "serif" ? "Times New Roman" : "Calibri" } } } },
    sections: docSections,
  });
  return Packer.toBlob(doc);
}

export function exportFileName(model: RenderModel, ext: "docx" | "pdf"): string {
  const exam = safeFileName(model.paper.exam || model.paper.title || model.publicId);
  const subject = model.paper.subject ? `_${safeFileName(model.paper.subject)}` : "";
  return `${exam}${subject}_Set${model.setCode}_${model.kind === "answer_key" ? "AnswerKey" : "QuestionPaper"}.${ext}`;
}

export function exportCombinedFileName(model: RenderModel, kind: "question_paper" | "answer_key", ext: "docx" | "pdf"): string {
  const exam = safeFileName(model.paper.exam || model.paper.title || model.publicId);
  const subject = model.paper.subject ? `_${safeFileName(model.paper.subject)}` : "";
  return `${exam}${subject}_AllSets_${kind === "answer_key" ? "AnswerKey" : "QuestionPaper"}.${ext}`;
}

export async function loadModel(paperId: string, set: string, kind: "question_paper" | "answer_key", versionNo?: number): Promise<RenderModel> {
  if (versionNo !== undefined) {
    return get<RenderModel>(`/papers/${paperId}/versions/${versionNo}/render-model?set=${set}&kind=${kind}`);
  }
  return get<RenderModel>(`/papers/${paperId}/render-model?set=${set}&kind=${kind}`);
}

export async function buildCombinedAllSets(
  paperId: string,
  sets: string[],
  kind: "question_paper" | "answer_key",
  ext: "pdf" | "docx",
  versionNo?: number,
): Promise<{ blob: Blob; name: string }> {
  const [models, pdf] = await Promise.all([
    Promise.all(sets.map((s) => loadModel(paperId, s, kind, versionNo))),
    ext === "pdf" ? import("./pdf") : Promise.resolve(undefined),
  ]);
  const blob = ext === "pdf" ? await pdf!.buildCombinedPdf(models) : await buildCombinedDocx(models);
  return { blob, name: exportCombinedFileName(models[0]!, kind, ext) };
}

export type BundleFormat = "pdf" | "docx" | "both";
export const bundleFolders = { question_paper: "Question Papers", answer_key: "Answer Keys" } as const;

/**
 * All sets and their answer keys as one ZIP built in the browser (EXP-07). The archive has two folders,
 * "Question Papers" and "Answer Keys", each holding one file per set (PDF, DOCX, or both).
 */
export async function buildZip(paperId: string, sets: string[], format: BundleFormat = "docx",
  onProgress?: (done: number, total: number) => void): Promise<{ blob: Blob; name: string }> {
  const [JSZip, pdf] = await Promise.all([
    import("jszip").then((module) => module.default),
    format === "docx" ? Promise.resolve(undefined) : import("./pdf"),
  ]);
  const zip = new JSZip();
  let name = "Papers";
  const extensions = format === "both" ? (["pdf", "docx"] as const) : [format];
  const total = sets.length * 2 * extensions.length;
  let done = 0;
  onProgress?.(0, total);
  for (const s of sets) {
    for (const kind of ["question_paper", "answer_key"] as const) {
      const m = await loadModel(paperId, s, kind);
      name = safeFileName(m.paper.exam || m.paper.title || m.publicId);
      const folder = zip.folder(bundleFolders[kind])!;
      for (const ext of extensions) {
        folder.file(exportFileName(m, ext), ext === "pdf" ? await pdf!.buildPdf(m) : await buildDocx(m));
        onProgress?.(++done, total);
      }
    }
  }
  const suffix = format === "both" ? "" : `_${format.toUpperCase()}`;
  return { blob: await zip.generateAsync({ type: "blob" }), name: `${name}_AllSets${suffix}.zip` };
}
