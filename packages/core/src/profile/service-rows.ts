import { PROFILE_LIMITS } from "../config/profile-limits";

/**
 * Client-safe service row helpers (no database, no Node APIs): the web bulk editor validates rows in the
 * browser with exactly the rules the server uses. Only imports the limits table.
 */

/** Identity of a service for "already there": its name and category (or its structured type). */
export function serviceKey(i: Record<string, unknown>): string {
  const f = i.freeFormServiceItem as { category: string; label: { displayName: string } } | undefined;
  if (f) return `free|${f.category}|${f.label.displayName.trim().toLowerCase()}`;
  const s = i.structuredServiceItem as { serviceTypeId: string } | undefined;
  return `structured|${s?.serviceTypeId ?? ""}`;
}

/** One service as a flat row: what the services table, the comparison and CSV export show. */
export type ServiceRow = {
  key: string;
  type: "free_form" | "structured";
  /** Free-form: the label's display name. Structured: the service type id (Google's display name is looked up separately). */
  name: string;
  description: string;
  /** Free-form: the category id. Structured: null (the type belongs to one of the location's categories). */
  category: string | null;
  serviceTypeId: string | null;
  /** "USD 49.50", or null. */
  price: string | null;
};

/** A row typed or imported into the bulk editor, before it becomes a Google service item. */
export type ServiceDraftRow = {
  name: string;
  description: string;
  type: "free_form" | "structured";
  /** Free-form: a category id (categories/gcid:...). Structured: the serviceTypeId (job_type_id:...). */
  category: string;
};

export type RowProblem = { row: number; field: "name" | "description" | "type" | "category"; severity: "error" | "warn"; message: string };

const L = PROFILE_LIMITS;

/**
 * Validation of editor rows against Google's documented rules. Errors stop the preview; warnings are
 * Google's recommendations and are only shown. Duplicates (same key twice) are errors: Google removes
 * duplicated items itself, so the second row would silently vanish.
 */
export function validateServiceRows(rows: ServiceDraftRow[]): RowProblem[] {
  const out: RowProblem[] = [];
  const seen = new Map<string, number>();
  rows.forEach((r, row) => {
    const name = r.name.trim();
    const description = r.description.trim();
    const category = r.category.trim();
    if (r.type !== "free_form" && r.type !== "structured") {
      out.push({ row, field: "type", severity: "error", message: "Type must be Custom (free-form) or Structured" });
      return;
    }
    if (r.type === "free_form") {
      if (!name) out.push({ row, field: "name", severity: "error", message: "Service name is required" });
      else if (name.length > 500) out.push({ row, field: "name", severity: "error", message: "Service name is over 500 characters" });
      else if (name.length > L.freeFormServiceRecommended.nameChars)
        out.push({ row, field: "name", severity: "warn", message: `Google recommends names of ${L.freeFormServiceRecommended.nameChars} characters or less (${name.length})` });
      if (!category) out.push({ row, field: "category", severity: "error", message: "Category is required (Google requires one for a custom service)" });
      else if (!/^(categories\/)?gcid:[a-z0-9_]+$/i.test(category))
        out.push({ row, field: "category", severity: "error", message: "Category must be a Google category id such as gcid:dentist" });
      if (description.length > L.serviceDescriptionMaxChars.limit)
        out.push({ row, field: "description", severity: "error", message: `Description is over ${L.serviceDescriptionMaxChars.limit} characters` });
      else if (description.length > L.freeFormServiceRecommended.descriptionChars)
        out.push({ row, field: "description", severity: "warn", message: `Google recommends descriptions of ${L.freeFormServiceRecommended.descriptionChars} characters or less (${description.length})` });
    } else {
      if (!category) out.push({ row, field: "category", severity: "error", message: "A structured service needs its Google service type id (from the category's service list)" });
      else if (!/^[a-z0-9_]+:[a-z0-9_]+$/i.test(category))
        out.push({ row, field: "category", severity: "error", message: "Service type id must look like job_type_id:teeth_whitening; pick it from Google's list, never invent one" });
      if (description.length > L.structuredServiceDescriptionMaxChars.limit)
        out.push({ row, field: "description", severity: "error", message: `Google's limit for a structured service description is ${L.structuredServiceDescriptionMaxChars.limit} characters (${description.length})` });
    }
    const key = draftRowKey(r);
    const first = seen.get(key);
    if (first !== undefined) out.push({ row, field: "name", severity: "error", message: `Same service as row ${first + 1}` });
    else seen.set(key, row);
  });
  return out;
}

const withPrefix = (c: string) => (c.startsWith("categories/") ? c : `categories/${c}`);

/** The Google service item a valid editor row becomes (input to addServiceItems). */
export function draftRowToItem(r: ServiceDraftRow): Record<string, unknown> {
  const description = r.description.trim();
  if (r.type === "structured") {
    return { structuredServiceItem: { serviceTypeId: r.category.trim(), ...(description ? { description } : {}) } };
  }
  return {
    freeFormServiceItem: {
      category: withPrefix(r.category.trim()),
      label: { displayName: r.name.trim(), ...(description ? { description } : {}) },
    },
  };
}

export function draftRowKey(r: ServiceDraftRow): string {
  return serviceKey(draftRowToItem(r));
}

