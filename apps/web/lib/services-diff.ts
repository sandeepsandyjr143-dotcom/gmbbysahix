// Client-safe before/after view of one location's service list, from profile.preview's serviceItems change.
import { serviceKey } from "@opengmb/core/service-rows";

type Item = Record<string, unknown>;
export type DiffLine = { key: string; name: string; type: "free_form" | "structured"; before: string | null; after: string | null; status: "added" | "removed" | "changed" | "kept" };

function describe(i: Item): { name: string; type: DiffLine["type"]; description: string } {
  const f = i.freeFormServiceItem as { label: { displayName: string; description?: string } } | undefined;
  const s = i.structuredServiceItem as { serviceTypeId: string; description?: string } | undefined;
  return f
    ? { name: f.label.displayName, type: "free_form", description: f.label.description ?? "" }
    : { name: s?.serviceTypeId ?? "", type: "structured", description: s?.description ?? "" };
}

const list = (v: unknown): Item[] => (Array.isArray(v) ? (v as Item[]) : []);

/** Every service of the location once: added, removed, changed (description) or kept, in name order. */
export function serviceDiff(before: unknown, after: unknown): DiffLine[] {
  const b = new Map(list(before).map((i) => [serviceKey(i), i]));
  const a = new Map(list(after).map((i) => [serviceKey(i), i]));
  const out: DiffLine[] = [];
  for (const key of new Set([...b.keys(), ...a.keys()])) {
    const was = b.get(key);
    const now = a.get(key);
    const d = describe((now ?? was)!);
    const before = was ? describe(was).description : null;
    const after = now ? describe(now).description : null;
    const status = !was ? "added" : !now ? "removed" : before !== after ? "changed" : "kept";
    out.push({ key, name: d.name, type: d.type, before, after, status });
  }
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

export function diffCounts(lines: DiffLine[]) {
  return {
    added: lines.filter((l) => l.status === "added").length,
    removed: lines.filter((l) => l.status === "removed").length,
    changed: lines.filter((l) => l.status === "changed").length,
    kept: lines.filter((l) => l.status === "kept").length,
  };
}
