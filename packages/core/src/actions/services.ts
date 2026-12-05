import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { locations, workspaces } from "@opengmb/db";
import { AccessError, authorize, workspaceScope } from "../actor";
import { PROFILE_BATCH_MAX_LOCATIONS } from "../config/profile-limits";
import { CoreError } from "../errors";
import { GoogleOrgLimitError } from "../google/errors";
import { fetchProfile, PROFILE_GET_READ_MASK, profileDisplay } from "../profile/fetch";
import { serviceRows } from "../profile/services";
import { defineAction } from "../registry";
import { clientFor, googleFailure } from "../reviews/reply-jobs";

const rowOut = z.object({
  key: z.string(),
  type: z.enum(["free_form", "structured"]),
  name: z.string(),
  description: z.string(),
  category: z.string().nullable(),
  serviceTypeId: z.string().nullable(),
  price: z.string().nullable(),
});

const locationOut = z.object({
  locationId: z.string(),
  locationName: z.string(),
  workspaceId: z.string(),
  workspaceName: z.string(),
  /** A reason code when this location could not be read; services is then empty. */
  error: z.string().nullable(),
  /** Google's Metadata.canModifyServiceList; null when Google did not report it. */
  canModifyServiceList: z.boolean().nullable(),
  /** The location's categories (primary first): ids and Google's display names. */
  categories: z.array(z.object({ id: z.string(), displayName: z.string().nullable(), primary: z.boolean() })),
  services: z.array(rowOut),
  /** The full normalised list as read: pass it unchanged as the baseline when editing. */
  serviceItems: z.unknown(),
});

/**
 * Bulk service retrieval across clients. Read only. Each location is read live from Google one after
 * another through the throttled client (quota-paced), outside any transaction; a location that fails
 * gets its own error code and never stops the others.
 */
export const servicesList = defineAction({
  name: "services.list",
  description:
    "Read the services of up to 100 locations (any of the caller's clients) live from Google, one location at a time. Per location: services as rows { key, type free_form|structured, name, description, category, serviceTypeId, price }, the location's categories, canModifyServiceList from Google's metadata, and error (a reason code; the other locations are still read). `key` names a service for profile.preview/profile.propose serviceOps. Writes nothing.",
  input: z.object({ locationIds: z.array(z.uuid()).min(1).max(PROFILE_BATCH_MAX_LOCATIONS) }),
  output: z.object({ locations: z.array(locationOut) }),
  permission: "location:read",
  kind: "read",
  outsideTransaction: true,
  async handler({ db, actor }, input) {
    const ids = [...new Set(input.locationIds)];
    const rows = await db
      .select({ loc: locations, workspaceName: workspaces.name })
      .from(locations)
      .innerJoin(workspaces, eq(workspaces.id, locations.workspaceId))
      .where(and(inArray(locations.id, ids), eq(locations.orgId, actor.orgId)));
    const scope = workspaceScope(actor);
    const visible = rows.filter((r) => scope === "all" || scope.includes(r.loc.workspaceId));
    // Same answer for "not yours" and "does not exist": never reveal another client's location.
    if (visible.length !== ids.length) throw new AccessError("NOT_FOUND", "Location not found");
    for (const r of visible) authorize(actor, "location:read", { workspaceId: r.loc.workspaceId });

    const out: z.input<typeof locationOut>[] = [];
    for (const id of ids) {
      const { loc, workspaceName } = visible.find((r) => r.loc.id === id)!;
      const base = {
        locationId: loc.id,
        locationName: loc.title ?? loc.name,
        workspaceId: loc.workspaceId,
        workspaceName,
        error: null as string | null,
        canModifyServiceList: null as boolean | null,
        categories: [] as { id: string; displayName: string | null; primary: boolean }[],
        services: [] as ReturnType<typeof serviceRows>,
        serviceItems: null as unknown,
      };
      if (loc.status !== "active") {
        out.push({ ...base, error: "location_inactive" });
        continue;
      }
      if (!loc.googleLocationId) {
        out.push({ ...base, error: "location_not_linked_to_google" });
        continue;
      }
      try {
        const client = await clientFor(db, actor.orgId, loc.connectionId);
        if (!client) {
          out.push({ ...base, error: "connection_removed" });
          continue;
        }
        const { snapshot, location } = await fetchProfile(client, loc.googleLocationId, `${PROFILE_GET_READ_MASK},metadata`);
        const names = profileDisplay(location).categoryNames;
        const cats = snapshot.fields.categories as
          | { primaryCategory?: { name: string }; additionalCategories?: { name: string }[] }
          | null
          | undefined;
        out.push({
          ...base,
          canModifyServiceList: location.metadata?.canModifyServiceList ?? null,
          categories: [
            ...(cats?.primaryCategory ? [{ id: cats.primaryCategory.name, primary: true }] : []),
            ...(cats?.additionalCategories ?? []).map((c) => ({ id: c.name, primary: false })),
          ].map((c) => ({ ...c, displayName: names[c.id] ?? null })),
          services: serviceRows(snapshot.fields.serviceItems),
          serviceItems: snapshot.fields.serviceItems ?? null,
        });
      } catch (e) {
        out.push({
          ...base,
          error:
            googleFailure(e) ??
            (e instanceof GoogleOrgLimitError ? e.message : e instanceof CoreError ? e.code : "unexpected_error"),
        });
      }
    }
    return { locations: out };
  },
});
