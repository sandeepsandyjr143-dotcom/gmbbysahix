import { and, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { CONTENT_PLAN_DEFAULT_TIME_ZONE, contentPlanRuns, contentPlans, locations, postLanguages, workspaces } from "@opengmb/db";
import { AccessError } from "../actor";
import { POST_LIMITS } from "../config/post-limits";
import { CoreError } from "../errors";
import { defineAction } from "../registry";
import { dueDates, publishInstant } from "../content-plans/schedule";
import { planLocations, runPlanDraft } from "../content-plans/run";
import { isValidTimeZone } from "../time/zones";
import { authorizeWorkspace } from "./posts";

const planOut = z.object({
  workspaceId: z.string(),
  /** False until the plan has been saved once. */
  exists: z.boolean(),
  enabled: z.boolean(),
  daysOfWeek: z.array(z.number().int()),
  publishTime: z.string(),
  timeZone: z.string(),
  language: z.string().nullable(),
  topics: z.array(z.string()),
  tone: z.string().nullable(),
  ctaType: z.string().nullable(),
  ctaUrl: z.string().nullable(),
  historyDays: z.number().int(),
  leadDays: z.number().int(),
  locationIds: z.array(z.string()),
  ownerUserId: z.string().nullable(),
  /** The next posting dates and send instants (ISO) the sweep will draft for, from now. */
  upcoming: z.array(z.object({ date: z.string(), publishAt: z.string() })),
});

type PlanRow = typeof contentPlans.$inferSelect;
function toOut(workspaceId: string, row: PlanRow | undefined, wsZone: string | null) {
  const timeZone = row?.timeZone ?? (wsZone && wsZone !== "UTC" ? wsZone : CONTENT_PLAN_DEFAULT_TIME_ZONE);
  const base = {
    workspaceId,
    exists: Boolean(row),
    enabled: row?.enabled ?? false,
    daysOfWeek: row?.daysOfWeek ?? [0, 1, 2, 3, 4, 5, 6],
    publishTime: row?.publishTime ?? "10:00",
    timeZone,
    language: row?.language ?? null,
    topics: row?.topics ?? [],
    tone: row?.tone ?? null,
    ctaType: row?.ctaType ?? null,
    ctaUrl: row?.ctaUrl ?? null,
    historyDays: row?.historyDays ?? 30,
    leadDays: row?.leadDays ?? 1,
    locationIds: row?.locationIds ?? [],
    ownerUserId: row?.ownerUserId ?? null,
  };
  return { ...base, upcoming: dueDates({ ...base, leadDays: 6 }, new Date()).slice(0, 5).map((d) => ({ date: d.date, publishAt: d.publishAt.toISOString() })) };
}

export const contentPlansGet = defineAction({
  name: "contentPlans.get",
  description:
    "The client's daily content plan: on/off, posting days (0 = Sunday), local send time and time zone (default Asia/Kolkata), language, topics, tone, call to action, duplicate-check window, lead days, target locations, and the next dates it will draft for. A plan that was never saved returns defaults with exists false.",
  input: z.object({ workspaceId: z.uuid() }),
  output: z.object({ plan: planOut }),
  permission: "review:read",
  kind: "read",
  async handler({ tx, actor }, input) {
    await authorizeWorkspace(tx, actor, input.workspaceId, "review:read");
    const [ws] = await tx.select({ timeZone: workspaces.timeZone }).from(workspaces).where(eq(workspaces.id, input.workspaceId));
    const [row] = await tx.select().from(contentPlans).where(eq(contentPlans.workspaceId, input.workspaceId));
    return { plan: toOut(input.workspaceId, row, ws?.timeZone ?? null) };
  },
});

const timeRe = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

export const contentPlansSave = defineAction({
  name: "contentPlans.save",
  description:
    "Create or update the client's daily content plan. When enabled, a worker writes a FRESH AI post for each posting day (today up to leadDays ahead, in the plan's time zone), one per target location, checks it against the last historyDays of posts for repeated wording, and submits it for approval with the planned send time. Nothing is ever published without a person approving it. The saving user becomes the plan owner: drafts are written as them and stop if they lose review:draft for this client. ctaType CALL takes no URL; the others need an https ctaUrl. Needs review:draft.",
  input: z.object({
    workspaceId: z.uuid(),
    enabled: z.boolean(),
    daysOfWeek: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    publishTime: z.string().regex(timeRe, "HH:MM, 24 hour"),
    timeZone: z.string().min(1).max(64),
    language: z.enum(postLanguages).nullable().optional(),
    topics: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
    tone: z.string().trim().max(200).nullable().optional(),
    ctaType: z.enum(POST_LIMITS.ctaActionTypes).nullable().optional(),
    ctaUrl: z.url({ protocol: /^https$/ }).max(2000).nullable().optional(),
    historyDays: z.number().int().min(1).max(365).default(30),
    leadDays: z.number().int().min(0).max(7).default(1),
    locationIds: z.array(z.uuid()).max(500).default([]),
  }),
  output: z.object({ plan: planOut }),
  permission: "review:draft",
  kind: "write",
  approval: "own_flow",
  async preview(_ctx, input) {
    return { summary: `${input.enabled ? "Turn on" : "Save (paused)"} the daily content plan: AI drafts go to approval; nothing is published automatically.` };
  },
  async handler({ tx, actor, audit }, input) {
    await authorizeWorkspace(tx, actor, input.workspaceId, "review:draft");
    if (!isValidTimeZone(input.timeZone)) throw new CoreError("INVALID_INPUT", "Unknown time zone");
    if (input.ctaType && input.ctaType !== "CALL" && !input.ctaUrl) throw new CoreError("INVALID_INPUT", "This call to action needs a URL");
    const locIds = [...new Set(input.locationIds)];
    if (locIds.length > 0) {
      const found = await tx
        .select({ id: locations.id })
        .from(locations)
        .where(and(inArray(locations.id, locIds), eq(locations.workspaceId, input.workspaceId), eq(locations.orgId, actor.orgId)));
      if (found.length !== locIds.length) throw new CoreError("INVALID_INPUT", "Unknown location for this client");
    }
    const values = {
      enabled: input.enabled,
      daysOfWeek: [...new Set(input.daysOfWeek)].sort(),
      publishTime: input.publishTime,
      timeZone: input.timeZone,
      language: input.language ?? null,
      topics: input.topics,
      tone: input.tone || null,
      ctaType: input.ctaType ?? null,
      ctaUrl: input.ctaType && input.ctaType !== "CALL" ? (input.ctaUrl ?? null) : null,
      historyDays: input.historyDays,
      leadDays: input.leadDays,
      locationIds: locIds,
      ownerUserId: actor.userId,
      updatedAt: new Date(),
    };
    const [before] = await tx.select().from(contentPlans).where(eq(contentPlans.workspaceId, input.workspaceId)).for("update");
    const [row] = before
      ? await tx.update(contentPlans).set(values).where(eq(contentPlans.id, before.id)).returning()
      : await tx.insert(contentPlans).values({ ...values, orgId: actor.orgId, workspaceId: input.workspaceId }).returning();
    await audit({ action: before ? "content_plan.update" : "content_plan.create", entityType: "content_plan", entityId: row!.id, before: before ?? null, after: row });
    const [ws] = await tx.select({ timeZone: workspaces.timeZone }).from(workspaces).where(eq(workspaces.id, input.workspaceId));
    return { plan: toOut(input.workspaceId, row, ws?.timeZone ?? null) };
  },
});

const runOut = z.object({
  id: z.string(),
  locationId: z.string(),
  locationName: z.string(),
  runDate: z.string(),
  outcome: z.string(),
  topic: z.string().nullable(),
  postId: z.string().nullable(),
  reason: z.string().nullable(),
  createdAt: z.string(),
});

export const contentPlansRuns = defineAction({
  name: "contentPlans.runs",
  description: "The client's content plan history, newest first: per location and date, the outcome (drafted, blocked, duplicate, skipped_*, failed), topic, post id and a reason code.",
  input: z.object({ workspaceId: z.uuid(), limit: z.number().int().min(1).max(200).default(50) }),
  output: z.object({ runs: z.array(runOut) }),
  permission: "review:read",
  kind: "read",
  async handler({ tx, actor }, input) {
    await authorizeWorkspace(tx, actor, input.workspaceId, "review:read");
    const rows = await tx
      .select({ r: contentPlanRuns, locationName: locations.name, title: locations.title })
      .from(contentPlanRuns)
      .innerJoin(locations, eq(locations.id, contentPlanRuns.locationId))
      .where(and(eq(contentPlanRuns.workspaceId, input.workspaceId), eq(contentPlanRuns.orgId, actor.orgId)))
      .orderBy(desc(contentPlanRuns.runDate), desc(contentPlanRuns.createdAt))
      .limit(input.limit);
    return {
      runs: rows.map(({ r, locationName, title }) => ({
        id: r.id,
        locationId: r.locationId,
        locationName: title ?? locationName,
        runDate: r.runDate,
        outcome: r.outcome,
        topic: r.topic,
        postId: r.postId,
        reason: r.reason,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  },
});

export const contentPlansGenerateNow = defineAction({
  name: "contentPlans.generateNow",
  description:
    "Write the plan's draft now for one posting date (YYYY-MM-DD in the plan's zone; default the next due date) at every target location, and submit each for approval. A date that already has a drafted post at a location is left alone; a failed, blocked, duplicate or skipped attempt is replaced. Works while the plan is paused. One AI call per location, metered like ai.draftPost. NOT_FOUND when the client has no saved plan. Needs review:draft.",
  input: z.object({ workspaceId: z.uuid(), date: z.iso.date().optional() }),
  output: z.object({
    date: z.string(),
    results: z.array(z.object({ locationId: z.string(), outcome: z.string(), postId: z.string().nullable() })),
  }),
  permission: "review:draft",
  kind: "write",
  approval: "own_flow",
  async preview(_ctx, input) {
    return { summary: `Write today's planned AI post${input.date ? ` for ${input.date}` : ""} and submit it for approval. Nothing is published.` };
  },
  async handler({ tx, db, actor, audit }, input) {
    await authorizeWorkspace(tx, actor, input.workspaceId, "review:draft");
    const [plan] = await tx.select().from(contentPlans).where(and(eq(contentPlans.workspaceId, input.workspaceId), eq(contentPlans.orgId, actor.orgId)));
    if (!plan) throw new AccessError("NOT_FOUND", "This client has no content plan yet");
    const date = input.date ?? dueDates({ ...plan, leadDays: 7 }, new Date())[0]?.date;
    if (!date) throw new CoreError("INVALID_INPUT", "No upcoming posting date");
    const publishAt = publishInstant(date, plan.publishTime, plan.timeZone);
    // The person pressing the button becomes the author for this run (they hold review:draft here).
    const runAs = { ...plan, ownerUserId: actor.userId };
    // Clear earlier attempts that produced no post, so they can be retried. On the pool (committed now), not in
    // this transaction: runPlanDraft claims the same unique row on its own connection and would wait on our lock.
    await db
      .delete(contentPlanRuns)
      .where(and(eq(contentPlanRuns.planId, plan.id), eq(contentPlanRuns.runDate, date), ne(contentPlanRuns.outcome, "drafted")));
    const targets = await planLocations(tx, plan);
    const results: { locationId: string; outcome: string; postId: string | null }[] = [];
    // Each location in its own transaction on the pool (ctx.db), as ai.draftPostVariants does: one failure never undoes another.
    for (const locationId of targets) {
      try {
        const r = await runPlanDraft(db, runAs, { locationId, date, publishAt, manual: true });
        results.push({ locationId, outcome: r.outcome, postId: r.postId });
      } catch (e) {
        results.push({ locationId, outcome: "failed", postId: null });
        console.error(`[content-plan] generateNow ${plan.id} ${locationId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await audit({ action: "content_plan.generate_now", entityType: "content_plan", entityId: plan.id, after: { date, results } });
    return { date, results };
  },
});
