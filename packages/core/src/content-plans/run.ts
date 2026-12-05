import { and, desc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { contentPlanRuns, contentPlans, locations, posts, type Db, type Tx } from "@opengmb/db";
import { isOrgBlocked } from "../account-state";
import { loadActor, type Actor } from "../actor";
import { draftPlanPost, postOpening } from "../actions/aiPosts";
import { insertDraft, postsSubmit } from "../actions/posts";
import { aiEnv, getAiModel } from "../ai/model";
import { aiEnabledForOrg } from "../ai/switch";
import { writeAudit } from "../audit";
import { CreditExhaustedError, isReadOnlyAccount } from "../billing";
import { CoreError } from "../errors";
import { roleHasPermission } from "../permissions";
import type { ActionContext } from "../registry";
import { closestRecent, DUPLICATE_THRESHOLD, dueDates, pickTopic } from "./schedule";

export const CONTENT_PLAN_SWEEP_QUEUE = "content_plan.sweep";
/** Every 15 minutes (UTC); each plan's own zone decides the dates. */
export const CONTENT_PLAN_SWEEP_CRON = "*/15 * * * *";

export type PlanRow = typeof contentPlans.$inferSelect;
export type PlanRunOutcome =
  | "drafted"
  | "blocked"
  | "duplicate"
  | "already_ran"
  | "skipped_no_actor"
  | "skipped_ai_unavailable"
  | "skipped_no_credit"
  | "skipped_paused"
  | "failed";

/** The most recent posts read for repeats (per plan, within history_days). */
const RECENT_LIMIT = 60;

async function recentPosts(tx: Tx, plan: PlanRow, now: Date) {
  const since = new Date(now.getTime() - plan.historyDays * 86_400_000);
  const rows = await tx
    .select({ summary: posts.summary })
    .from(posts)
    .where(and(eq(posts.workspaceId, plan.workspaceId), gte(posts.createdAt, since), isNotNull(posts.summary)))
    .orderBy(desc(posts.createdAt))
    .limit(RECENT_LIMIT);
  const topics = await tx
    .select({ topic: contentPlanRuns.topic })
    .from(contentPlanRuns)
    .where(and(eq(contentPlanRuns.planId, plan.id), gte(contentPlanRuns.createdAt, since), isNotNull(contentPlanRuns.topic)))
    .orderBy(contentPlanRuns.createdAt);
  return {
    summaries: rows.map((r) => r.summary ?? "").filter(Boolean),
    topics: topics.map((t) => t.topic!),
  };
}

/**
 * Write the plan's post for ONE location and ONE local date, and submit it for approval. Idempotent: the
 * (plan, location, date) run row is claimed first, so a second sweep or a retry writes nothing. Acts as the
 * plan's owner, who must still hold review:draft for this client. Never publishes: posts always need a
 * person to approve them, and the approver schedules it (the draft carries the planned send time).
 */
export async function runPlanDraft(
  db: Db,
  plan: PlanRow,
  p: { locationId: string; date: string; publishAt: Date; now?: Date; manual?: boolean },
): Promise<{ outcome: PlanRunOutcome; postId: string | null; runId: string | null }> {
  const now = p.now ?? new Date();
  return db.transaction(async (tx) => {
    const [claim] = await tx
      .insert(contentPlanRuns)
      .values({ orgId: plan.orgId, planId: plan.id, workspaceId: plan.workspaceId, locationId: p.locationId, runDate: p.date })
      .onConflictDoNothing()
      .returning({ id: contentPlanRuns.id });
    if (!claim) return { outcome: "already_ran" as const, postId: null, runId: null };

    const finish = async (outcome: PlanRunOutcome, extra: { postId?: string | null; topic?: string | null; reason?: string | null } = {}) => {
      await tx
        .update(contentPlanRuns)
        .set({ outcome, postId: extra.postId ?? null, topic: extra.topic ?? null, reason: extra.reason ?? null, updatedAt: new Date() })
        .where(eq(contentPlanRuns.id, claim.id));
      // Outcome, ids and reason codes only; never post text.
      await writeAudit(tx, {
        orgId: plan.orgId,
        actorUserId: null,
        actorType: "system",
        surface: "worker",
        action: "content_plan.run",
        entityType: "content_plan",
        entityId: plan.id,
        after: { outcome, date: p.date, locationId: p.locationId, postId: extra.postId ?? null, reason: extra.reason ?? null, manual: Boolean(p.manual) },
      });
      return { outcome, postId: extra.postId ?? null, runId: claim.id };
    };

    if (!plan.enabled && !p.manual) return finish("skipped_paused");
    let actor: Actor;
    try {
      actor = await loadActor(db, { userId: plan.ownerUserId, orgId: plan.orgId, surface: "worker", actorType: "system" });
    } catch {
      return finish("skipped_no_actor", { reason: "plan owner is no longer a member" });
    }
    if (!roleHasPermission(actor.role, "review:draft") || (actor.workspaceIds !== "all" && !actor.workspaceIds.includes(plan.workspaceId))) {
      return finish("skipped_no_actor", { reason: "plan owner can no longer draft for this client" });
    }
    if (!getAiModel(aiEnv())) return finish("skipped_ai_unavailable", { reason: "no AI key on this server" });
    if (!(await aiEnabledForOrg(tx, plan.orgId))) return finish("skipped_ai_unavailable", { reason: "AI switched off for the account" });
    if (await isReadOnlyAccount(tx, plan.orgId, now, aiEnv())) return finish("skipped_no_credit", { reason: "read_only" });

    const ctx: ActionContext = {
      tx,
      db,
      actor,
      audit: async (entry) => {
        await writeAudit(tx, { ...entry, orgId: plan.orgId, actorUserId: null, actorType: "system", surface: "worker" });
      },
      afterCommit: () => {},
    };
    const recent = await recentPosts(tx, plan, now);
    const topic = pickTopic(plan.topics, recent.topics, p.date);
    const avoidOpenings = recent.summaries.slice(0, 6).map(postOpening);
    const dateLabel = new Intl.DateTimeFormat("en", { weekday: "long", day: "numeric", month: "long", timeZone: plan.timeZone }).format(p.publishAt);

    // Up to two attempts: the second is told what the first repeated.
    let text: string | null = null;
    let warnings: string[] = [];
    for (let attempt = 0; attempt < 2 && text === null; attempt++) {
      let d;
      try {
        d = await tx.transaction((sp) =>
          draftPlanPost(
            { ...ctx, tx: sp },
            {
              workspaceId: plan.workspaceId,
              locationId: p.locationId,
              topic,
              tone: plan.tone,
              language: plan.language,
              avoidOpenings,
              avoidThemes: attempt === 0 ? recent.topics.slice(-8) : recent.summaries.slice(0, 8),
              dateLabel,
            },
          ),
        );
      } catch (e) {
        if (e instanceof CreditExhaustedError) return finish("skipped_no_credit", { topic, reason: "credit" });
        if (e instanceof CoreError && e.message.startsWith("AI_BUDGET_EXCEEDED")) return finish("skipped_no_credit", { topic, reason: "monthly_limit" });
        if (e instanceof CoreError && e.code === "NOT_FOUND") return finish("failed", { topic, reason: "location not found for this client" });
        throw e;
      }
      if (d.status === "blocked") return finish("blocked", { topic, reason: `guardrail_blocked:${d.blockedRuleIds.join(",")}` });
      const close = closestRecent(d.draft ?? "", recent.summaries);
      if (close.score < DUPLICATE_THRESHOLD) {
        text = d.draft;
        warnings = d.warningRuleIds;
      }
    }
    if (text === null) return finish("duplicate", { topic, reason: "too close to a recent post twice" });

    try {
      const out = await tx.transaction(async (sp) => {
        const save: ActionContext = { ...ctx, tx: sp };
        const row = await insertDraft(save, {
          workspaceId: plan.workspaceId,
          locationIds: [p.locationId],
          topicType: "STANDARD",
          summary: text,
          ...(plan.language ? { language: plan.language as never } : {}),
          ...(p.publishAt.getTime() > Date.now() ? { scheduledFor: p.publishAt.toISOString() } : {}),
          ...(plan.ctaType ? { cta: { actionType: plan.ctaType as never, ...(plan.ctaType !== "CALL" && plan.ctaUrl ? { url: plan.ctaUrl } : {}) } } : {}),
        } as Parameters<typeof insertDraft>[1]);
        // Posts never auto-approve: warnings are stored on the post for the approver to read.
        const sub = await postsSubmit.handler(save, { id: row.id, acknowledgeWarnings: true });
        if (sub.outcome === "blocked") throw new CoreError("CONFLICT", "blocked at submit");
        return row.id;
      });
      return finish("drafted", { postId: out, topic, reason: warnings.length ? `warnings:${warnings.join(",")}` : null });
    } catch (e) {
      if (e instanceof CoreError) return finish("failed", { topic, reason: e.message.slice(0, 200) });
      throw e;
    }
  });
}

/** The plan's target locations: the chosen ones, or every active location of the client; Google-linked only. */
export async function planLocations(db: Db | Tx, plan: PlanRow): Promise<string[]> {
  const rows = await db
    .select({ id: locations.id })
    .from(locations)
    .where(
      and(
        eq(locations.workspaceId, plan.workspaceId),
        eq(locations.orgId, plan.orgId),
        eq(locations.status, "active"),
        isNotNull(locations.googleLocationId),
        plan.locationIds.length > 0 ? inArray(locations.id, plan.locationIds) : undefined,
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * The worker sweep: every enabled plan, every due date (today .. today + lead_days in the plan's zone), every
 * target location. Each draft is its own transaction, so one failing client or location never stops the rest.
 */
export async function sweepContentPlans(db: Db, now: Date = new Date()) {
  const plans = await db.select().from(contentPlans).where(eq(contentPlans.enabled, true));
  const counts: Partial<Record<PlanRunOutcome | "error", number>> = {};
  for (const plan of plans) {
    if (await isOrgBlocked(db, plan.orgId)) continue;
    let targets: string[];
    try {
      targets = await planLocations(db, plan);
    } catch {
      counts.error = (counts.error ?? 0) + 1;
      continue;
    }
    for (const due of dueDates(plan, now)) {
      for (const locationId of targets) {
        try {
          const r = await runPlanDraft(db, plan, { locationId, date: due.date, publishAt: due.publishAt, now });
          counts[r.outcome] = (counts[r.outcome] ?? 0) + 1;
        } catch (e) {
          counts.error = (counts.error ?? 0) + 1;
          console.error(`[content-plan] plan ${plan.id} location ${locationId} ${due.date}: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    }
  }
  return { plans: plans.length, counts };
}
