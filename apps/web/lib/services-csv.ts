// Client-safe: CSV / spreadsheet-paste parsing for the bulk services editor. No core imports.

export type CsvServiceRow = { name: string; description: string; type: "free_form" | "structured"; category: string };

/** RFC 4180 parsing with a chosen delimiter: quoted fields, "" escapes, delimiters and newlines inside quotes. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  // Strip a UTF-8 byte order mark (Excel adds one to CSV exports).
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

/** Tab when the text has tabs (a paste from Excel or Google Sheets), else comma. */
export const detectDelimiter = (text: string) => (text.includes("\t") ? "\t" : ",");

/** "Custom", "free-form", "free_form" -> free_form; "Structured" -> structured; anything else as typed (validation reports it). */
export function normaliseType(raw: string): CsvServiceRow["type"] | string {
  const t = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (t === "" || t === "custom" || t === "free_form" || t === "freeform") return "free_form";
  if (t === "structured") return "structured";
  return raw.trim();
}

const HEADER: Record<string, keyof CsvServiceRow> = {
  "service name": "name",
  name: "name",
  service: "name",
  description: "description",
  "individual description": "description",
  "service description": "description",
  "service type": "type",
  type: "type",
  category: "category",
  "service category": "category",
  "category id": "category",
  "service type id": "category",
};

/**
 * Rows for the editor from CSV text or a spreadsheet paste. Columns: Service name, Description, Service type,
 * Category. A first row whose cells are known header names maps columns by name (in any order); otherwise
 * the order above is assumed.
 */
export function parseServiceRows(text: string): CsvServiceRow[] {
  const table = parseDelimited(text, detectDelimiter(text));
  if (table.length === 0) return [];
  const first = table[0]!.map((c) => c.trim().toLowerCase());
  const named = first.filter((c) => HEADER[c]).length >= 2;
  const order: (keyof CsvServiceRow | null)[] = named
    ? first.map((c) => HEADER[c] ?? null)
    : ["name", "description", "type", "category"];
  return (named ? table.slice(1) : table).map((cells) => {
    const r: Record<string, string> = { name: "", description: "", type: "", category: "" };
    order.forEach((k, i) => {
      if (k) r[k] = (cells[i] ?? "").trim();
    });
    return { name: r.name!, description: r.description!, type: normaliseType(r.type!) as CsvServiceRow["type"], category: r.category! };
  });
}

/** One CSV cell, quoted when needed. A leading =, +, - or @ is prefixed with ' so spreadsheets never run it as a formula. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: string[], rows: (string | number | null | undefined)[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export const typeLabel = (t: string) => (t === "structured" ? "Structured" : "Custom");
