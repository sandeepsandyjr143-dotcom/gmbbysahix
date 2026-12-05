import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { agencyOverview } from "@opengmb/core";
import { agency_overview } from "../../app/_generated/actions";
import { TableWrap, tdClass, thClass } from "../page-parts";
import { Panel } from "../ui";

type Handler<T extends { handler: (...a: never[]) => unknown }> = Awaited<ReturnType<T["handler"]>>;

/** The agency's clients in one table (server component): work waiting, review health, sync and plan state. */
export async function ClientsOverview({ day }: { day: (iso: string) => string }) {
  const t = await getTranslations("home.clientsOverview");
  const r = await agency_overview({});
  if (!r.ok) return null;
  const clients = (r.data as Handler<typeof agencyOverview>).clients;
  if (clients.length < 2) return null;
  return (
    <Panel title={t("title")}>
      <p className="mb-2 text-xs text-muted-foreground">{t("note")}</p>
      <TableWrap>
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{t("title")}</caption>
          <thead className="border-b border-border bg-muted">
            <tr>
              <th scope="col" className={thClass}>{t("client")}</th>
              <th scope="col" className={thClass}>{t("locations")}</th>
              <th scope="col" className={thClass}>{t("approvals")}</th>
              <th scope="col" className={thClass}>{t("scheduled")}</th>
              <th scope="col" className={thClass}>{t("unanswered")}</th>
              <th scope="col" className={thClass}>{t("rating")}</th>
              <th scope="col" className={thClass}>{t("lastSync")}</th>
              <th scope="col" className={thClass}>{t("failures")}</th>
              <th scope="col" className={thClass}>{t("plan")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {clients.map((c) => (
              <tr key={c.workspaceId}>
                <th scope="row" className={`${tdClass} font-semibold`}>
                  <Link href={`/?ws=${c.workspaceId}`} className="text-brand-text underline-offset-2 hover:underline">{c.name}</Link>
                </th>
                <td className={`${tdClass} tabular-nums`}>
                  {c.activeLocations}
                  {c.needsRelink > 0 && <span className="block text-xs text-warn">{t("relink", { n: c.needsRelink })}</span>}
                </td>
                <td className={`${tdClass} tabular-nums`}>
                  {c.pendingApprovals > 0 ? <Link href={`/approvals?ws=${c.workspaceId}`} className="font-semibold text-brand-text underline">{c.pendingApprovals}</Link> : 0}
                </td>
                <td className={`${tdClass} tabular-nums`}>{c.scheduledPosts}</td>
                <td className={`${tdClass} tabular-nums`}>
                  {c.unanswered > 0 ? <Link href={`/reviews?ws=${c.workspaceId}`} className="text-brand-text underline">{c.unanswered}</Link> : 0}
                  {c.unansweredNegative > 0 && <span className="block text-xs font-semibold text-bad">{t("negative", { n: c.unansweredNegative })}</span>}
                </td>
                <td className={`${tdClass} tabular-nums`}>{c.averageRatingSynced?.toFixed(2) ?? "—"}</td>
                <td className={tdClass}>{c.lastReviewSyncAt ? day(c.lastReviewSyncAt) : t("never")}</td>
                <td className={`${tdClass} tabular-nums ${c.recentFailures > 0 ? "font-semibold text-bad" : ""}`}>{c.recentFailures}</td>
                <td className={tdClass}>
                  <Link href={`/content-plan?ws=${c.workspaceId}`} className="underline-offset-2 hover:underline">{t(`planState.${c.contentPlan}`)}</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </Panel>
  );
}
