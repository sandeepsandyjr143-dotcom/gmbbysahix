import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, posts, reviews } from "@opengmb/db";
import { MockGoogleClient } from "./google/mock-client";
import { makeKit, type Org } from "./testkit";

/** agency.overview: per-client counts from stored data, scoped to the caller's org and clients. */
const url = process.env.DATABASE_URL_TEST;
if (!url) throw new Error("DATABASE_URL_TEST is not set");
const { db, sql } = createDb(url);
const kit = makeKit(db, new MockGoogleClient());
let org: Org;
type Client = { workspaceId: string; activeLocations: number; pendingApprovals: number; unanswered: number; unansweredNegative: number; averageRatingSynced: number | null; contentPlan: string };
const overview = (actor: Org["owner"]) => kit.run<{ clients: Client[] }>(actor, "agency.overview", {});

beforeAll(async () => {
  org = await kit.makeOrg();
  const la = await org.mkLoc(org.a);
  await org.mkLoc(org.b);
  const now = new Date();
  await db.insert(reviews).values(
    [5, 1, 4].map((stars, i) => ({
      orgId: org.orgId,
      workspaceId: org.a,
      locationId: la.row.id,
      googleReviewName: `accounts/1/locations/1/reviews/ov-${Date.now()}-${i}-${Math.random()}`,
      starRating: stars,
      comment: "x",
      createTime: now,
      updateTime: now,
      replyComment: i === 0 ? "Thanks" : null,
    })),
  );
  await db.insert(posts).values({ orgId: org.orgId, workspaceId: org.a, createdBy: org.ownerId, createdSurface: "ui", topicType: "STANDARD", summary: "hi", status: "pending_approval" });
});
afterAll(async () => {
  await kit.deactivateAll();
  await sql.end();
});

describe("agency.overview", () => {
  it("counts each client's work from stored data", async () => {
    const { clients } = await overview(org.owner);
    const a = clients.find((c) => c.workspaceId === org.a)!;
    expect(a).toMatchObject({ activeLocations: 1, pendingApprovals: 1, unanswered: 2, unansweredNegative: 1, averageRatingSynced: 3.33, contentPlan: "none" });
    expect(clients.map((c) => c.workspaceId).sort()).toEqual([org.a, org.b].sort());
  });

  it("a client user sees only their client", async () => {
    const { clients } = await overview(org.viewerA);
    expect(clients.map((c) => c.workspaceId)).toEqual([org.a]);
  });

  it("another organization sees none of ours", async () => {
    const other = await kit.makeOrg();
    const { clients } = await overview(other.owner);
    expect(clients.some((c) => c.workspaceId === org.a || c.workspaceId === org.b)).toBe(false);
  });
});
