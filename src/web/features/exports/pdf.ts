import type { Content, TDocumentDefinitions, TFontDictionary } from "pdfmake/interfaces";
import serifRegular from "@fontsource/noto-serif/files/noto-serif-latin-400-normal.woff?url";
import serifBold from "@fontsource/noto-serif/files/noto-serif-latin-700-normal.woff?url";
import { yuvaLetterhead } from "../../../shared/paper-branding";
import { formatNumber, lineSpacingFactor, marginPoints } from "../../../shared/paper-design";
import { linePitch, pageSizeOf } from "../../../shared/paper-layout";
import type { RenderModel } from "../../lib/types";
import { fmtMarks } from "../../lib/format";
import { candidateRows, optionColumnsFor, paperDisplay } from "./paperDisplay";
import { scriptText } from "./pdfText";
import { watermarkImage } from "./watermarkImage";

export async function buildPdf(model: RenderModel): Promise<Blob> {
  return buildCombinedPdf([model]);
}

/** Builds a single PDF containing one or more sets (each subsequent set starts on a new page). */
export async function buildCombinedPdf(models: RenderModel[]): Promise<Blob> {
  if (!models.length) throw new Error("At least one set is required to build a PDF.");
  const [{ default: pdfMake }, { default: roboto }] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const fonts: TFontDictionary = {
    Roboto: { normal: "Roboto-Regular.ttf", bold: "Roboto-Medium.ttf", italics: "Roboto-Italic.ttf", bolditalics: "Roboto-MediumItalic.ttf" },
  };
  const text = scriptText(fonts);
  const first = models[0]!;
  const { template: t, paper: p } = first;
  const size = t.fontSize;
  const scale = (t.logoScale ?? 100) / 100;
  const logoBox = 48 * scale;
  const branded = t.letterhead === "yuva-brigade";
  const firstDisplay = paperDisplay(first);
  const { design, pageLabel } = firstDisplay;
  const sheet = pageSizeOf(t.pageSize);
  const margin = marginPoints(design.margins);
  const spacing = lineSpacingFactor(design.lineSpacing);
  const accent = design.accentColor;
  const headerAlign = design.headerAlign === "left" ? "left" as const : "center" as const;
  const contentWidth = sheet.width - margin * 2;
  if (design.fontFamily === "serif") {
    const [normal, bold] = [serifRegular, serifBold].map((url) => new URL(url, window.location.origin).href);
    fonts.NotoSerif = { normal, bold, italics: normal, bolditalics: bold };
  }
  const widths = branded ? yuvaLetterhead.columns : [20, 60, 20];
  const images: Record<string, string> = {};
  const logos = (position: string, column: number): Content[] => t.logos.flatMap((logo, i) => {
    if (logo.position !== position) return [];
    const key = `logo${i}`;
    images[key] = new URL(logo.url, window.location.origin).href;
    const width = branded ? contentWidth * widths[column] / 100 * Math.min(1, yuvaLetterhead.logoWidth * scale) : logoBox;
    return [{ image: key, fit: [width, logoBox],
      alignment: branded && position !== "centre" ? (position === "left" ? "left" : "right") : "center", margin: [0, 0, 0, 4] }];
  });
  const pitch = linePitch(size, spacing);
  const answerLine = (dotted: boolean, headlineLevel?: number): Content => ({
    headlineLevel,
    canvas: [{ type: "line", x1: 20, x2: contentWidth, y1: 0, y2: 0, lineWidth: 0.5, lineColor: "#888888", ...(dotted ? { dash: { length: 1.5, space: 2.5 } } : {}) }],
    margin: [0, pitch - 0.5, 0, 0],
  });
  const sectionHeading = (label: string, breakBefore: boolean): Content => {
    const base = text(label, { bold: true, fontSize: size + 1, color: design.sectionStyle === "band" ? "#ffffff" : accent });
    const breaking = breakBefore ? { pageBreak: "before" as const } : { headlineLevel: 1 };
    if (design.sectionStyle === "band" || design.sectionStyle === "boxed") {
      return { ...breaking, table: { widths: ["*"], body: [[{ ...base, fillColor: design.sectionStyle === "band" ? accent : undefined }]] },
        layout: { hLineColor: () => accent, vLineColor: () => accent, hLineWidth: () => design.sectionStyle === "band" ? 0 : 1,
          vLineWidth: () => design.sectionStyle === "band" ? 0 : 1, paddingTop: () => 3, paddingBottom: () => 3 }, margin: [0, 8, 0, 4] };
    }
    if (design.sectionStyle === "underline") {
      return { ...breaking, stack: [base, { canvas: [{ type: "line", x1: 0, x2: contentWidth, y1: 2, y2: 2, lineWidth: 0.75, lineColor: accent }] }], margin: [0, 8, 0, 4] };
    }
    return { ...base, ...breaking, margin: [0, 8, 0, 4] };
  };
  const usableHeight = sheet.height - margin * 2;
  const content: Content[] = [];
  const multiSet = models.length > 1;

  for (const [modelIndex, model] of models.entries()) {
    const isKey = model.kind === "answer_key";
    const { metadata, instructions, candidateFields, examinerRows, labels, keepTogether, showSectionHeadings, showSectionMarks } = paperDisplay(model);
    const center: Content[] = [
      ...logos("centre", 1),
      ...(t.institution ? [text(t.institution, { fontSize: size + 4, bold: true, alignment: headerAlign, color: accent })] : []),
      ...[t.address, ...t.headerLines].filter(Boolean).map((line) => text(line, { alignment: headerAlign })),
    ];
    const left = logos("left", 0);
    const right = logos("right", 2);
    const setHeader: Content[] = [
      ...(left.length || right.length ? [{ columns: [left, center, right].map((stack, index) => ({ width: `${widths[index]}%`, stack })) }] : center),
      ...(branded ? [{ canvas: [{ type: "line" as const, x1: 0, y1: 0, x2: contentWidth, y2: 0, lineWidth: 1.5, lineColor: accent }] }] : []),
      ...(model.paper.exam || model.paper.title ? [text(model.paper.exam || model.paper.title, { fontSize: size + 2, bold: true, alignment: headerAlign, margin: [0, 6, 0, 2] })] : []),
    ];
    if (modelIndex > 0) {
      if (setHeader.length) content.push({ stack: setHeader, pageBreak: "before" });
      else content.push({ text: "", pageBreak: "before" });
    } else {
      content.push(...setHeader);
    }
    if (model.paper.exam && model.paper.title && model.paper.title !== model.paper.exam) content.push(text(model.paper.title, { alignment: headerAlign }));
    if (isKey) {
      const banner = multiSet ? `${labels.answerKey} (${labels.set} ${model.setCode})` : labels.answerKey;
      content.push(text(banner, { bold: true, color: "#AA0000", alignment: "center" }));
    } else if (multiSet && !metadata.some((row) => row.some((entry) => entry.includes(`${labels.set} ${model.setCode}`)))) {
      content.push(text(`${labels.set} ${model.setCode}`, { bold: true, alignment: headerAlign, margin: [0, 0, 0, 3] }));
    }
    metadata.forEach((row) => content.push(text(row.join("    "), { alignment: headerAlign, margin: [0, 0, 0, 3] })));
    if (candidateFields.length && design.candidateStyle === "table") {
      content.push({ table: { widths: [110, "*"], body: candidateFields.map((field) => [text(field, { bold: true }), ""]) },
        layout: { hLineColor: () => "#666666", vLineColor: () => "#666666", paddingTop: () => 5, paddingBottom: () => 5 }, margin: [0, 4, 0, 10] });
    } else if (candidateFields.length) {
      // Label, then a ruled blank running to the end of its half of the line.
      const noBorder: [boolean, boolean, boolean, boolean] = [false, false, false, false];
      const blank = { text: "", border: [false, false, false, true] as [boolean, boolean, boolean, boolean] };
      const empty = { text: "", border: noBorder };
      const label = (field: string) => ({ ...text(`${field}:`), border: noBorder });
      content.push({
        table: { widths: ["auto", "*", "auto", "*"], body: candidateRows(candidateFields).map(([a, b]) =>
          [label(a!), blank, ...(b ? [label(b), blank] : [empty, empty])]) },
        layout: { hLineColor: () => "#444444", hLineWidth: () => 0.6, paddingLeft: (i) => i === 2 ? 14 : 2, paddingRight: () => 2, paddingTop: () => 5, paddingBottom: () => 1 },
        margin: [0, 0, 0, 8],
      });
    }
    if (instructions) {
      content.push(
        text(labels.generalInstructions, { bold: true }),
        text(instructions, { margin: [0, 0, 0, 4] }),
        { canvas: [{ type: "line", x1: 0, y1: 0, x2: contentWidth, y2: 0, lineWidth: 0.6, lineColor: "#888888" }], margin: [0, 2, 0, 8] },
      );
    }
    for (const section of model.sections) {
      // Per-sheet answer space is sized on the server to stop above the artwork; continuous lines are guarded here.
      const guardArtwork = !!t.footerArtwork && !section.items.some((item) => item.pageBreakBefore);
      const heading = [showSectionHeadings ? section.title : "", showSectionMarks ? `(${fmtMarks(section.totalMarks)} ${labels.marks})` : ""].filter(Boolean).join("    ");
      const firstBreaks = !isKey && !!section.items[0]?.pageBreakBefore;
      if (heading) content.push(sectionHeading(heading, firstBreaks));
      if (!isKey && section.instructions) {
        content.push(
          text(section.instructions, { italics: true, margin: [0, 0, 0, 3], ...(firstBreaks && !heading ? { pageBreak: "before" as const } : {}) }),
          { canvas: [{ type: "line", x1: 0, y1: 0, x2: contentWidth, y2: 0, lineWidth: 0.5, lineColor: "#999999" }], margin: [0, 1, 0, 6] },
        );
      }
      section.items.forEach((item, index) => {
        // The heading already carries the page break for the first question of the section.
        const breakHere = !isKey && item.pageBreakBefore && (index > 0 || (!heading && !section.instructions));
        const number = formatNumber(item.number, design.numbering);
        const marks = t.showMarks ? `  [${fmtMarks(item.marks)}]` : "";
        const deduction = item.negativeMark ? `  (−${fmtMarks(item.negativeMark)} ${labels.ifWrong})` : "";
        const multi = item.multi && !isKey ? ` (${labels.multipleCorrect})` : "";
        // "block" stays on one page when questions are kept together; "rest" (long answer space) may flow on.
        const block: Content[] = [];
        const rest: Content[] = [];
        if (isKey) {
          block.push({
            columns: [
              { ...text(number, { bold: true }), width: 34 },
              { ...text(`${item.text}${deduction}`), width: "*" },
              ...(t.showMarks ? [{ ...text(marks.trim(), { alignment: "right" }), width: 48 }] : []),
            ],
            margin: [0, 5, 0, 2],
          });
        } else {
          block.push(text(`${number} ${item.text}${multi}${marks}${deduction}`, { margin: [0, 2, 0, 0] }));
        }
        if (!isKey && item.options?.length) {
          const options = item.options.map((o) => ({
            columns: [{ ...text(`(${o.label})`), width: "auto" as const }, { ...text(o.text), width: "*" as const }], columnGap: 4,
          }));
          const perRow = optionColumnsFor(item, t.optionLayout);
          if (perRow > 1) {
            for (let i = 0; i < options.length; i += perRow) {
              const row: Content[] = options.slice(i, i + perRow);
              while (row.length < perRow) row.push({ text: "" });
              block.push({ columns: row, columnGap: 10, margin: [20, 0, 0, 2] });
            }
          } else {
            block.push({ stack: options, margin: [20, 0, 0, 2] });
          }
        }
        if (!isKey && item.answerLines) {
          if (design.answerLineStyle === "box") {
            const height = item.answerLines * pitch;
            const box: Content = { canvas: [{ type: "rect", x: 20, y: 0, w: contentWidth - 20, h: height, lineWidth: 0.6, lineColor: "#888888" }], margin: [0, 6, 0, 0] };
            // A box taller than most of a page cannot travel with its question.
            (height < usableHeight * 0.6 ? block : rest).push(box);
          } else {
            for (let i = 0; i < item.answerLines; i++) {
              // Continuous layout: lines that would reach the footer artwork move to the next page (see pageBreakBefore).
              // The first two lines travel with the question (unbreakable), so only the rest are guarded.
              if (i < 2) block.push(answerLine(design.answerLineStyle === "dotted"));
              else rest.push(answerLine(design.answerLineStyle === "dotted", guardArtwork ? 2 : undefined));
            }
          }
        }
        if (!isKey && item.answerSpace) rest.push({ text: "", margin: [0, item.answerSpace * pitch, 0, 0] });
        if (isKey && item.answer) {
          block.push(text(`${labels.answer}: ${item.answer.text}`, { bold: !!item.answer.labels?.length, margin: [34, 0, 0, 0] }));
          if (item.answer.explanation) block.push(text(`${labels.explanation}: ${item.answer.explanation}`, { italics: true, margin: [34, 0, 0, 0] }));
          if (item.answer.notes) block.push(text(`${labels.note}: ${item.answer.notes}`, { italics: true, margin: [34, 0, 0, 0] }));
        }
        const pageBreak = breakHere ? { pageBreak: "before" as const } : {};
        if (keepTogether) content.push({ stack: block, unbreakable: true, ...pageBreak });
        else content.push({ stack: block, ...pageBreak });
        content.push(...rest);
      });
    }
    if (examinerRows.length) {
      const cell = (value: string, bold = false) => text(value, { bold, alignment: "center", fontSize: size - 1 });
      content.push(text(labels.examinerUse, { bold: true, margin: [0, 16, 0, 4], headlineLevel: 1 }), {
        table: { headerRows: 1, widths: ["auto", ...examinerRows.map(() => "*"), "auto"], body: [
          [cell(labels.question, true), ...examinerRows.map((r) => cell(String(r.number), true)), cell(labels.total, true)],
          [cell(labels.maximum, true), ...examinerRows.map((r) => cell(fmtMarks(r.marks))), cell(fmtMarks(model.paper.totalMarks))],
          [cell(labels.awarded, true), ...examinerRows.map(() => cell("")), cell("")],
        ] },
      });
    }
  }
  const combinedKeyLabel = multiSet && first.kind === "answer_key"
    ? `${first.publicId} / ${firstDisplay.labels.set} ${models[0]!.setCode}-${models.at(-1)!.setCode}`
    : firstDisplay.keyLabel;
  const footer = [t.footer, combinedKeyLabel].filter(Boolean).join("    ");
  // Build the footer once up front so any regional-script font it needs is registered before rendering.
  const footerFor = (page: number, pages: number) => text([footer, t.pageNumbers ? pageLabel(page, pages) : ""].filter(Boolean).join("    "));
  footerFor(0, 0);
  const artworkHeight = contentWidth * yuvaLetterhead.footerAspect;
  /** Distance from the top of the page to the top of the footer artwork. */
  const artworkTop = sheet.height - artworkHeight - yuvaLetterhead.footerInset;
  if (t.footerArtwork) images.letterhead = new URL(t.footerArtwork, window.location.origin).href;
  const watermarks = await Promise.all((t.watermarks ?? []).map(async (mark) => {
    const key = `watermark-${mark.slot}`;
    images[key] = await watermarkImage(mark);
    return { ...mark, key };
  }));
  const doc: TDocumentDefinitions = {
    info: { title: p.title || p.exam || first.publicId, creator: "Question Paper Platform" },
    pageSize: sheet.pdf,
    pageMargins: [margin, margin, margin, t.footerArtwork ? Math.max(64, margin) : margin],
    defaultStyle: { font: design.fontFamily === "serif" ? "NotoSerif" : "Roboto", fontSize: size, lineHeight: spacing },
    content,
    images,
    background: (_page, pageSize) => [
      ...(design.pageBorder !== "none" ? [{ canvas: [
        { type: "rect" as const, x: margin / 2, y: margin / 2, w: pageSize.width - margin, h: pageSize.height - margin, lineWidth: 1, lineColor: accent },
        ...(design.pageBorder === "double" ? [{ type: "rect" as const, x: margin / 2 + 3, y: margin / 2 + 3, w: pageSize.width - margin - 6, h: pageSize.height - margin - 6, lineWidth: 0.5, lineColor: accent }] : []),
      ] }] : []),
      ...(t.footerArtwork ? [{
        image: "letterhead", cover: { width: contentWidth, height: artworkHeight },
        absolutePosition: { x: margin, y: pageSize.height - artworkHeight - yuvaLetterhead.footerInset }, opacity: 0.65,
      }] : []),
      ...watermarks.map((mark) => {
        const width = pageSize.width * mark.size / 100;
        return { image: mark.key, width,
          absolutePosition: { x: pageSize.width * mark.x / 100 - width / 2, y: pageSize.height * mark.y / 100 - width / 2 } };
      }),
    ],
    pageBreakBefore: (node, context) => (node.headlineLevel === 1 && context.getFollowingNodesOnPage().length === 0)
      || (node.headlineLevel === 2 && node.startPosition.top + pitch > artworkTop),
    footer: (page, pages) => ({
      ...footerFor(page, pages),
      alignment: "center", fontSize: 9, color: "#111111",
      margin: [margin, t.footerArtwork ? 20 : 12, margin, 0],
    }),
  };
  pdfMake.addVirtualFileSystem(roboto);
  pdfMake.setFonts(fonts);
  return pdfMake.createPdf(doc).getBlob();
}
