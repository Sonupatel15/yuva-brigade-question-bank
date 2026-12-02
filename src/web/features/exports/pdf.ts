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
import { yuvaLetterhead } from "../../../shared/paper-branding";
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
  const { metadata, instructions, candidateFields, keyLabel } = paperDisplay(model);
  const contentWidth = (t.pageSize === "Letter" ? 612 : 595.28) - 100;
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
    ...(t.institution ? [text(t.institution, { fontSize: size + 4, bold: true, alignment: "center" })] : []),
    ...[t.address, ...t.headerLines].filter(Boolean).map((line) => text(line, { alignment: "center" })),
  ];
  const left = logos("left", 0);
  const right = logos("right", 2);
  const content: Content[] = [
    ...(left.length || right.length ? [{ columns: [left, center, right].map((stack, index) => ({ width: `${widths[index]}%`, stack })) }] : center),
    ...(branded ? [{ canvas: [{ type: "line" as const, x1: 0, y1: 0, x2: contentWidth, y2: 0, lineWidth: 1.5 }] }] : []),
    ...(p.exam || p.title ? [text(p.exam || p.title, { fontSize: size + 2, bold: true, alignment: "center", margin: [0, 6, 0, 2] })] : []),
  ];
  if (p.exam && p.title && p.title !== p.exam) content.push(text(p.title, { alignment: "center" }));
  if (isKey) content.push(text("Answer Key - For Evaluator Use Only", { bold: true, color: "#AA0000", alignment: "center" }));
  metadata.forEach((row) => content.push(text(row.join("    "), { alignment: "center", margin: [0, 0, 0, 3] })));
  if (candidateFields.length) content.push(text(candidateFields.map((field) => `${field}: ____________________`).join("   "), { margin: [0, 0, 0, 8] }));
  if (instructions) {
    content.push(text("General instructions", { bold: true }), text(instructions, { margin: [0, 0, 0, 8] }));
  }
  for (const section of model.sections) {
    const heading = [t.display?.sectionHeadings !== false ? section.title : "", t.display?.maximumMarks !== false ? `(${fmtMarks(section.totalMarks)} marks)` : ""].filter(Boolean).join("    ");
    if (heading) content.push(text(heading, { bold: true, fontSize: size + 1, headlineLevel: 1 }));
    if (!isKey && section.instructions) content.push(text(section.instructions, { italics: true, margin: [0, 0, 0, 4] }));
    for (const item of section.items) {
      const marks = t.showMarks ? `  [${fmtMarks(item.marks)}]` : "";
      const deduction = item.negativeMark ? `  (−${fmtMarks(item.negativeMark)} if wrong)` : "";
      const multi = item.multi && !isKey ? " (more than one option may be correct)" : "";
      if (isKey) {
        content.push({
          columns: [
            { ...text(`${item.number}.`, { bold: true }), width: 34 },
            { ...text(`${item.text}${deduction}`), width: "*" },
            ...(t.showMarks ? [{ ...text(marks.trim(), { alignment: "right" }), width: 48 }] : []),
          ],
          margin: [0, 5, 0, 2],
        });
      } else {
        content.push(text(`${item.number}. ${item.text}${multi}${marks}${deduction}`, { margin: [0, 2, 0, 0] }));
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
        for (let i = 0; i < item.answerLines; i++) {
          content.push({ canvas: [{ type: "line", x1: 20, x2: contentWidth, y1: 0, y2: 0, lineWidth: 0.5, lineColor: "#888888" }], margin: [0, 18, 0, 0] });
        }
      }
      if (isKey && item.answer) {
        content.push(text(`Answer: ${item.answer.text}`, { bold: !!item.answer.labels?.length, margin: [34, 0, 0, 0] }));
        if (item.answer.explanation) content.push(text(`Explanation: ${item.answer.explanation}`, { italics: true, margin: [34, 0, 0, 0] }));
        if (item.answer.notes) content.push(text(`Note: ${item.answer.notes}`, { italics: true, margin: [34, 0, 0, 0] }));
      }
    }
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
    pageSize: t.pageSize === "Letter" ? "LETTER" : "A4",
    pageMargins: [50, 50, 50, t.footerArtwork ? 64 : 50],
    defaultStyle: { font: "Roboto", fontSize: size },
    content,
    images,
    background: (_page, pageSize) => [
      ...(t.footerArtwork ? [{
        image: "letterhead", cover: { width: contentWidth, height: artworkHeight },
        absolutePosition: { x: 50, y: pageSize.height - artworkHeight - 14 }, opacity: 0.65,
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
      margin: [50, t.footerArtwork ? 20 : 12, 50, 0],
    }),
  };
  pdfMake.addVirtualFileSystem(roboto);
  pdfMake.setFonts(fonts);
  return pdfMake.createPdf(doc).getBlob();
}
