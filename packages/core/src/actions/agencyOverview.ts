import { sql } from "drizzle-orm";
import { z } from "zod";
import { workspaceScope } from "../actor";
import { defineAction } from "../registry";

const clientOut = z.object({
  workspaceId: z.string(),
  name: z.string(),
  activeLocations: z.number().int(),
  /** Active locations whose Google connection was removed (re-import to re-link). */
  needsRelink: z.number().int(),
  /** Posts, review replies and profile/service change sets waiting for approval. */
  pendingApprovals: z.number().int(),
  scheduledPosts: z.number().int(),
  /** Posts and profile change sets that failed in the last 7 days. */
  recentFailures: z.number().int(),
  /** Synced reviews without a reply on Google. */
  unanswered: z.number().int(),
  /** Unanswered 1 or 2 star reviews. */
  unansweredNegative: z.number().int(),
  reviewsLast30Days: z.number().int(),
  /** Mean star rating of the reviews synced into OpenGMB (all time); null when there are none. Not Google's own figure. */
  averageRatingSynced: z.number().nullable(),
  /** When a review sync for one of its locations last finished; null when never. */
  lastReviewSyncAt: z.string().nullable(),
  /** "on", "paused" or "none". */
  contentPlan: z.enum(["on", "paused", "none"]),
});

/**
 * One row per client the caller can see: work waiting, review health and sync status, from data OpenGMB
 * already stores (nothing is called on Google, nothing is estimated). One SQL statement; the workspace filter
 * comes from the actor (org + scope), never from input.
 */
export const agencyOverview = defineAction({
  name: "agency.overview",
  description:
    "Per-client agency summary for the caller's clients: active locations, locations needing a Google re-link, items waiting for approval (posts, review replies, profile/service changes), scheduled posts, failures in the last 7 days, unanswered and unanswered 1-2 star reviews, reviews in the last 30 days, the mean rating of synced reviews (OpenGMB's copy, not Google's figure), the last finished review sync and the content plan state. Reads stored data only.",
  input: z.object({}),
  output: z.object({ clients: z.array(clientOut) }),
  permission: "workspace:read",
  kind: "read",
  async handler({ tx, actor }) {
    const scope = workspaceScope(actor);
    // Parameterised ids only; a client user with no clients matches nothing.
    const scoped =
      scope === "all" ? sql`true` : scope.length === 0 ? sql`false` : sql`w.id IN (${sql.join(scope.map((id) => sql`${id}::uuid`), sql`, `)})`;
    const rows = await tx.execute<{
      workspace_id: string;
      name: string;
      active_locations: number;
      needs_relink: number;
      pending_approvals: number;
      scheduled_posts: number;
      recent_failures: number;
      unanswered: number;
      unanswered_negative: number;
      reviews_30d: number;
      avg_rating: string | null;
      last_sync: Date | string | null;
      plan_enabled: boolean | null;
    }>(sql`
      SELECT w.id AS workspace_id, w.name,
        (SELECT count(*)::int FROM locations l WHERE l.workspace_id = w.id AND l.status = 'active') AS active_locations,
        (SELECT count(*)::int FROM locations l WHERE l.workspace_id = w.id AND l.status = 'active'
            AND l.connection_id IS NULL AND l.google_location_id IS NOT NULL) AS needs_relink,
        (SELECT count(*)::int FROM posts p WHERE p.workspace_id = w.id AND p.status = 'pending_approval')
          + (SELECT count(*)::int FROM review_replies rr JOIN reviews r ON r.id = rr.review_id
               WHERE r.workspace_id = w.id AND rr.status = 'pending_approval')
          + (SELECT count(*)::int FROM profile_change_sets c WHERE c.workspace_id = w.id AND c.status = 'pending_approval') AS pending_approvals,
        (SELECT count(*)::int FROM posts p WHERE p.workspace_id = w.id AND p.status = 'scheduled') AS scheduled_posts,
        (SELECT count(*)::int FROM posts p WHERE p.workspace_id = w.id AND p.status = 'failed' AND p.updated_at > now() - interval '7 days')
          + (SELECT count(*)::int FROM profile_change_sets c WHERE c.workspace_id = w.id AND c.status IN ('failed', 'partially_applied')
               AND c.updated_at > now() - interval '7 days') AS recent_failures,
        (SELECT count(*)::int FROM reviews r JOIN locations l ON l.id = r.location_id
            WHERE r.workspace_id = w.id AND l.status = 'active' AND r.reply_comment IS NULL) AS unanswered,
        (SELECT count(*)::int FROM reviews r JOIN locations l ON l.id = r.location_id
            WHERE r.workspace_id = w.id AND l.status = 'active' AND r.reply_comment IS NULL AND r.star_rating <= 2) AS unanswered_negative,
        (SELECT count(*)::int FROM reviews r WHERE r.workspace_id = w.id AND r.create_time > now() - interval '30 days') AS reviews_30d,
        (SELECT round(avg(r.star_rating)::numeric, 2) FROM reviews r WHERE r.workspace_id = w.id AND r.star_rating IS NOT NULL) AS avg_rating,
        (SELECT max(s.finished_at) FROM review_syncs s JOIN locations l ON l.id = s.location_id
            WHERE l.workspace_id = w.id AND s.status = 'done') AS last_sync,
        (SELECT cp.enabled FROM content_plans cp WHERE cp.workspace_id = w.id) AS plan_enabled
      FROM workspaces w
      WHERE w.org_id = ${actor.orgId} AND ${scoped}
      ORDER BY w.name`);
    return {
      clients: [...rows].map((r) => ({
        workspaceId: r.workspace_id,
        name: r.name,
        activeLocations: Number(r.active_locations),
        needsRelink: Number(r.needs_relink),
        pendingApprovals: Number(r.pending_approvals),
        scheduledPosts: Number(r.scheduled_posts),
        recentFailures: Number(r.recent_failures),
        unanswered: Number(r.unanswered),
        unansweredNegative: Number(r.unanswered_negative),
        reviewsLast30Days: Number(r.reviews_30d),
        averageRatingSynced: r.avg_rating === null ? null : Number(r.avg_rating),
        lastReviewSyncAt: r.last_sync === null ? null : new Date(r.last_sync).toISOString(),
        contentPlan: r.plan_enabled === null ? ("none" as const) : r.plan_enabled ? ("on" as const) : ("paused" as const),
      })),
    };
  },
});
