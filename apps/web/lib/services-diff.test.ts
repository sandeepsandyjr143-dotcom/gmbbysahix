import { describe, expect, it } from "vitest";
import { diffCounts, serviceDiff } from "./services-diff";

const free = (name: string, description?: string) => ({
  freeFormServiceItem: { category: "categories/gcid:dentist", label: { displayName: name, ...(description ? { description } : {}) } },
});

describe("serviceDiff", () => {
  it("shows every service once with its status", () => {
    const lines = serviceDiff(
      [free("Root canal", "RCT"), free("Scaling", "Cleaning"), free("Fillings")],
      [free("Root canal", "RCT"), free("Scaling", "Ultrasonic"), free("Implants", "Titanium")],
    );
    expect(lines.map((l) => [l.name, l.status])).toEqual([
      ["Fillings", "removed"],
      ["Implants", "added"],
      ["Root canal", "kept"],
      ["Scaling", "changed"],
    ]);
    expect(diffCounts(lines)).toEqual({ added: 1, removed: 1, changed: 1, kept: 1 });
    expect(lines.find((l) => l.name === "Scaling")).toMatchObject({ before: "Cleaning", after: "Ultrasonic" });
  });

  it("treats a missing list as empty", () => {
    expect(diffCounts(serviceDiff(null, [free("A")]))).toEqual({ added: 1, removed: 0, changed: 0, kept: 0 });
  });
});
