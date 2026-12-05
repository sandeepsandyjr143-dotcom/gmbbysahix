import { randomInt } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { PgBoss } from "pg-boss";
import { createDb, locations, memberships, organizations, profileChangeTargets, users, workspaces } from "@opengmb/db";
import { loadActor, type Actor } from "./actor";
import { CoreError } from "./errors";
import { executeAction } from "./executor";
import { seedMockGoogleConnection } from "./google/dev-seed";
import { setSharedMockGoogleClient } from "./google/factory";
import { MockGoogleClient } from "./google/mock-client";
import { ThrottledGoogleClient } from "./google/throttled-client";
import { PROFILE_APPLY_QUEUE, processProfileApply } from "./profile/jobs";
import { serviceRows } from "./profile/services";

/**
 * Bulk services, end to end against the mock Google (never a real profile): services.list across
 * clients, serviceOps (edit/remove) and addServiceItems with per-row descriptions through
 * preview -> propose -> approve -> apply, the canModifyServiceList guard, and workspace isolation.
 */
const url = process.env.DATABASE_URL_TEST;
if (!url) throw new Error("DATABASE_URL_TEST is not set");
const { db, sql } = createDb(url);
const boss = new PgBoss(url);
const mock = new MockGoogleClient();
const client = new ThrottledGoogleClient(mock, db);
const created: string[] = [];
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const uniqDigits = () => `${Date.now()}${randomInt(100_000_000, 1_000_000_000)}`;
const run = <T = never>(actor: Actor, name: string, input: unknown = {}) => executeAction(db, actor, name, input) as Promise<T>;
async function codeOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return e instanceof CoreError ? e.code : `other:${String(e)}`;
  }
  return "no error";
}

const DENTIST = "categories/gcid:dentist";
const price = { currencyCode: "INR", units: "1500" };
const free = (displayName: string, description?: string, extra: object = {}) => ({
  freeFormServiceItem: { category: DENTIST, label: { displayName, ...(description ? { description } : {}) } },
  ...extra,
});

async function makeOrg() {
  const [org] = await db.insert(organizations).values({ name: `org-${uniq()}` }).returning();
  const orgId = org!.id;
  const [a, b] = await db.insert(workspaces).values([{ orgId, name: "Clinic A" }, { orgId, name: "Clinic B" }]).returning();
  const mkUser = async (role: "owner" | "manager" | "client_approver" | "client_viewer", workspaceId?: string) => {
    const id = `u-${uniq()}`;
    await db.insert(users).values({ id, name: "T", email: `${id}@example.test` });
    await db.insert(memberships).values({ orgId, userId: id, role, workspaceId });
    return { id, email: `${id}@example.test` };
  };
  const owner = await mkUser("owner");
  const actor = (u: { id: string }) => loadActor(db, { userId: u.id, surface: "ui", actorType: "user" });
  const { connectionId } = await seedMockGoogleConnection(db, owner.email);
  const mkLoc = async (workspaceId: string, serviceItems: unknown[]) => {
    const n = uniqDigits().slice(-12);
    const name = `locations/7${n}`;
    mock.addLocation({
      name,
      title: `Clinic ${n}`,
      categories: { primaryCategory: { name: DENTIST, displayName: "Dentist" } },
      serviceItems: serviceItems as never,
    });
    const [l] = await db
      .insert(locations)
      .values({ orgId, workspaceId, name: `Clinic ${n}`, googleAccountName: "accounts/100000000000000000001", googleLocationId: name, connectionId })
      .returning();
    created.push(l!.id);
    return { id: l!.id, google: name };
  };
  return {
    a: a!.id,
    b: b!.id,
    owner: await actor(owner),
    manager: await actor(await mkUser("manager")),
    approverA: await actor(await mkUser("client_approver", a!.id)),
    viewerA: await actor(await mkUser("client_viewer", a!.id)),
    mkLoc,
  };
}

type PreviewLoc = { locationId: string; error: string | null; current: unknown; changes: { field: string; before: unknown; after: unknown }[]; serviceOps: unknown; canModifyServiceList: boolean | null };

async function proposeApproveApply(org: Awaited<ReturnType<typeof makeOrg>>, workspaceId: string, locIds: string[], extra: Record<string, unknown>) {
  const p = await run<{ locations: PreviewLoc[] }>(org.manager, "profile.preview", { locationIds: locIds, fields: {}, ...extra });
  const { changeSet } = await run<{ changeSet: { id: string; status: string } }>(org.manager, "profile.propose", {
    workspaceId,
    locationIds: locIds,
    fields: {},
    ...extra,
    snapshots: p.locations.map((l) => ({ locationId: l.locationId, current: l.current })),
  });
  expect(changeSet.status).toBe("pending_approval");
  await run(org.approverA, "profile.approve", { id: changeSet.id });
  await run(org.manager, "profile.apply", { id: changeSet.id });
  const targets = await db.select().from(profileChangeTargets).where(eq(profileChangeTargets.changeSetId, changeSet.id));
  const results: string[] = [];
  for (const t of targets) if (t.status === "pending") results.push(await processProfileApply(db, { targetId: t.id }, { client }));
  return { preview: p, changeSetId: changeSet.id, results };
}
const googleServices = async (name: string) => serviceRows((await mock.getLocation(name, { readMask: "serviceItems" })).serviceItems);

beforeAll(async () => {
  process.env.GOOGLE_BUSINESS_API_MODE = "mock";
  setSharedMockGoogleClient(mock);
  await boss.start();
  await boss.createQueue(PROFILE_APPLY_QUEUE);
});
afterAll(async () => {
  await db.update(locations).set({ status: "inactive" }).where(inArray(locations.id, created));
  setSharedMockGoogleClient(null);
  await boss.stop();
  await sql.end();
});

describe("services.list (bulk retrieval)", () => {
  it("reads several locations of different clients and reports a failing one without stopping the rest", async () => {
    const org = await makeOrg();
    const l1 = await org.mkLoc(org.a, [free("Root canal", "Painless RCT", { price }), free("Scaling")]);
    const l2 = await org.mkLoc(org.b, [free("Braces", "Metal braces")]);
    const l3 = await org.mkLoc(org.b, []);
    mock.setLocationMetadata(l2.google, { canModifyServiceList: false });
    mock.failNext(1, () => new CoreError("NOT_FOUND", "gone"), "getLocation");
    // The first getLocation (l3, listed first) fails; l1 and l2 are still read.
    const out = await run<{ locations: { locationId: string; error: string | null; services: { name: string; description: string; price: string | null }[]; canModifyServiceList: boolean | null; workspaceName: string }[] }>(
      org.owner,
      "services.list",
      { locationIds: [l3.id, l1.id, l2.id] },
    );
    expect(out.locations.map((l) => l.locationId)).toEqual([l3.id, l1.id, l2.id]);
    expect(out.locations[0]!.error).toBe("NOT_FOUND");
    expect(out.locations[1]!.services).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "Root canal", description: "Painless RCT", price: "INR 1500.00" })]),
    );
    expect(out.locations[1]!.workspaceName).toBe("Clinic A");
    expect(out.locations[2]!.canModifyServiceList).toBe(false);
  });

  it("a client user cannot read another client's location (NOT_FOUND, not FORBIDDEN, so nothing leaks)", async () => {
    const org = await makeOrg();
    const mine = await org.mkLoc(org.a, [free("Scaling")]);
    const other = await org.mkLoc(org.b, [free("Braces")]);
    expect(await codeOf(run(org.viewerA, "services.list", { locationIds: [mine.id] }))).toBe("no error");
    expect(await codeOf(run(org.viewerA, "services.list", { locationIds: [other.id] }))).toBe("NOT_FOUND");
    expect(await codeOf(run(org.viewerA, "services.list", { locationIds: [mine.id, other.id] }))).toBe("NOT_FOUND");
  });

  it("another organization's location is never readable", async () => {
    const org1 = await makeOrg();
    const org2 = await makeOrg();
    const theirs = await org2.mkLoc(org2.a, [free("Braces")]);
    expect(await codeOf(run(org1.owner, "services.list", { locationIds: [theirs.id] }))).toBe("NOT_FOUND");
  });
});

describe("bulk service edits keep every service not named", () => {
  it("edit one description + remove one + add two with their own descriptions: Google gets the full merged list", async () => {
    const org = await makeOrg();
    const l = await org.mkLoc(org.a, [
      free("Root canal", "Painless RCT", { price }),
      free("Scaling", "Cleaning"),
      free("Fillings", "Tooth-coloured fillings"),
      { structuredServiceItem: { serviceTypeId: "job_type_id:teeth_whitening", description: "Whitening" }, price },
    ]);
    const { results, preview } = await proposeApproveApply(org, org.a, [l.id], {
      serviceOps: {
        update: [{ key: `free|${DENTIST}|scaling`, description: "Ultrasonic scaling and polishing" }],
        remove: [`free|${DENTIST}|fillings`],
      },
      addServiceItems: [free("Implants", "Titanium implants"), free("Braces", "Metal and ceramic braces")],
    });
    expect(preview.locations[0]!.serviceOps).toEqual({ updated: [`free|${DENTIST}|scaling`], removed: [`free|${DENTIST}|fillings`], missing: [] });
    expect(results).toEqual(["applied"]);
    const after = await googleServices(l.google);
    expect(after.map((r) => r.name).sort()).toEqual(["Braces", "Implants", "Root canal", "Scaling", "job_type_id:teeth_whitening"]);
    expect(after.find((r) => r.name === "Root canal")).toMatchObject({ description: "Painless RCT", price: "INR 1500.00" });
    expect(after.find((r) => r.name === "Scaling")!.description).toBe("Ultrasonic scaling and polishing");
    expect(after.find((r) => r.name === "Implants")!.description).toBe("Titanium implants");
    expect(after.find((r) => r.type === "structured")).toMatchObject({ description: "Whitening", price: "INR 1500.00" });
    // locations.patch was sent with updateMask serviceItems only.
    const patch = mock.calls.filter((c) => c.method === "updateLocation" && c.args[0] === l.google).at(-1)!;
    expect(patch.args[2]).toEqual(["serviceItems"]);
  });

  it("the same bulk add to two locations keeps each location's own, different existing list", async () => {
    const org = await makeOrg();
    const l1 = await org.mkLoc(org.a, [free("Root canal")]);
    const l2 = await org.mkLoc(org.a, [free("Braces"), free("Scaling", "Cleaning")]);
    const { results } = await proposeApproveApply(org, org.a, [l1.id, l2.id], {
      addServiceItems: [free("Implants", "Titanium implants"), free("Scaling", "IGNORED: already on l2")],
    });
    expect(results).toEqual(["applied", "applied"]);
    expect((await googleServices(l1.google)).map((r) => r.name).sort()).toEqual(["Implants", "Root canal", "Scaling"]);
    const two = await googleServices(l2.google);
    expect(two.map((r) => r.name).sort()).toEqual(["Braces", "Implants", "Scaling"]);
    // An existing service keeps its own description; the duplicate row did not overwrite it.
    expect(two.find((r) => r.name === "Scaling")!.description).toBe("Cleaning");
  });

  it("a service changed on Google after the preview makes that location fail as a conflict, writing nothing", async () => {
    const org = await makeOrg();
    const l = await org.mkLoc(org.a, [free("Root canal")]);
    const p = await run<{ locations: PreviewLoc[] }>(org.manager, "profile.preview", { locationIds: [l.id], fields: {}, addServiceItems: [free("Implants")] });
    const { changeSet } = await run<{ changeSet: { id: string } }>(org.manager, "profile.propose", {
      workspaceId: org.a,
      locationIds: [l.id],
      fields: {},
      addServiceItems: [free("Implants")],
      snapshots: p.locations.map((x) => ({ locationId: x.locationId, current: x.current })),
    });
    await run(org.approverA, "profile.approve", { id: changeSet.id });
    // Someone adds a service directly on Google in between.
    await mock.updateLocation(l.google, { serviceItems: [free("Root canal"), free("Whitening")] as never }, ["serviceItems"]);
    await run(org.manager, "profile.apply", { id: changeSet.id });
    const [t] = await db.select().from(profileChangeTargets).where(eq(profileChangeTargets.changeSetId, changeSet.id));
    expect(await processProfileApply(db, { targetId: t!.id }, { client })).toBe("failed");
    const [after] = await db.select().from(profileChangeTargets).where(eq(profileChangeTargets.id, t!.id));
    expect(after!.error).toBe("conflict");
    expect((await googleServices(l.google)).map((r) => r.name).sort()).toEqual(["Root canal", "Whitening"]);
  });
});

describe("canModifyServiceList", () => {
  it("preview marks an ineligible location and never plans a write for it", async () => {
    const org = await makeOrg();
    const ok = await org.mkLoc(org.a, [free("Root canal")]);
    const locked = await org.mkLoc(org.a, [free("Braces")]);
    mock.setLocationMetadata(locked.google, { canModifyServiceList: false });
    const p = await run<{ locations: PreviewLoc[] }>(org.manager, "profile.preview", {
      locationIds: [ok.id, locked.id],
      fields: {},
      addServiceItems: [free("Implants")],
    });
    expect(p.locations[0]!.error).toBeNull();
    expect(p.locations[1]).toMatchObject({ error: "service_list_not_modifiable", canModifyServiceList: false, changes: [] });
  });

  it("the apply job re-checks Google and refuses to write when the flag turned false after approval", async () => {
    const org = await makeOrg();
    const l = await org.mkLoc(org.a, [free("Root canal")]);
    const p = await run<{ locations: PreviewLoc[] }>(org.manager, "profile.preview", { locationIds: [l.id], fields: {}, addServiceItems: [free("Implants")] });
    const { changeSet } = await run<{ changeSet: { id: string } }>(org.manager, "profile.propose", {
      workspaceId: org.a,
      locationIds: [l.id],
      fields: {},
      addServiceItems: [free("Implants")],
      snapshots: p.locations.map((x) => ({ locationId: x.locationId, current: x.current })),
    });
    await run(org.approverA, "profile.approve", { id: changeSet.id });
    mock.setLocationMetadata(l.google, { canModifyServiceList: false });
    await run(org.manager, "profile.apply", { id: changeSet.id });
    const writesBefore = mock.calls.filter((c) => c.method === "updateLocation" && c.args[0] === l.google).length;
    const [t] = await db.select().from(profileChangeTargets).where(eq(profileChangeTargets.changeSetId, changeSet.id));
    expect(await processProfileApply(db, { targetId: t!.id }, { client })).toBe("failed");
    const [after] = await db.select().from(profileChangeTargets).where(eq(profileChangeTargets.id, t!.id));
    expect(after!.error).toBe("service_list_not_modifiable");
    expect(mock.calls.filter((c) => c.method === "updateLocation" && c.args[0] === l.google).length).toBe(writesBefore);
  });
});

describe("authorization", () => {
  it("a client viewer cannot propose service changes; a client approver of A cannot approve B's change", async () => {
    const org = await makeOrg();
    const la = await org.mkLoc(org.a, [free("Root canal")]);
    const lb = await org.mkLoc(org.b, [free("Braces")]);
    expect(await codeOf(run(org.viewerA, "profile.preview", { locationIds: [la.id], fields: {}, addServiceItems: [free("X")] }))).toBe("FORBIDDEN");
    const p = await run<{ locations: PreviewLoc[] }>(org.manager, "profile.preview", { locationIds: [lb.id], fields: {}, addServiceItems: [free("Implants")] });
    const { changeSet } = await run<{ changeSet: { id: string } }>(org.manager, "profile.propose", {
      workspaceId: org.b,
      locationIds: [lb.id],
      fields: {},
      addServiceItems: [free("Implants")],
      snapshots: p.locations.map((x) => ({ locationId: x.locationId, current: x.current })),
    });
    expect(await codeOf(run(org.approverA, "profile.approve", { id: changeSet.id }))).toBe("NOT_FOUND");
  });
});
