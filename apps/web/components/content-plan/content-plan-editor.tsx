"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { contentPlans_generateNow, contentPlans_save } from "../../app/_generated/actions";
import { failureLabel } from "../../lib/failure-labels";
import { TableWrap, tdClass, thClass } from "../page-parts";
import { runCall } from "../post-card";
import { buttonClass, ErrorText, inputClass, Panel, secondaryButtonClass } from "../ui";

export type PlanView = {
  exists: boolean;
  enabled: boolean;
  daysOfWeek: number[];
  publishTime: string;
  timeZone: string;
  language: string | null;
  topics: string[];
  tone: string | null;
  ctaType: string | null;
  ctaUrl: string | null;
  historyDays: number;
  leadDays: number;
  locationIds: string[];
  upcoming: { date: string; publishAt: string }[];
};
export type PlanRun = { id: string; locationName: string; runDate: string; outcome: string; topic: string | null; postId: string | null; reason: string | null };

const CTAS = ["", "LEARN_MORE", "BOOK", "CALL", "ORDER", "SHOP", "SIGN_UP"] as const;
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "America/Chicago", "America/Los_Angeles", "Australia/Sydney", "UTC"];

export function ContentPlanEditor({
  workspaceId,
  plan,
  runs,
  locations,
  languages,
  canEdit,
}: {
  workspaceId: string;
  plan: PlanView;
  runs: PlanRun[];
  locations: { id: string; name: string }[];
  languages: readonly { code: string; label: string }[];
  canEdit: boolean;
}) {
  const t = useTranslations("contentPlan");
  const router = useRouter();
  const [f, setF] = useState({
    ...plan,
    topicsText: plan.topics.join("\n"),
    tone: plan.tone ?? "",
    ctaType: plan.ctaType ?? "",
    ctaUrl: plan.ctaUrl ?? "",
    language: plan.language ?? "",
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const set = (patch: Partial<typeof f>) => {
    setF({ ...f, ...patch });
    setNotice(null);
  };
  const needsUrl = f.ctaType !== "" && f.ctaType !== "CALL";
  const valid = f.daysOfWeek.length > 0 && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(f.publishTime) && (!needsUrl || /^https:\/\//.test(f.ctaUrl));

  async function save() {
    setBusy("save");
    setError(null);
    const r = await runCall(() =>
      contentPlans_save({
        workspaceId,
        enabled: f.enabled,
        daysOfWeek: f.daysOfWeek,
        publishTime: f.publishTime,
        timeZone: f.timeZone,
        language: f.language || null,
        topics: f.topicsText.split("\n").map((s) => s.trim()).filter(Boolean),
        tone: f.tone.trim() || null,
        ctaType: f.ctaType || null,
        ctaUrl: needsUrl ? f.ctaUrl.trim() : null,
        historyDays: f.historyDays,
        leadDays: f.leadDays,
        locationIds: f.locationIds,
      }),
    );
    setBusy(null);
    if ("error" in r) return setError(r.error);
    setNotice(t("saved"));
    router.refresh();
  }

  async function generate() {
    setBusy("generate");
    setError(null);
    const r = await runCall<{ date: string; results: { outcome: string }[] }>(() => contentPlans_generateNow({ workspaceId }));
    setBusy(null);
    if ("error" in r) return setError(r.error);
    const drafted = r.data.results.filter((x) => x.outcome === "drafted").length;
    setNotice(t("generated", { date: r.data.date, drafted, total: r.data.results.length }));
    router.refresh();
  }

  const days = [0, 1, 2, 3, 4, 5, 6];
  return (
    <div className="flex flex-col gap-5">
      <p role="note" className="max-w-3xl rounded-control border border-border bg-muted px-3 py-2 text-sm">{t("safety")}</p>
      <Panel title={t("settingsTitle")}>
        <fieldset disabled={!canEdit} className="flex flex-col gap-4">
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            {f.enabled ? t("on") : t("paused")}
          </label>
          <fieldset className="flex flex-col gap-1 text-sm">
            <legend className="font-medium">{t("days")}</legend>
            <div className="flex flex-wrap gap-3">
              {days.map((d) => (
                <label key={d} className="flex items-center gap-1">
                  <input type="checkbox" checked={f.daysOfWeek.includes(d)}
                    onChange={(e) => set({ daysOfWeek: e.target.checked ? [...f.daysOfWeek, d].sort() : f.daysOfWeek.filter((x) => x !== d) })} />
                  {t(`day.${d}`)}
                </label>
              ))}
            </div>
            <div className="flex gap-2">
              <button type="button" className="text-xs font-semibold text-brand-text underline" onClick={() => set({ daysOfWeek: days })}>{t("everyDay")}</button>
              <button type="button" className="text-xs font-semibold text-brand-text underline" onClick={() => set({ daysOfWeek: [1, 2, 3, 4, 5] })}>{t("weekdays")}</button>
            </div>
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="flex flex-col gap-1 text-sm">
              {t("time")}
              <input type="time" className={inputClass} value={f.publishTime} onChange={(e) => set({ publishTime: e.target.value })} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("timeZone")}
              <input className={inputClass} list="plan-zones" value={f.timeZone} onChange={(e) => set({ timeZone: e.target.value })} />
              <datalist id="plan-zones">{ZONES.map((z) => <option key={z} value={z} />)}</datalist>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("language")}
              <select className={inputClass} value={f.language} onChange={(e) => set({ language: e.target.value })}>
                <option value="">{t("clientDefault")}</option>
                {languages.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </label>
          </div>
          <label className="flex flex-col gap-1 text-sm">
            {t("topics")}
            <textarea rows={4} className={`${inputClass} py-2`} value={f.topicsText} placeholder={t("topicsPlaceholder")} onChange={(e) => set({ topicsText: e.target.value })} />
            <span className="text-xs text-muted-foreground">{t("topicsHelp")}</span>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            {t("tone")}
            <input className={inputClass} value={f.tone} maxLength={200} placeholder={t("tonePlaceholder")} onChange={(e) => set({ tone: e.target.value })} />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              {t("cta")}
              <select className={inputClass} value={f.ctaType} onChange={(e) => set({ ctaType: e.target.value })}>
                {CTAS.map((c) => <option key={c} value={c}>{c === "" ? t("noCta") : t(`ctaType.${c}`)}</option>)}
              </select>
            </label>
            {needsUrl && (
              <label className="flex flex-col gap-1 text-sm">
                {t("ctaUrl")}
                <input type="url" className={inputClass} value={f.ctaUrl} placeholder="https://" onChange={(e) => set({ ctaUrl: e.target.value })} />
              </label>
            )}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-sm">
              {t("historyDays")}
              <input type="number" min={1} max={365} className={inputClass} value={f.historyDays} onChange={(e) => set({ historyDays: Math.max(1, Math.min(365, Number(e.target.value) || 30)) })} />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              {t("leadDays")}
              <input type="number" min={0} max={7} className={inputClass} value={f.leadDays} onChange={(e) => set({ leadDays: Math.max(0, Math.min(7, Number(e.target.value) || 0)) })} />
            </label>
          </div>
          <fieldset className="flex flex-col gap-1 text-sm">
            <legend className="font-medium">{t("locations")}</legend>
            <p className="text-xs text-muted-foreground">{t("locationsHelp")}</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {locations.map((l) => (
                <label key={l.id} className="flex items-center gap-2">
                  <input type="checkbox" checked={f.locationIds.includes(l.id)}
                    onChange={(e) => set({ locationIds: e.target.checked ? [...f.locationIds, l.id] : f.locationIds.filter((x) => x !== l.id) })} />
                  {l.name}
                </label>
              ))}
            </div>
          </fieldset>
        </fieldset>
        {canEdit && (
          <div className="mt-4 flex flex-wrap gap-2">
            <button type="button" className={buttonClass} disabled={!valid || busy !== null} onClick={() => void save()}>{busy === "save" ? t("saving") : t("save")}</button>
            <button type="button" className={secondaryButtonClass} disabled={!plan.exists || busy !== null} onClick={() => void generate()}>
              {busy === "generate" ? t("generating") : t("generateNow")}
            </button>
          </div>
        )}
        {notice && <p role="status" className="mt-2 text-sm text-good">{notice}</p>}
        <ErrorText message={error} />
      </Panel>

      {plan.exists && (
        <Panel title={t("upcomingTitle")}>
          {plan.upcoming.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noUpcoming")}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {plan.upcoming.map((u) => (
                <li key={u.date}>{u.date} · {new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: plan.timeZone }).format(new Date(u.publishAt))} ({plan.timeZone})</li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      <Panel title={t("historyTitle")}>
        {runs.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noHistory")}</p>
        ) : (
          <TableWrap>
            <table className="w-full text-left text-sm">
              <caption className="sr-only">{t("historyTitle")}</caption>
              <thead className="border-b border-border bg-muted">
                <tr>
                  <th scope="col" className={thClass}>{t("date")}</th>
                  <th scope="col" className={thClass}>{t("location")}</th>
                  <th scope="col" className={thClass}>{t("topic")}</th>
                  <th scope="col" className={thClass}>{t("outcome")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className={`${tdClass} tabular-nums`}>{r.runDate}</td>
                    <td className={tdClass}>{r.locationName}</td>
                    <td className={tdClass}>{r.topic ?? "—"}</td>
                    <td className={tdClass}>
                      {r.outcome === "drafted" && r.postId ? (
                        <Link className="font-semibold text-brand-text underline" href={`/approvals?ws=${workspaceId}`}>{t("outcomes.drafted")}</Link>
                      ) : (
                        t.has(`outcomes.${r.outcome}`) ? t(`outcomes.${r.outcome}`) : r.outcome
                      )}
                      {r.reason && r.outcome !== "drafted" && <span className="block text-xs text-muted-foreground">{failureLabel(r.reason)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        )}
      </Panel>
    </div>
  );
}
