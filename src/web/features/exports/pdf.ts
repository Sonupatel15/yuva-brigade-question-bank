import type { Content, ContentText, TDocumentDefinitions, TFontDictionary } from "pdfmake/interfaces";
import kannadaRegular from "@fontsource/noto-sans-kannada/files/noto-sans-kannada-kannada-400-normal.woff?url";
import kannadaBold from "@fontsource/noto-sans-kannada/files/noto-sans-kannada-kannada-700-normal.woff?url";
import devanagariRegular from "@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-400-normal.woff?url";
import devanagariBold from "@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-700-normal.woff?url";
import tamilRegular from "@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-400-normal.woff?url";
import tamilBold from "@fontsource/noto-sans-tamil/files/noto-sans-tamil-tamil-700-normal.woff?url";
import teluguRegular from "@fontsource/noto-sans-telugu/files/noto-sans-telugu-telugu-400-normal.woff?url";
import teluguBold from "@fontsource/noto-sans-telugu/files/noto-sans-telugu-telugu-700-normal.woff?url";
import malayalamRegular from "@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-400-normal.woff?url";
import malayalamBold from "@fontsource/noto-sans-malayalam/files/noto-sans-malayalam-malayalam-700-normal.woff?url";
import bengaliRegular from "@fontsource/noto-sans-bengali/files/noto-sans-bengali-bengali-400-normal.woff?url";
import bengaliBold from "@fontsource/noto-sans-bengali/files/noto-sans-bengali-bengali-700-normal.woff?url";
import arabicRegular from "@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-400-normal.woff?url";
import arabicBold from "@fontsource/noto-sans-arabic/files/noto-sans-arabic-arabic-700-normal.woff?url";
import serifRegular from "@fontsource/noto-serif/files/noto-serif-latin-400-normal.woff?url";
import serifBold from "@fontsource/noto-serif/files/noto-serif-latin-700-normal.woff?url";
import { yuvaLetterhead } from "../../../shared/paper-branding";
import { formatNumber, lineSpacingFactor, marginPoints } from "../../../shared/paper-design";
import { linePitch, pageSizeOf } from "../../../shared/paper-layout";
import type { RenderModel } from "../../lib/types";
import { fmtMarks } from "../../lib/format";
import { scriptRuns, type RegionalScript } from "../../lib/languages";
import { paperDisplay } from "./paperDisplay";
import { watermarkImage } from "./watermarkImage";

const fontUrls: Record<RegionalScript, readonly [string, string]> = {
  Kannada: [kannadaRegular, kannadaBold],
  Devanagari: [devanagariRegular, devanagariBold],
  Tamil: [tamilRegular, tamilBold],
  Telugu: [teluguRegular, teluguBold],
  Malayalam: [malayalamRegular, malayalamBold],
  Bengali: [bengaliRegular, bengaliBold],
  Arabic: [arabicRegular, arabicBold],
};

export async function buildPdf(model: RenderModel): Promise<Blob> {
  const [{ default: pdfMake }, { default: roboto }] = await Promise.all([import("pdfmake/build/pdfmake"), import("pdfmake/build/vfs_fonts")]);
  const fonts: TFontDictionary = {
    Roboto: { normal: "Roboto-Regular.ttf", bold: "Roboto-Medium.ttf", italics: "Roboto-Italic.ttf", bolditalics: "Roboto-MediumItalic.ttf" },
  };
  const text = (value: string, style: Omit<ContentText, "text"> = {}): ContentText => ({
    ...style,
    text: scriptRuns(value).map(({ text, script }) => {
      if (!script) return text;
      if (!fonts[script]) {
        const [normal, bold] = fontUrls[script].map((url) => new URL(url, window.location.origin).href);
        fonts[script] = { normal, bold, italics: normal, bolditalics: bold };
      }
      return { text, font: script };
    }),
  });
  const { template: t, paper: p } = model;
  const isKey = model.kind === "answer_key";
  const size = t.fontSize;
  const scale = (t.logoScale ?? 100) / 100;
  const logoBox = 48 * scale;
  const branded = t.letterhead === "yuva-brigade";
  const { metadata, instructions, candidateFields, keyLabel, design, examinerRows } = paperDisplay(model);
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
  const center: Content[] = [
    ...logos("centre", 1),
    ...(t.institution ? [text(t.institution, { fontSize: size + 4, bold: true, alignment: headerAlign, color: accent })] : []),
    ...[t.address, ...t.headerLines].filter(Boolean).map((line) => text(line, { alignment: headerAlign })),
  ];
  const left = logos("left", 0);
  const right = logos("right", 2);
  const content: Content[] = [
    ...(left.length || right.length ? [{ columns: [left, center, right].map((stack, index) => ({ width: `${widths[index]}%`, stack })) }] : center),
    ...(branded ? [{ canvas: [{ type: "line" as const, x1: 0, y1: 0, x2: contentWidth, y2: 0, lineWidth: 1.5, lineColor: accent }] }] : []),
    ...(p.exam || p.title ? [text(p.exam || p.title, { fontSize: size + 2, bold: true, alignment: headerAlign, margin: [0, 6, 0, 2] })] : []),
  ];
  if (p.exam && p.title && p.title !== p.exam) content.push(text(p.title, { alignment: headerAlign }));
  if (isKey) content.push(text("Answer Key - For Evaluator Use Only", { bold: true, color: "#AA0000", alignment: "center" }));
  metadata.forEach((row) => content.push(text(row.join("    "), { alignment: headerAlign, margin: [0, 0, 0, 3] })));
  if (candidateFields.length && design.candidateStyle === "table") {
    content.push({ table: { widths: [110, "*"], body: candidateFields.map((field) => [text(field, { bold: true }), ""]) },
      layout: { hLineColor: () => "#666666", vLineColor: () => "#666666", paddingTop: () => 5, paddingBottom: () => 5 }, margin: [0, 4, 0, 10] });
  } else if (candidateFields.length) {
    content.push(text(candidateFields.map((field) => `${field}: ____________________`).join("   "), { margin: [0, 0, 0, 8] }));
  }
  if (instructions) {
    content.push(text("General instructions", { bold: true }), text(instructions, { margin: [0, 0, 0, 8] }));
  }
  const pitch = linePitch(size, spacing);
  const answerLine = (dotted: boolean): Content => ({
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
  for (const section of model.sections) {
    const heading = [t.display?.sectionHeadings !== false ? section.title : "", t.display?.maximumMarks !== false ? `(${fmtMarks(section.totalMarks)} marks)` : ""].filter(Boolean).join("    ");
    const firstBreaks = !isKey && !!section.items[0]?.pageBreakBefore;
    if (heading) content.push(sectionHeading(heading, firstBreaks));
    if (!isKey && section.instructions) content.push(text(section.instructions, { italics: true, margin: [0, 0, 0, 4], ...(firstBreaks && !heading ? { pageBreak: "before" as const } : {}) }));
    section.items.forEach((item, index) => {
      // The heading already carries the page break for the first question of the section.
      const breakHere = !isKey && item.pageBreakBefore && (index > 0 || (!heading && !section.instructions));
      const number = formatNumber(item.number, design.numbering);
      const marks = t.showMarks ? `  [${fmtMarks(item.marks)}]` : "";
      const deduction = item.negativeMark ? `  (−${fmtMarks(item.negativeMark)} if wrong)` : "";
      const multi = item.multi && !isKey ? " (more than one option may be correct)" : "";
      if (isKey) {
        content.push({
          columns: [
            { ...text(number, { bold: true }), width: 34 },
            { ...text(`${item.text}${deduction}`), width: "*" },
            ...(t.showMarks ? [{ ...text(marks.trim(), { alignment: "right" }), width: 48 }] : []),
          ],
          margin: [0, 5, 0, 2],
        });
      } else {
        content.push(text(`${number} ${item.text}${multi}${marks}${deduction}`, { margin: [0, 2, 0, 0], ...(breakHere ? { pageBreak: "before" as const } : {}) }));
      }
      if (!isKey && item.options?.length) {
        const options = item.options.map((o) => text(`(${o.label}) ${o.text}`));
        if (t.optionLayout === "grid") {
          for (let i = 0; i < options.length; i += 2) {
            content.push({ columns: options.slice(i, i + 2), columnGap: 10, margin: [20, 0, 0, 2] });
          }
        } else {
          content.push({ stack: options, margin: [20, 0, 0, 2] });
        }
      }
      if (!isKey && item.answerLines) {
        if (design.answerLineStyle === "box") {
          const height = item.answerLines * pitch;
          content.push({ canvas: [{ type: "rect", x: 20, y: 0, w: contentWidth - 20, h: height, lineWidth: 0.6, lineColor: "#888888" }], margin: [0, 6, 0, 0] });
        } else {
          for (let i = 0; i < item.answerLines; i++) content.push(answerLine(design.answerLineStyle === "dotted"));
        }
      }
      if (!isKey && item.answerSpace) content.push({ text: "", margin: [0, item.answerSpace * pitch, 0, 0] });
      if (isKey && item.answer) {
        content.push(text(`Answer: ${item.answer.text}`, { bold: !!item.answer.labels?.length, margin: [34, 0, 0, 0] }));
        if (item.answer.explanation) content.push(text(`Explanation: ${item.answer.explanation}`, { italics: true, margin: [34, 0, 0, 0] }));
        if (item.answer.notes) content.push(text(`Note: ${item.answer.notes}`, { italics: true, margin: [34, 0, 0, 0] }));
      }
    });
  }
  if (examinerRows.length) {
    const cell = (value: string, bold = false) => text(value, { bold, alignment: "center", fontSize: size - 1 });
    content.push({ text: "For examiner use only", bold: true, margin: [0, 16, 0, 4], headlineLevel: 1 }, {
      table: { headerRows: 1, widths: ["auto", ...examinerRows.map(() => "*"), "auto"], body: [
        [cell("Question", true), ...examinerRows.map((r) => cell(String(r.number), true)), cell("Total", true)],
        [cell("Maximum", true), ...examinerRows.map((r) => cell(fmtMarks(r.marks))), cell(fmtMarks(p.totalMarks))],
        [cell("Awarded", true), ...examinerRows.map(() => cell("")), cell("")],
      ] },
    });
  }
  const footer = [t.footer, keyLabel].filter(Boolean).join("    ");
  const footerText = text(footer);
  const artworkHeight = contentWidth * yuvaLetterhead.footerAspect;
  if (t.footerArtwork) images.letterhead = new URL(t.footerArtwork, window.location.origin).href;
  const watermarks = await Promise.all((t.watermarks ?? []).map(async (mark) => {
    const key = `watermark-${mark.slot}`;
    images[key] = await watermarkImage(mark);
    return { ...mark, key };
  }));
  const doc: TDocumentDefinitions = {
    info: { title: p.title || p.exam || model.publicId, creator: "Question Paper Platform" },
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
        absolutePosition: { x: margin, y: pageSize.height - artworkHeight - 14 }, opacity: 0.65,
      }] : []),
      ...watermarks.map((mark) => {
        const width = pageSize.width * mark.size / 100;
        return { image: mark.key, width,
          absolutePosition: { x: pageSize.width * mark.x / 100 - width / 2, y: pageSize.height * mark.y / 100 - width / 2 } };
      }),
    ],
    pageBreakBefore: (node, context) => node.headlineLevel === 1 && context.getFollowingNodesOnPage().length === 0,
    footer: (page, pages) => ({
      text: [...(Array.isArray(footerText.text) ? footerText.text : [footerText.text]), t.pageNumbers ? `${footer ? "    " : ""}Page ${page} of ${pages}` : ""],
      alignment: "center", fontSize: 9, color: "#111111",
      margin: [margin, t.footerArtwork ? 20 : 12, margin, 0],
    }),
  };
  pdfMake.addVirtualFileSystem(roboto);
  pdfMake.setFonts(fonts);
  return pdfMake.createPdf(doc).getBlob();
}
