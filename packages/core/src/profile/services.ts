import { z } from "zod";
import { PROFILE_LIMITS } from "../config/profile-limits";
import { NORMALISE } from "./fields";
import { serviceKey, type ServiceRow } from "./service-rows";

export * from "./service-rows";

/**
 * Service list edits for the bulk services editor.
 *
 * Google's locations.patch with updateMask=serviceItems REPLACES the whole list (a repeated field under a
 * field mask). So an edit is never "send these rows": it is "read the location's current list, change
 * only the named items, keep every other item exactly as it is (description, price, language), and send
 * the result". Every function here is pure and works on the normalised list (NORMALISE.serviceItems).
 *
 * An item is named by its key (`serviceKey`): `free|<category>|<lower-cased name>` for a free-form item,
 * `structured|<serviceTypeId>` for a structured one.
 */

type Item = Record<string, unknown>;
type Free = { category: string; label: { displayName: string; description?: string; languageCode?: string } };
type Structured = { serviceTypeId: string; description?: string };

export const serviceOpsInput = z
  .object({
    /** Change the description of existing items (null or "" clears it). Price, name and category stay. */
    update: z
      .array(z.object({ key: z.string().min(1).max(800), description: z.string().max(PROFILE_LIMITS.serviceDescriptionMaxChars.limit).nullable() }))
      .max(300)
      .optional(),
    /** Remove these existing items. */
    remove: z.array(z.string().min(1).max(800)).max(300).optional(),
  })
  .refine((o) => (o.update?.length ?? 0) + (o.remove?.length ?? 0) > 0, { message: "serviceOps needs update or remove" });
export type ServiceOps = z.infer<typeof serviceOpsInput>;

export type ServiceOpsReport = {
  updated: string[];
  removed: string[];
  /** Keys named in the ops that this location does not have (nothing done for them). */
  missing: string[];
};

const items = (current: unknown): Item[] => (Array.isArray(current) ? (current as Item[]) : []);

/**
 * The location's list with `ops` applied. Items not named in `ops` are returned unchanged. A structured
 * description longer than Google's 300-character limit is refused (INVALID by throwing), never cut.
 */
export function applyServiceOps(current: unknown, ops: ServiceOps): { items: unknown; report: ServiceOpsReport } {
  const list = items(current);
  const byKey = new Map(list.map((i) => [serviceKey(i), i]));
  const remove = new Set(ops.remove ?? []);
  const update = new Map((ops.update ?? []).map((u) => [u.key, u.description]));
  const report: ServiceOpsReport = { updated: [], removed: [], missing: [] };
  for (const k of new Set([...remove, ...update.keys()])) if (!byKey.has(k)) report.missing.push(k);

  const out: Item[] = [];
  for (const item of list) {
    const key = serviceKey(item);
    if (remove.has(key)) {
      report.removed.push(key);
      continue;
    }
    if (!update.has(key)) {
      out.push(item);
      continue;
    }
    const description = update.get(key)?.trim() || undefined;
    const next = structuredClone(item);
    if (next.structuredServiceItem) {
      if (description && description.length > PROFILE_LIMITS.structuredServiceDescriptionMaxChars.limit) {
        throw new ServiceOpsError(
          `Structured service ${key}: description is ${description.length} characters; Google's limit is ${PROFILE_LIMITS.structuredServiceDescriptionMaxChars.limit}`,
        );
      }
      const s = next.structuredServiceItem as Structured;
      if (description) s.description = description;
      else delete s.description;
    } else if (next.freeFormServiceItem) {
      const l = (next.freeFormServiceItem as Free).label;
      if (description) l.description = description;
      else delete l.description;
    }
    report.updated.push(key);
    out.push(next);
  }
  if (report.removed.length === 0 && report.updated.length === 0) return { items: current, report };
  return { items: NORMALISE.serviceItems(out), report };
}

export class ServiceOpsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceOpsError";
  }
}

function priceText(p: unknown): string | null {
  const m = p as { currencyCode?: string; units?: string; nanos?: number } | undefined;
  if (!m || (!m.units && !m.nanos)) return null;
  const units = BigInt(m.units ?? "0");
  const nanos = m.nanos ?? 0;
  const negative = units < 0n || nanos < 0;
  const abs = (units < 0n ? -units : units).toString();
  const frac = Math.abs(nanos).toString().padStart(9, "0").slice(0, 2);
  return `${m.currencyCode ?? ""} ${negative ? "-" : ""}${abs}.${frac}`.trim();
}

export function serviceRows(current: unknown): ServiceRow[] {
  return items(current).map((i) => {
    const f = i.freeFormServiceItem as Free | undefined;
    const s = i.structuredServiceItem as Structured | undefined;
    return {
      key: serviceKey(i),
      type: f ? "free_form" : "structured",
      name: f ? f.label.displayName : (s?.serviceTypeId ?? ""),
      description: (f ? f.label.description : s?.description) ?? "",
      category: f ? f.category : null,
      serviceTypeId: s?.serviceTypeId ?? null,
      price: priceText(i.price),
    };
  });
}

/**
 * How a location's list would change: by key, which items are added, removed, have a new description,
 * or stay. Used for the before/after view; computed from the normalised lists.
 */
export function serviceListDiff(before: unknown, after: unknown) {
  const b = new Map(serviceRows(before).map((r) => [r.key, r]));
  const a = new Map(serviceRows(after).map((r) => [r.key, r]));
  const added = [...a.values()].filter((r) => !b.has(r.key));
  const removed = [...b.values()].filter((r) => !a.has(r.key));
  const changed = [...a.values()].filter((r) => b.has(r.key) && b.get(r.key)!.description !== r.description);
  const kept = [...a.values()].filter((r) => b.has(r.key) && b.get(r.key)!.description === r.description);
  return { added, removed, changed, kept };
}
