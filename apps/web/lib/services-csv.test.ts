import { describe, expect, it } from "vitest";
import { csvCell, parseDelimited, parseServiceRows, toCsv } from "./services-csv";

describe("parseServiceRows", () => {
  it("reads CSV with a header in any column order, quoted commas and newlines", () => {
    const csv = 'Category,Service name,Description,Service type\r\ngcid:dentist,Root canal,"Painless, single sitting\nRCT",Custom\ngcid:dentist,Scaling,,custom\r\n';
    expect(parseServiceRows(csv)).toEqual([
      { name: "Root canal", description: "Painless, single sitting\nRCT", type: "free_form", category: "gcid:dentist" },
      { name: "Scaling", description: "", type: "free_form", category: "gcid:dentist" },
    ]);
  });

  it("reads a tab-separated paste from Excel or Google Sheets without a header", () => {
    const paste = "Implants\tTitanium implants\tCustom\tgcid:dentist\n\tWhitening in one visit\tStructured\tjob_type_id:teeth_whitening\n";
    expect(parseServiceRows(paste)).toEqual([
      { name: "Implants", description: "Titanium implants", type: "free_form", category: "gcid:dentist" },
      { name: "", description: "Whitening in one visit", type: "structured", category: "job_type_id:teeth_whitening" },
    ]);
  });

  it("keeps an unknown type as typed so validation can report it", () => {
    expect(parseServiceRows("A,desc,Premium,gcid:x")[0]!.type).toBe("Premium");
  });

  it("handles escaped quotes and a byte order mark, and skips blank lines", () => {
    expect(parseDelimited('﻿a,"say ""hi"""\n\n,\n', ",")).toEqual([["a", 'say "hi"']]);
  });
});

describe("CSV export", () => {
  it("quotes when needed and neutralises spreadsheet formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(toCsv(["Name"], [["x"]])).toBe("Name\r\nx\r\n");
  });

  it("round-trips through the parser", () => {
    const rows = [["Root canal", "Line 1, line 2\n\"quoted\"", "Custom", "gcid:dentist"]];
    const back = parseServiceRows(toCsv(["Service name", "Description", "Service type", "Category"], rows));
    expect(back[0]).toEqual({ name: "Root canal", description: 'Line 1, line 2\n"quoted"', type: "free_form", category: "gcid:dentist" });
  });
});
