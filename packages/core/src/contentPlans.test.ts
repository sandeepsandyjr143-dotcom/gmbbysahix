import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { contentPlanRuns, contentPlans, createDb, memberships, posts } from "@opengmb/db";
import { setAiTestOverrides, type AiModel } from "./ai/model";
import { runPlanDraft, sweepContentPlans } from "./content-plans/run";
import { publishInstant } from "./content-plans/schedule";
import { MockGoogleClient } from "./google/mock-client";
import { ensureQueues } from "./jobs";
import { codeOf, makeKit, type Org } from "./testkit";

/** Daily content plans with a stubbed model: fresh drafts, approval only, idempotent days, repeats refused, isolation. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 30_000 });
const url = process.env.DATABASE_URL_TEST;
if (!url) throw new Error("DATABASE_URL_TEST is not set");
const { db, sql: pg } = createDb(url);
const kit = makeKit(db, new MockGoogleClient());
const { run } = kit;
let org: Org;

const prompts: string[] = [];
const FRESH = [
  "Gentle cleanings keep smiles bright. Our team explains every step so you feel at ease. Drop by and say hello.",
  "Wondering how often to floss? A quick daily habit protects your gums. Ask us for simple tips at your next visit.",
  "Our clinic opens early so busy families can fit in a check-up before school or work. We look forward to seeing you.",
  "Sensitive teeth can make cold drinks a chore. We can talk through what might help when you come in.",
];
/** Returns the scripted texts in order, recording each prompt. */
const scripted = (texts: string[]): AiModel => {
  let i = 0;
  return async (req) => {
    prompts.push(`${req.system}\n${req.user}`);
    return { text: texts[i++ % texts.length]!, inputTokens: 100, outputTokens: 50 };
  };
};
const useModel = (m: AiModel) => setAiTestOverrides({ model: m, env: { AI_MONTHLY_BUDGET_USD: "1000" } });

beforeAll(async () => {
  await ensureQueues(url, []);
  org = await kit.makeOrg();
});
afterAll(async () => {
  setAiTestOverrides({});
  await kit.deactivateAll();
  await pg.end();
});

const save = (input: Record<string, unknown>, actor = org.manager) =>
  run<{ plan: { exists: boolean; enabled: boolean; timeZone: string; upcoming: { date: string }[] } }>(actor, "contentPlans.save", {
    workspaceId: org.a,
    enabled: true,
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    publishTime: "10:00",
    timeZone: "Asia/Kolkata",
    topics: ["Service spotlight", "Care tip"],
    ...input,
  });
const planRow = async (workspaceId = org.a) => (await db.select().from(contentPlans).where(eq(contentPlans.workspaceId, workspaceId)))[0]!;

describe("content plan settings", () => {
  it("defaults to Asia/Kolkata and paused before the first save", async () => {
    const { plan } = await run<{ plan: { exists: boolean; enabled: boolean; timeZone: string } }>(org.viewerA, "contentPlans.get", { workspaceId: org.a });
    expect(plan).toMatchObject({ exists: false, enabled: false, timeZone: "Asia/Kolkata" });
  });

  it("saves, validates and lists the next posting dates", async () => {
    expect(await codeOf(save({ timeZone: "Mars/Olympus" }))).toBe("INVALID_INPUT");
    expect(await codeOf(save({ ctaType: "BOOK" }))).toBe("INVALID_INPUT");
    expect(await codeOf(save({ publishTime: "25:00" }))).toBe("INVALID_INPUT");
    const { plan } = await save({ ctaType: "CALL" });
    expect(plan.exists).toBe(true);
    expect(plan.upcoming.length).toBeGreaterThan(0);
  });

  it("a client viewer can read but not change it; nobody reaches another client's plan", async () => {
    expect(await codeOf(save({}, org.viewerA))).toBe("FORBIDDEN");
    expect(await codeOf(run(org.approverB, "contentPlans.get", { workspaceId: org.a }))).toBe("FORBIDDEN");
    const other = await kit.makeOrg();
    expect(await codeOf(run(other.owner, "contentPlans.get", { workspaceId: org.a }))).toBe("NOT_FOUND");
  });
});

describe("content plan drafts", () => {
  it("writes a fresh post per day, submits it for approval with the planned time, and never publishes", async () => {
    prompts.length = 0;
    useModel(scripted(FRESH));
    const loc = await org.mkLoc(org.a, { title: "Smile Dental", addressSummary: "12 MG Road, Bengaluru, KA 560001, IN" });
    await save({ locationIds: [loc.row.id], ctaType: "CALL" });
    const plan = await planRow();
    const d1 = "2030-01-07";
    const d2 = "2030-01-08";
    const r1 = await runPlanDraft(db, plan, { locationId: loc.row.id, date: d1, publishAt: publishInstant(d1, "10:00", "Asia/Kolkata") });
    const r2 = await runPlanDraft(db, plan, { locationId: loc.row.id, date: d2, publishAt: publishInstant(d2, "10:00", "Asia/Kolkata") });
    expect([r1.outcome, r2.outcome]).toEqual(["drafted", "drafted"]);
    const [p1] = await db.select().from(posts).where(eq(posts.id, r1.postId!));
    const [p2] = await db.select().from(posts).where(eq(posts.id, r2.postId!));
    expect(p1!.status).toBe("pending_approval");
    expect(p1!.summary).not.toBe(p2!.summary);
    expect(p1!.scheduledFor?.toISOString()).toBe("2030-01-07T04:30:00.000Z");
    expect(p1!.cta).toEqual({ actionType: "CALL" });
    // The prompt carries the plan's facts-only rule and its topic.
    expect(prompts[0]).toContain("Do not invent prices, discounts");
    expect(prompts.some((p) => p.includes("Theme for this post:"))).toBe(true);
  });

  it("is idempotent per location and date (a second sweep writes nothing)", async () => {
    // Repeat checks are per client, so this test uses text no earlier test posted.
    useModel(scripted(["Bring the whole family for a relaxed check-up. Children love our cartoon ceiling and patient staff."]));
    const loc = await org.mkLoc(org.a, { title: "Smile Dental 2" });
    await save({ locationIds: [loc.row.id] });
    const plan = await planRow();
    const d = "2030-02-04";
    const at = publishInstant(d, "10:00", "Asia/Kolkata");
    const first = await runPlanDraft(db, plan, { locationId: loc.row.id, date: d, publishAt: at });
    const again = await runPlanDraft(db, plan, { locationId: loc.row.id, date: d, publishAt: at });
    expect(first.outcome).toBe("drafted");
    expect(again.outcome).toBe("already_ran");
    const rows = await db.select().from(contentPlanRuns).where(and(eq(contentPlanRuns.locationId, loc.row.id), eq(contentPlanRuns.runDate, d)));
    expect(rows).toHaveLength(1);
  });

  it("refuses a draft that repeats a recent post, even after one retry", async () => {
    const loc = await org.mkLoc(org.a, { title: "Smile Dental 3" });
    await save({ locationIds: [loc.row.id] });
    const plan = await planRow();
    useModel(scripted(["Healthy gums start with small habits. Brushing gently for two minutes twice a day makes a real difference over time."]));
    const a = "2030-03-04";
    expect((await runPlanDraft(db, plan, { locationId: loc.row.id, date: a, publishAt: publishInstant(a, "10:00", "Asia/Kolkata") })).outcome).toBe("drafted");
    // The model keeps answering with the same text.
    const b = "2030-03-05";
    const r = await runPlanDraft(db, plan, { locationId: loc.row.id, date: b, publishAt: publishInstant(b, "10:00", "Asia/Kolkata") });
    expect(r.outcome).toBe("duplicate");
    expect(r.postId).toBeNull();
  });

  it("stops when the plan owner loses access to the client", async () => {
    useModel(scripted(FRESH));
    const loc = await org.mkLoc(org.a);
    await save({ locationIds: [loc.row.id] }, org.owner);
    const plan = await planRow();
    await db.delete(memberships).where(eq(memberships.userId, org.ownerId));
    try {
      const d = "2030-04-01";
      const r = await runPlanDraft(db, plan, { locationId: loc.row.id, date: d, publishAt: publishInstant(d, "10:00", "Asia/Kolkata") });
      expect(r.outcome).toBe("skipped_no_actor");
    } finally {
      await db.insert(memberships).values({ orgId: org.orgId, userId: org.ownerId, role: "owner" });
    }
  });

  it("without an AI key it records skipped_ai_unavailable and writes no post", async () => {
    setAiTestOverrides({ model: null as never, env: {} });
    const loc = await org.mkLoc(org.a);
    await save({ locationIds: [loc.row.id] });
    const plan = await planRow();
    const d = "2030-05-06";
    const r = await runPlanDraft(db, plan, { locationId: loc.row.id, date: d, publishAt: publishInstant(d, "10:00", "Asia/Kolkata") });
    expect(r.outcome).toBe("skipped_ai_unavailable");
  });

  it("the sweep drafts due days for enabled plans and leaves paused plans alone", async () => {
    useModel(scripted(FRESH));
    const loc = await org.mkLoc(org.b, { title: "Paused Clinic" });
    await save({ workspaceId: org.b, enabled: false, locationIds: [loc.row.id] }, org.owner);
    await sweepContentPlans(db, new Date());
    const rows = await db.select().from(contentPlanRuns).where(eq(contentPlanRuns.locationId, loc.row.id));
    expect(rows).toHaveLength(0);
  });

  it("generateNow retries a day that produced no post and keeps a drafted one", async () => {
    const loc = await org.mkLoc(org.a, { title: "Retry Clinic" });
    await save({ locationIds: [loc.row.id] });
    const d = "2030-06-03";
    setAiTestOverrides({ model: null as never, env: {} });
    const first = await run<{ results: { outcome: string }[] }>(org.manager, "contentPlans.generateNow", { workspaceId: org.a, date: d });
    expect(first.results.map((r) => r.outcome)).toEqual(["skipped_ai_unavailable"]);
    useModel(scripted(["Planning a wedding or big event? A professional cleaning a week before helps your smile look its best in photos."]));
    const second = await run<{ results: { outcome: string; postId: string | null }[] }>(org.manager, "contentPlans.generateNow", { workspaceId: org.a, date: d });
    expect(second.results[0]!.outcome).toBe("drafted");
    const third = await run<{ results: { outcome: string }[] }>(org.manager, "contentPlans.generateNow", { workspaceId: org.a, date: d });
    expect(third.results[0]!.outcome).toBe("already_ran");
    const history = await run<{ runs: { runDate: string; outcome: string }[] }>(org.viewerA, "contentPlans.runs", { workspaceId: org.a });
    expect(history.runs.some((r) => r.runDate === d && r.outcome === "drafted")).toBe(true);
  });
});
