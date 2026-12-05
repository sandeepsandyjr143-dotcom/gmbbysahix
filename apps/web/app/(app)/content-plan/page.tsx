import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { contentPlansGet, contentPlansRuns, locationsList, workspacesList } from "@opengmb/core";
import { POST_LANGUAGES, roleHasPermission } from "@opengmb/core";
import { ChooseClient } from "../../../components/choose-client";
import { ContentPlanEditor } from "../../../components/content-plan/content-plan-editor";
import { EmptyState, ErrorText, linkClass, PageHeader } from "../../../components/ui";
import { actorContextFor } from "../../../lib/auth";
import { requireUser } from "../../../lib/guard";
import { currentScope } from "../../../lib/scope-server";
import { contentPlans_get, contentPlans_runs, locations_list, workspaces_list } from "../../_generated/actions";

type Handler<T extends { handler: (...a: never[]) => unknown }> = Awaited<ReturnType<T["handler"]>>;

/** One client's daily content plan: the client comes from the scope switcher, with an inline picker under All clients. */
export default async function ContentPlanPage({ searchParams }: { searchParams: Promise<{ ws?: string }> }) {
  const { userId } = await requireUser();
  const { role } = await actorContextFor(userId);
  const t = await getTranslations("contentPlan");
  const scope = await currentScope((await searchParams).ws);
  const ws = await workspaces_list();
  if (!ws.ok) return <ErrorText message={`${ws.error.code}: ${ws.error.message}`} />;
  const workspaces = (ws.data as Handler<typeof workspacesList>).workspaces;
  const current = workspaces.find((w) => w.id === scope.onlyWorkspaceId) ?? (workspaces.length === 1 ? workspaces[0] : undefined);

  let body;
  if (workspaces.length === 0) {
    body = <EmptyState title={t("noClients")} action={<Link href="/workspaces" className={linkClass}>{t("clients")}</Link>}>{t("intro")}</EmptyState>;
  } else if (!current) {
    body = <ChooseClient title={t("pickClient")} text={t("intro")} path="/content-plan" workspaces={workspaces} />;
  } else {
    const [plan, runs, locs] = await Promise.all([
      contentPlans_get({ workspaceId: current.id }),
      contentPlans_runs({ workspaceId: current.id, limit: 60 }),
      locations_list({ workspaceId: current.id, status: "active" }),
    ]);
    if (!plan.ok) body = <ErrorText message={`${plan.error.code}: ${plan.error.message}`} />;
    else {
      body = (
        <div className="flex flex-col gap-4">
          <p className="text-sm">{t("forClient", { name: current.name })}</p>
          <ContentPlanEditor
            key={current.id}
            workspaceId={current.id}
            plan={(plan.data as Handler<typeof contentPlansGet>).plan}
            runs={runs.ok ? (runs.data as Handler<typeof contentPlansRuns>).runs : []}
            locations={locs.ok ? (locs.data as Handler<typeof locationsList>).locations.map((l) => ({ id: l.id, name: l.title ?? l.name })) : []}
            languages={POST_LANGUAGES}
            canEdit={roleHasPermission(role, "review:draft")}
          />
        </div>
      );
    }
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      {body}
    </div>
  );
}
