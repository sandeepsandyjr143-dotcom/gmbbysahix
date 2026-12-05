import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { locationsList, workspacesList } from "@opengmb/core";
import { roleHasPermission } from "@opengmb/core";
import { ServicesWorkbench } from "../../../components/services/services-workbench";
import { EmptyState, ErrorText, linkClass, PageHeader } from "../../../components/ui";
import { actorContextFor } from "../../../lib/auth";
import { requireUser } from "../../../lib/guard";
import { locations_list, workspaces_list } from "../../_generated/actions";

type Handler<T extends { handler: (...a: never[]) => unknown }> = Awaited<ReturnType<T["handler"]>>;

/** Agency-wide services: every location of every client the caller may see (scoped by core). */
export default async function ServicesPage() {
  const { userId } = await requireUser();
  const t = await getTranslations("services");
  const { role } = await actorContextFor(userId);
  const [ws, locs] = await Promise.all([workspaces_list(), locations_list({ status: "active" })]);
  let body;
  if (!ws.ok) body = <ErrorText message={`${ws.error.code}: ${ws.error.message}`} />;
  else if (!locs.ok) body = <ErrorText message={`${locs.error.code}: ${locs.error.message}`} />;
  else {
    const workspaces = (ws.data as Handler<typeof workspacesList>).workspaces;
    const names = new Map(workspaces.map((w) => [w.id, w.name]));
    const rows = (locs.data as Handler<typeof locationsList>).locations;
    body =
      workspaces.length === 0 ? (
        <EmptyState title={t("noClients")} action={<Link href="/workspaces" className={linkClass}>{t("client")}</Link>}>
          {t("intro")}
        </EmptyState>
      ) : (
        <ServicesWorkbench
          canEdit={roleHasPermission(role, "profile:edit")}
          locations={rows
            .map((l) => ({
              id: l.id,
              name: l.title ?? l.name,
              workspaceId: l.workspaceId,
              workspaceName: names.get(l.workspaceId) ?? "",
              linked: Boolean(l.googleLocationId) && !l.needsRelink,
            }))
            .sort((a, b) => a.workspaceName.localeCompare(b.workspaceName) || a.name.localeCompare(b.name))}
        />
      );
  }
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t("title")} description={t("intro")} />
      {body}
    </div>
  );
}
