import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@opengmb/db";
import { MockGoogleClient } from "./google/mock-client";
import { decideApproval, getWorkspaceReplySettings } from "./reviews/workspace-settings";
import { codeOf, makeKit, type Org } from "./testkit";

/** Sensitive (healthcare-profile) clients: every review reply needs a person, whatever the stored rule says. */
const url = process.env.DATABASE_URL_TEST;
if (!url) throw new Error("DATABASE_URL_TEST is not set");
const { db, sql } = createDb(url);
const kit = makeKit(db, new MockGoogleClient());
let org: Org;
type Settings = { autoApproveMinStars: number | null; autoPublish: boolean; autoApproveLocked: boolean; profile: string };
const update = (input: Record<string, unknown>) => kit.run<Settings>(org.owner, "workspaceSettings.update", { workspaceId: org.a, ...input });

beforeAll(async () => {
  org = await kit.makeOrg();
});
afterAll(() => sql.end());

describe("healthcare profile locks auto-approve", () => {
  it("refuses turning auto-approve on for a healthcare client", async () => {
    await update({ profile: "healthcare" });
    expect(await codeOf(update({ autoApproveMinStars: 5 }))).toBe("INVALID_INPUT");
    expect(await codeOf(update({ autoPublish: true }))).toBe("INVALID_INPUT");
    const s = await kit.run<Settings>(org.owner, "workspaceSettings.get", { workspaceId: org.a });
    expect(s).toMatchObject({ autoApproveLocked: true, autoApproveMinStars: null, autoPublish: false });
  });

  it("switching a client with an auto-approve rule to healthcare turns the rule off", async () => {
    await update({ profile: "general" });
    const on = await update({ autoApproveMinStars: 4, autoPublish: true });
    expect(on.autoApproveMinStars).toBe(4);
    const after = await update({ profile: "healthcare" });
    expect(after).toMatchObject({ autoApproveMinStars: null, autoPublish: false, autoApproveLocked: true });
    // Even a 5-star review is manual now.
    const settings = await db.transaction((tx) => getWorkspaceReplySettings(tx, org.a));
    expect(decideApproval(settings, 5)).toEqual({ autoApprove: false, autoPublish: false });
  });

  it("a general client keeps the opt-in rule for 4-5 stars and 1-3 stars stay manual", async () => {
    await kit.run(org.owner, "workspaceSettings.update", { workspaceId: org.b, profile: "general", autoApproveMinStars: 4 });
    const s = await db.transaction((tx) => getWorkspaceReplySettings(tx, org.b));
    expect(decideApproval(s, 5).autoApprove).toBe(true);
    expect(decideApproval(s, 3).autoApprove).toBe(false);
  });
});
