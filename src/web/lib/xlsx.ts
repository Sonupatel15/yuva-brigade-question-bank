// Minimal .xlsx reader and writer built on JSZip and the browser's XML parser. The import
// workbook is read entirely in the browser and only rows are sent to the API (spec 7.3, IMP-02).
// Formulas are never evaluated: cached values are read as text (spec 21).
import JSZip from "jszip";

export type SheetRows = string[][];

function children(el: Element | Document, name: string): Element[] {
  return Array.from(el.getElementsByTagNameNS("*", name));
}

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64);
  return n - 1;
}

function textOf(el: Element): string {
  return children(el, "t")
    .map((t) => t.textContent ?? "")
    .join("");
}

function numberText(v: string): string {
  if (!/^-?\d+(\.\d+)?(E[-+]?\d+)?$/i.test(v)) return v;
  const n = Number(v);
  if (!Number.isFinite(n)) return v;
  // Remove binary float noise such as 0.30000000000000004 while keeping real decimals.
  return String(Number(n.toPrecision(12)));
}

export async function readXlsx(data: ArrayBuffer, maxRows = 5001): Promise<Record<string, SheetRows>> {
  const zip = await JSZip.loadAsync(data);
  const parser = new DOMParser();
  const xml = async (path: string): Promise<Document | null> => {
    const f = zip.file(path);
    return f ? parser.parseFromString(await f.async("string"), "application/xml") : null;
  };
  const wb = await xml("xl/workbook.xml");
  if (!wb) throw new Error("This is not a valid .xlsx workbook");
  const rels = await xml("xl/_rels/workbook.xml.rels");
  const targets = new Map<string, string>();
  for (const r of rels ? children(rels, "Relationship") : []) {
    const t = r.getAttribute("Target") ?? "";
    targets.set(r.getAttribute("Id") ?? "", t.startsWith("/") ? t.slice(1) : `xl/${t}`);
  }
  const ssDoc = await xml("xl/sharedStrings.xml");
  const shared = ssDoc ? children(ssDoc, "si").map(textOf) : [];
  const out: Record<string, SheetRows> = {};
  for (const s of children(wb, "sheet")) {
    const name = s.getAttribute("name") ?? "";
    const rid = s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") ?? s.getAttribute("r:id") ?? "";
    const path = targets.get(rid);
    if (!path) continue;
    const doc = await xml(path);
    if (!doc) continue;
    const rows: SheetRows = [];
    for (const row of children(doc, "row")) {
      const r = Number(row.getAttribute("r") ?? rows.length + 1) - 1;
      if (r >= maxRows) break;
      const cells: string[] = [];
      for (const c of children(row, "c")) {
        const ref = c.getAttribute("r");
        const idx = ref ? colIndex(ref) : cells.length;
        const t = c.getAttribute("t");
        const v = children(c, "v")[0]?.textContent ?? "";
        let val = "";
        if (t === "s") val = shared[Number(v)] ?? "";
        else if (t === "inlineStr") val = textOf(c);
        else if (t === "b") val = v === "1" ? "TRUE" : "FALSE";
        else if (t === "str" || t === "e") val = v;
        else val = numberText(v);
        cells[idx] = val;
      }
      rows[r] = Array.from(cells, (x) => x ?? "");
    }
    out[name] = Array.from(rows, (x) => x ?? []);
  }
  return out;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export type Cell = string | number | null | undefined;

/** Writes a workbook with a bold first row in each sheet. */
export async function writeXlsx(sheets: Array<{ name: string; rows: Cell[][] }>): Promise<Blob> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
      .map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`)
      .join("")}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map((s, i) => `<sheet name="${esc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
      .join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf/><xf fontId="1" applyFont="1"/><xf applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs></styleSheet>`,
  );
  sheets.forEach((s, si) => {
    const rows = s.rows
      .map((row, ri) => {
        const cells = row
          .map((v, ci) => {
            if (v === null || v === undefined || v === "") return "";
            const ref = `${colName(ci)}${ri + 1}`;
            const style = ri === 0 ? ' s="1"' : ' s="2"';
            if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
            return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
          })
          .join("");
        return `<row r="${ri + 1}">${cells}</row>`;
      })
      .join("");
    const widths = (s.rows[0] ?? []).map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === 1 ? 50 : 18}" customWidth="1"/>`).join("");
    zip.file(
      `xl/worksheets/sheet${si + 1}.xml`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${widths ? `<cols>${widths}</cols>` : ""}<sheetData>${rows}</sheetData></worksheet>`,
    );
  });
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** RFC 4180 CSV parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): SheetRows {
  const rows: SheetRows = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closedQuote = false;
  const invalidQuotes = () => new Error(`CSV row ${rows.length + 1} has invalid quotes. Wrap cells containing commas in double quotes and double any quotes inside a quoted cell.`);
  const t = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (quoted) {
      if (ch === '"' && t[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
        closedQuote = true;
      } else field += ch;
    } else if (ch === '"') {
      if (field || closedQuote) throw invalidQuotes();
      quoted = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
      closedQuote = false;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && t[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      closedQuote = false;
    } else {
      if (closedQuote) throw invalidQuotes();
      field += ch;
    }
  }
  if (quoted) throw invalidQuotes();
  if (field !== "" || closedQuote || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
