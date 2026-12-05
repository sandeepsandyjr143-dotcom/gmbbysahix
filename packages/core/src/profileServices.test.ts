import { describe, expect, it } from "vitest";
import { mergeServiceItems, NORMALISE } from "./profile/fields";
import {
  applyServiceOps,
  draftRowToItem,
  serviceListDiff,
  serviceRows,
  ServiceOpsError,
  validateServiceRows,
  type ServiceDraftRow,
} from "./profile/services";

const price = { currencyCode: "INR", units: "1500" };
const free = (category: string, displayName: string, description?: string, extra: object = {}) => ({
  freeFormServiceItem: { category, label: { displayName, ...(description ? { description } : {}) } },
  ...extra,
});
const structured = (id: string, description?: string, extra: object = {}) => ({
  structuredServiceItem: { serviceTypeId: id, ...(description ? { description } : {}) },
  ...extra,
});

const current = NORMALISE.serviceItems([
  free("categories/gcid:dentist", "Root canal", "Painless RCT", { price }),
  free("categories/gcid:dentist", "Scaling", "Cleaning"),
  structured("job_type_id:teeth_whitening", "Whitening in one visit", { price }),
]) as unknown[];
const keyOf = (name: string) => serviceRows(current).find((r) => r.name === name)!.key;

describe("applyServiceOps keeps every service it is not told to change", () => {
  it("edits one description and keeps the rest byte for byte (price included)", () => {
    const { items, report } = applyServiceOps(current, {
      update: [{ key: keyOf("Scaling"), description: "Ultrasonic scaling and polishing" }],
    });
    const out = items as unknown[];
    expect(out).toHaveLength(3);
    expect(report).toEqual({ updated: [keyOf("Scaling")], removed: [], missing: [] });
    expect(out).toContainEqual(current.find((i) => JSON.stringify(i).includes("Root canal")));
    expect(out).toContainEqual(current.find((i) => JSON.stringify(i).includes("teeth_whitening")));
    expect(serviceRows(out).find((r) => r.name === "Scaling")!.description).toBe("Ultrasonic scaling and polishing");
  });

  it("removes only the named service", () => {
    const { items, report } = applyServiceOps(current, { remove: [keyOf("Root canal")] });
    expect(items).toHaveLength(2);
    expect(report.removed).toEqual([keyOf("Root canal")]);
    expect(serviceRows(items).map((r) => r.name).sort()).toEqual(["Scaling", "job_type_id:teeth_whitening"]);
  });

  it("edits a structured description and keeps its price", () => {
    const key = "structured|job_type_id:teeth_whitening";
    const { items } = applyServiceOps(current, { update: [{ key, description: "Same-day whitening" }] });
    const s = (items as Record<string, unknown>[]).find((i) => i.structuredServiceItem)!;
    expect(s).toEqual(structured("job_type_id:teeth_whitening", "Same-day whitening", { price }));
  });

  it("refuses a structured description over Google's 300-character limit instead of cutting it", () => {
    expect(() =>
      applyServiceOps(current, { update: [{ key: "structured|job_type_id:teeth_whitening", description: "x".repeat(301) }] }),
    ).toThrow(ServiceOpsError);
  });

  it("clears a description with null and reports keys the location lacks", () => {
    const { items, report } = applyServiceOps(current, {
      update: [{ key: keyOf("Scaling"), description: null }],
      remove: ["free|categories/gcid:dentist|implants"],
    });
    expect(serviceRows(items).find((r) => r.name === "Scaling")!.description).toBe("");
    expect(report.missing).toEqual(["free|categories/gcid:dentist|implants"]);
    expect(items).toHaveLength(3);
  });

  it("returns the list unchanged when nothing matches", () => {
    const { items } = applyServiceOps(current, { remove: ["free|categories/gcid:x|nope"] });
    expect(items).toBe(current);
  });

  it("edit, then bulk add: the full list keeps all originals plus the new rows", () => {
    const { items } = applyServiceOps(current, { update: [{ key: keyOf("Root canal"), description: "Single-sitting RCT" }] });
    const added = mergeServiceItems(items, [
      draftRowToItem({ name: "Implants", description: "Titanium implants", type: "free_form", category: "gcid:dentist" }),
      draftRowToItem({ name: "Braces", description: "Metal and ceramic braces", type: "free_form", category: "gcid:dentist" }),
    ]) as unknown[];
    expect(added).toHaveLength(5);
    const d = serviceListDiff(current, added);
    expect(d.added.map((r) => r.name).sort()).toEqual(["Braces", "Implants"]);
    expect(d.changed.map((r) => r.name)).toEqual(["Root canal"]);
    expect(d.removed).toEqual([]);
    expect(d.kept).toHaveLength(2);
    // The untouched price on Root canal survives the description edit.
    expect(serviceRows(added).find((r) => r.name === "Root canal")!.price).toBe("INR 1500.00");
  });
});

describe("validateServiceRows", () => {
  const row = (p: Partial<ServiceDraftRow>): ServiceDraftRow => ({ name: "Scaling", description: "", type: "free_form", category: "gcid:dentist", ...p });

  it("accepts a valid custom and a valid structured row", () => {
    expect(validateServiceRows([row({}), row({ type: "structured", category: "job_type_id:teeth_whitening", name: "" })])).toEqual([]);
  });

  it("needs a name and a Google category id for a custom service", () => {
    const p = validateServiceRows([row({ name: " " }), row({ name: "X", category: "Dentist" })]);
    expect(p.map((x) => [x.row, x.field, x.severity])).toEqual([
      [0, "name", "error"],
      [1, "category", "error"],
    ]);
  });

  it("enforces 300 characters for structured descriptions and only warns past Google's free-form recommendation", () => {
    const p = validateServiceRows([
      row({ type: "structured", category: "job_type_id:a", description: "x".repeat(301) }),
      row({ name: "Long", description: "y".repeat(251) }),
    ]);
    expect(p).toContainEqual(expect.objectContaining({ row: 0, field: "description", severity: "error" }));
    expect(p).toContainEqual(expect.objectContaining({ row: 1, field: "description", severity: "warn" }));
  });

  it("flags the same service twice (Google would silently drop one)", () => {
    const p = validateServiceRows([row({}), row({ name: " scaling ", description: "different" })]);
    expect(p).toEqual([expect.objectContaining({ row: 1, severity: "error" })]);
  });

  it("refuses an invented-looking structured id", () => {
    expect(validateServiceRows([row({ type: "structured", category: "teeth whitening" })])[0]?.field).toBe("category");
  });
});
