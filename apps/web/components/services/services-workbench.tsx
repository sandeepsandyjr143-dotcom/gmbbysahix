"use client";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { draftRowToItem, validateServiceRows, type RowProblem, type ServiceDraftRow } from "@opengmb/core/service-rows";
import { profile_preview, profile_propose, services_list } from "../../app/_generated/actions";
import { failureLabel } from "../../lib/failure-labels";
import { parseServiceRows, toCsv, typeLabel } from "../../lib/services-csv";
import { diffCounts, serviceDiff, type DiffLine } from "../../lib/services-diff";
import { Pill, TableWrap, tdClass, thClass } from "../page-parts";
import { runCall } from "../post-card";
import { buttonClass, destructiveButtonClass, ErrorText, inputClass, Panel, secondaryButtonClass } from "../ui";

export type WbLocation = { id: string; name: string; workspaceId: string; workspaceName: string; linked: boolean };
type SvcRow = { key: string; type: "free_form" | "structured"; name: string; description: string; category: string | null; serviceTypeId: string | null; price: string | null };
type Retrieved = {
  locationId: string;
  locationName: string;
  workspaceId: string;
  workspaceName: string;
  error: string | null;
  canModifyServiceList: boolean | null;
  categories: { id: string; displayName: string | null; primary: boolean }[];
  services: SvcRow[];
};
type PreviewLoc = {
  locationId: string;
  locationName: string;
  error: string | null;
  current: unknown;
  changes: { field: string; before: unknown; after: unknown }[];
  noChange: boolean;
  guardrail: { ok: boolean; violations: { ruleId: string; severity: string; message: string }[] } | null;
  serviceOps: { missing: string[] } | null;
};
type WsPreview = { workspaceId: string; workspaceName: string; locations: PreviewLoc[] };
type Proposed = { workspaceId: string; workspaceName: string; id?: string; status?: string; error?: string };
type EditorRow = ServiceDraftRow & { id: number; selected: boolean };

/** Google reads per services.list call: the action's own cap. */
const READ_BATCH = 100;
const PAGE = 50;
let nextId = 1;
const blankRow = (): EditorRow => ({ id: nextId++, selected: false, name: "", description: "", type: "free_form", category: "" });

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function ServicesWorkbench({ locations, canEdit }: { locations: WbLocation[]; canEdit: boolean }) {
  const t = useTranslations("services");
  const clients = useMemo(() => [...new Map(locations.map((l) => [l.workspaceId, l.workspaceName])).entries()], [locations]);
  const [client, setClient] = useState<string>("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retrieved, setRetrieved] = useState<Retrieved[] | null>(null);
  const [tab, setTab] = useState<"list" | "compare" | "edit">("list");
  const [q, setQ] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | "free_form" | "structured">("");
  const [page, setPage] = useState(0);
  // Changes to existing services, chosen in the retrieved table: description edits and removals, by key.
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [removals, setRemovals] = useState<Set<string>>(new Set());
  const [rows, setRows] = useState<EditorRow[]>([blankRow()]);
  const [paste, setPaste] = useState("");
  const [preview, setPreview] = useState<WsPreview[] | null>(null);
  const [proposed, setProposed] = useState<Proposed[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const shown = locations.filter((l) => !client || l.workspaceId === client);
  const pickable = shown.filter((l) => l.linked);
  const pickedLocs = locations.filter((l) => picked.includes(l.id));
  const pickedClients = new Set(pickedLocs.map((l) => l.workspaceId));
  const invalidate = () => {
    setPreview(null);
    setProposed(null);
  };

  // ---------- retrieval
  async function retrieve() {
    setBusy("retrieve");
    setError(null);
    invalidate();
    const out: Retrieved[] = [];
    for (let i = 0; i < picked.length; i += READ_BATCH) {
      const r = await runCall<{ locations: Retrieved[] }>(() => services_list({ locationIds: picked.slice(i, i + READ_BATCH) }));
      if ("error" in r) {
        setBusy(null);
        return setError(r.error);
      }
      out.push(...r.data.locations);
    }
    setRetrieved(out);
    setEdits({});
    setRemovals(new Set());
    setPage(0);
    setBusy(null);
  }

  const flat = (retrieved ?? []).flatMap((l) => l.services.map((s) => ({ loc: l, s })));
  const needle = q.trim().toLowerCase();
  const filtered = flat.filter(
    ({ loc, s }) =>
      (!typeFilter || s.type === typeFilter) &&
      (!needle || [s.name, s.description, s.category ?? "", loc.locationName, loc.workspaceName].some((x) => x.toLowerCase().includes(needle))),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const pageRows = filtered.slice(page * PAGE, page * PAGE + PAGE);
  const failed = (retrieved ?? []).filter((l) => l.error);
  const locked = (retrieved ?? []).filter((l) => l.canModifyServiceList === false);

  function exportRetrieved() {
    download(
      "services.csv",
      toCsv(
        ["Client", "Location", "Service name", "Description", "Service type", "Category", "Service type id", "Price"],
        filtered.map(({ loc, s }) => [loc.workspaceName, loc.locationName, s.name, s.description, typeLabel(s.type), s.category, s.serviceTypeId, s.price]),
      ),
    );
  }

  // Comparison: one row per distinct service, one column per retrieved location.
  const okLocs = (retrieved ?? []).filter((l) => !l.error);
  const compare = [...new Map(flat.map(({ s }) => [s.key, s])).values()].sort((a, b) => a.name.localeCompare(b.name));

  // ---------- editor
  const draft = rows.filter((r) => r.name.trim() || r.description.trim() || r.category.trim());
  const problems: RowProblem[] = validateServiceRows(draft);
  const errorsFor = (i: number) => problems.filter((p) => p.row === i);
  const blocking = problems.some((p) => p.severity === "error");
  const opsCount = Object.keys(edits).length + removals.size;
  const editRow = (id: number, patch: Partial<EditorRow>) => {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    invalidate();
  };
  function importText(text: string) {
    const parsed = parseServiceRows(text).map((r) => ({ ...r, id: nextId++, selected: false }));
    if (parsed.length === 0) return setError(t("importEmpty"));
    setError(null);
    setRows((rs) => [...rs.filter((r) => r.name.trim() || r.description.trim() || r.category.trim()), ...parsed]);
    invalidate();
  }
  function exportRows() {
    download("services-template.csv", toCsv(["Service name", "Description", "Service type", "Category"], draft.map((r) => [r.name, r.description, typeLabel(r.type), r.category])));
  }

  // ---------- preview and propose (one change set per client)
  const byClient = [...pickedClients].map((ws) => ({
    workspaceId: ws,
    workspaceName: locations.find((l) => l.workspaceId === ws)!.workspaceName,
    ids: pickedLocs.filter((l) => l.workspaceId === ws && l.linked).map((l) => l.id),
  }));
  const payload = () => ({
    fields: {},
    ...(draft.length > 0 ? { addServiceItems: draft.map(draftRowToItem) } : {}),
    ...(opsCount > 0
      ? {
          serviceOps: {
            ...(Object.keys(edits).length ? { update: Object.entries(edits).map(([key, description]) => ({ key, description })) } : {}),
            ...(removals.size ? { remove: [...removals] } : {}),
          },
        }
      : {}),
  });
  async function doPreview() {
    setBusy("preview");
    setError(null);
    setProposed(null);
    const out: WsPreview[] = [];
    for (const c of byClient) {
      const r = await runCall<{ locations: PreviewLoc[] }>(() => profile_preview({ locationIds: c.ids, ...payload() }));
      if ("error" in r) {
        setBusy(null);
        return setError(`${c.workspaceName}: ${r.error}`);
      }
      out.push({ workspaceId: c.workspaceId, workspaceName: c.workspaceName, locations: r.data.locations });
    }
    setPreview(out);
    setBusy(null);
  }
  async function doPropose() {
    if (!preview) return;
    setBusy("propose");
    const out: Proposed[] = [];
    for (const p of preview) {
      const ready = p.locations.filter((l) => !l.error && !l.noChange);
      if (ready.length === 0) {
        out.push({ workspaceId: p.workspaceId, workspaceName: p.workspaceName, error: t("nothingToSend") });
        continue;
      }
      const r = await runCall<{ changeSet: { id: string; status: string } }>(() =>
        profile_propose({
          workspaceId: p.workspaceId,
          locationIds: ready.map((l) => l.locationId),
          ...payload(),
          snapshots: ready.map((l) => ({ locationId: l.locationId, current: l.current })),
        }),
      );
      out.push({ workspaceId: p.workspaceId, workspaceName: p.workspaceName, ...("error" in r ? { error: r.error } : r.data.changeSet) });
    }
    setProposed(out);
    setBusy(null);
  }

  const canPreview = canEdit && picked.length > 0 && !blocking && (draft.length > 0 || opsCount > 0);

  return (
    <div className="flex flex-col gap-5">
      <Panel title={t("pickTitle")}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">
              {t("client")}
              <select className={inputClass} value={client} onChange={(e) => setClient(e.target.value)}>
                <option value="">{t("allClients")}</option>
                {clients.map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
              </select>
            </label>
            <button type="button" className={secondaryButtonClass} onClick={() => { setPicked([...new Set([...picked, ...pickable.map((l) => l.id)])]); invalidate(); }}>
              {t("selectShown", { n: pickable.length })}
            </button>
            <button type="button" className={secondaryButtonClass} disabled={picked.length === 0} onClick={() => { setPicked([]); invalidate(); }}>
              {t("clearSelection")}
            </button>
          </div>
          <p role="status" className="text-sm font-medium">
            {t("selectedCount", { locations: picked.length, clients: pickedClients.size })}
          </p>
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noLocations")}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {shown.map((l) => (
                <label key={l.id} className={`flex items-start gap-2 rounded-control border border-border px-3 py-2 text-sm ${l.linked ? "" : "opacity-60"}`}>
                  <input
                    type="checkbox"
                    disabled={!l.linked}
                    checked={picked.includes(l.id)}
                    onChange={(e) => { setPicked(e.target.checked ? [...picked, l.id] : picked.filter((x) => x !== l.id)); invalidate(); }}
                  />
                  <span className="flex flex-col">
                    <span className="font-medium">{l.name}</span>
                    <span className="text-xs text-muted-foreground">{l.workspaceName}{l.linked ? "" : ` · ${t("notLinked")}`}</span>
                  </span>
                </label>
              ))}
            </div>
          )}
          <div>
            <button type="button" className={buttonClass} disabled={picked.length === 0 || busy !== null} onClick={() => void retrieve()}>
              {busy === "retrieve" ? t("retrieving") : t("retrieve", { n: picked.length })}
            </button>
          </div>
        </div>
      </Panel>

      <ErrorText message={error} />

      <div role="tablist" aria-label={t("tabsAria")} className="flex flex-wrap gap-2">
        {(["list", "compare", "edit"] as const).map((k) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? buttonClass : secondaryButtonClass} onClick={() => setTab(k)}>
            {t(`tab.${k}`)}
          </button>
        ))}
      </div>

      {tab === "list" && (
        <Panel title={t("listTitle")}>
          {retrieved === null ? (
            <p className="text-sm text-muted-foreground">{t("retrieveFirst")}</p>
          ) : (
            <div className="flex flex-col gap-3">
              {failed.length > 0 && (
                <div role="alert" className="rounded-control border border-bad-border bg-bad-bg px-3 py-2 text-sm text-bad">
                  <strong>{t("failedLocations", { n: failed.length })}</strong>
                  <ul className="list-disc pl-5">
                    {failed.map((l) => (
                      <li key={l.locationId}>{l.workspaceName} · {l.locationName}: {failureLabel(l.error!)}</li>
                    ))}
                  </ul>
                </div>
              )}
              {locked.length > 0 && (
                <p role="note" className="rounded-control border border-warn-border bg-warn-bg px-3 py-2 text-sm text-warn">
                  {t("lockedLocations", { names: locked.map((l) => l.locationName).join(", ") })}
                </p>
              )}
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1 text-sm">
                  {t("search")}
                  <input className={inputClass} value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} placeholder={t("searchPlaceholder")} />
                </label>
                <label className="flex flex-col gap-1 text-sm">
                  {t("type")}
                  <select className={inputClass} value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value as typeof typeFilter); setPage(0); }}>
                    <option value="">{t("allTypes")}</option>
                    <option value="free_form">{t("custom")}</option>
                    <option value="structured">{t("structured")}</option>
                  </select>
                </label>
                <button type="button" className={secondaryButtonClass} disabled={filtered.length === 0} onClick={exportRetrieved}>
                  {t("exportCsv")}
                </button>
                <span className="text-sm text-muted-foreground">{t("serviceCount", { n: filtered.length, locations: okLocs.length })}</span>
              </div>
              {canEdit && opsCount > 0 && (
                <p role="status" className="text-sm">
                  {t("opsPending", { edits: Object.keys(edits).length, removals: removals.size })}{" "}
                  <button type="button" className="font-semibold text-brand-text underline" onClick={() => setTab("edit")}>{t("reviewChanges")}</button>
                </p>
              )}
              <TableWrap>
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">{t("listTitle")}</caption>
                  <thead className="border-b border-border bg-muted">
                    <tr>
                      <th scope="col" className={thClass}>{t("location")}</th>
                      <th scope="col" className={thClass}>{t("serviceName")}</th>
                      <th scope="col" className={thClass}>{t("type")}</th>
                      <th scope="col" className={thClass}>{t("category")}</th>
                      <th scope="col" className={thClass}>{t("description")}</th>
                      <th scope="col" className={thClass}>{t("price")}</th>
                      {canEdit && <th scope="col" className={thClass}>{t("change")}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {pageRows.map(({ loc, s }) => (
                      <tr key={`${loc.locationId}|${s.key}`} className={removals.has(s.key) ? "bg-bad-bg" : ""}>
                        <td className={tdClass}>
                          <span className="font-medium">{loc.locationName}</span>
                          <span className="block text-xs text-muted-foreground">{loc.workspaceName}</span>
                        </td>
                        <td className={tdClass}>{s.name}</td>
                        <td className={tdClass}>{typeLabel(s.type)}</td>
                        <td className={`${tdClass} font-mono text-xs`}>{s.category ?? s.serviceTypeId}</td>
                        <td className={tdClass}>
                          {canEdit && edits[s.key] !== undefined ? (
                            <textarea aria-label={t("editDescriptionFor", { name: s.name })} rows={2} className={`${inputClass} py-1`} value={edits[s.key]}
                              onChange={(e) => { setEdits({ ...edits, [s.key]: e.target.value }); invalidate(); }} />
                          ) : (
                            s.description || <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className={`${tdClass} tabular-nums`}>{s.price ?? "—"}</td>
                        {canEdit && (
                          <td className={`${tdClass} whitespace-nowrap`}>
                            <button type="button" className="text-sm font-semibold text-brand-text underline" disabled={loc.canModifyServiceList === false}
                              onClick={() => {
                                const next = { ...edits };
                                if (next[s.key] !== undefined) delete next[s.key];
                                else next[s.key] = s.description;
                                setEdits(next);
                                invalidate();
                              }}>
                              {edits[s.key] !== undefined ? t("undoEdit") : t("edit")}
                            </button>{" "}
                            <button type="button" className="text-sm font-semibold text-bad underline" disabled={loc.canModifyServiceList === false}
                              onClick={() => {
                                const next = new Set(removals);
                                if (next.has(s.key)) next.delete(s.key);
                                else next.add(s.key);
                                setRemovals(next);
                                invalidate();
                              }}>
                              {removals.has(s.key) ? t("undoRemove") : t("remove")}
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TableWrap>
              {canEdit && opsCount > 0 && <p className="text-xs text-muted-foreground">{t("opsScopeNote")}</p>}
              {pages > 1 && (
                <nav aria-label={t("pagination")} className="flex items-center gap-2 text-sm">
                  <button type="button" className={secondaryButtonClass} disabled={page === 0} onClick={() => setPage(page - 1)}>{t("prev")}</button>
                  <span>{t("pageOf", { page: page + 1, pages })}</span>
                  <button type="button" className={secondaryButtonClass} disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>{t("next")}</button>
                </nav>
              )}
            </div>
          )}
        </Panel>
      )}

      {tab === "compare" && (
        <Panel title={t("compareTitle")}>
          {retrieved === null || okLocs.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("retrieveFirst")}</p>
          ) : (
            <TableWrap>
              <table className="w-full text-left text-sm">
                <caption className="sr-only">{t("compareTitle")}</caption>
                <thead className="border-b border-border bg-muted">
                  <tr>
                    <th scope="col" className={thClass}>{t("serviceName")}</th>
                    {okLocs.map((l) => (
                      <th key={l.locationId} scope="col" className={thClass}>{l.locationName}<span className="block font-normal normal-case">{l.workspaceName}</span></th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {compare.map((s) => (
                    <tr key={s.key}>
                      <th scope="row" className={`${tdClass} font-medium`}>{s.name}<span className="block text-xs font-normal text-muted-foreground">{typeLabel(s.type)}</span></th>
                      {okLocs.map((l) => {
                        const has = l.services.find((x) => x.key === s.key);
                        return (
                          <td key={l.locationId} className={tdClass}>
                            {has ? <span aria-label={t("has")} title={has.description}>✓</span> : <span aria-label={t("missing")} className="text-muted-foreground">—</span>}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          )}
        </Panel>
      )}

      {tab === "edit" && (
        <Panel title={t("editorTitle")}>
          {!canEdit ? (
            <p className="text-sm text-muted-foreground">{t("readOnlyRole")}</p>
          ) : (
            <div className="flex flex-col gap-4">
              <p className="max-w-3xl text-sm text-muted-foreground">{t("editorIntro")}</p>
              <TableWrap>
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">{t("editorTitle")}</caption>
                  <thead className="border-b border-border bg-muted">
                    <tr>
                      <th scope="col" className={thClass}><span className="sr-only">{t("selectRow")}</span></th>
                      <th scope="col" className={thClass}>{t("serviceName")}</th>
                      <th scope="col" className={thClass}>{t("individualDescription")}</th>
                      <th scope="col" className={thClass}>{t("type")}</th>
                      <th scope="col" className={thClass}>{t("categoryOrType")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {rows.map((r) => {
                      const i = draft.indexOf(r);
                      const ps = i >= 0 ? errorsFor(i) : [];
                      return (
                        <tr key={r.id} className="align-top">
                          <td className={tdClass}>
                            <input type="checkbox" aria-label={t("selectRow")} checked={r.selected} onChange={(e) => editRow(r.id, { selected: e.target.checked })} />
                          </td>
                          <td className={tdClass}>
                            <input aria-label={t("serviceName")} className={inputClass} value={r.name} disabled={r.type === "structured"}
                              placeholder={r.type === "structured" ? t("structuredNameNote") : ""} onChange={(e) => editRow(r.id, { name: e.target.value })} />
                          </td>
                          <td className={tdClass}>
                            <textarea aria-label={t("individualDescription")} rows={2} className={`${inputClass} py-1`} value={r.description}
                              onChange={(e) => editRow(r.id, { description: e.target.value })} />
                            <span className="text-xs text-muted-foreground">{t("chars", { n: r.description.trim().length, max: r.type === "structured" ? 300 : 250 })}</span>
                          </td>
                          <td className={tdClass}>
                            <select aria-label={t("type")} className={inputClass} value={r.type} onChange={(e) => editRow(r.id, { type: e.target.value as EditorRow["type"] })}>
                              <option value="free_form">{t("custom")}</option>
                              <option value="structured">{t("structured")}</option>
                            </select>
                          </td>
                          <td className={tdClass}>
                            <input aria-label={t("categoryOrType")} className={`${inputClass} font-mono text-xs`} value={r.category}
                              placeholder={r.type === "structured" ? "job_type_id:…" : "gcid:dentist"} onChange={(e) => editRow(r.id, { category: e.target.value })} />
                            {ps.map((p, k) => (
                              <p key={k} role={p.severity === "error" ? "alert" : undefined} className={`text-xs ${p.severity === "error" ? "text-bad" : "text-warn"}`}>{p.message}</p>
                            ))}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableWrap>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={secondaryButtonClass} onClick={() => setRows([...rows, blankRow()])}>{t("addRow")}</button>
                <button type="button" className={destructiveButtonClass} disabled={!rows.some((r) => r.selected)}
                  onClick={() => { const left = rows.filter((r) => !r.selected); setRows(left.length ? left : [blankRow()]); invalidate(); }}>
                  {t("deleteSelected", { n: rows.filter((r) => r.selected).length })}
                </button>
                <button type="button" className={secondaryButtonClass} onClick={() => fileRef.current?.click()}>{t("importCsv")}</button>
                <input ref={fileRef} type="file" accept=".csv,text/csv,.tsv,text/tab-separated-values" className="sr-only" aria-label={t("importCsv")}
                  onChange={async (e) => { const f = e.target.files?.[0]; if (f) importText(await f.text()); e.target.value = ""; }} />
                <button type="button" className={secondaryButtonClass} disabled={draft.length === 0} onClick={exportRows}>{t("exportRows")}</button>
              </div>
              <label className="flex flex-col gap-1 text-sm">
                {t("pasteLabel")}
                <textarea rows={3} className={`${inputClass} py-2 font-mono text-xs`} value={paste} placeholder={t("pastePlaceholder")} onChange={(e) => setPaste(e.target.value)} />
              </label>
              <div>
                <button type="button" className={secondaryButtonClass} disabled={!paste.trim()} onClick={() => { importText(paste); setPaste(""); }}>{t("addPasted")}</button>
              </div>

              <div className="rounded-control border border-border bg-muted px-3 py-2 text-sm">
                <p className="font-semibold">{t("summaryTitle")}</p>
                <ul className="list-disc pl-5">
                  <li>{t("summaryAdd", { n: draft.length })}</li>
                  <li>{t("summaryEdit", { n: Object.keys(edits).length })}</li>
                  <li>{t("summaryRemove", { n: removals.size })}</li>
                  <li>{t("summaryTargets", { locations: byClient.reduce((n, c) => n + c.ids.length, 0), clients: byClient.length })}</li>
                </ul>
                <p className="mt-1 text-xs text-muted-foreground">{t("preserveNote")}</p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="button" className={buttonClass} disabled={!canPreview || busy !== null} onClick={() => void doPreview()}>
                  {busy === "preview" ? t("previewing") : t("preview")}
                </button>
              </div>

              {preview && (
                <section aria-label={t("previewTitle")} className="flex flex-col gap-4">
                  <h3 className="font-display text-base font-bold">{t("previewTitle")}</h3>
                  {preview.map((p) => (
                    <div key={p.workspaceId} className="flex flex-col gap-3">
                      <h4 className="text-sm font-semibold">{p.workspaceName}</h4>
                      {p.locations.map((l) => (
                        <LocationDiff key={l.locationId} loc={l} />
                      ))}
                    </div>
                  ))}
                  <p className="text-sm">{t("approvalNote")}</p>
                  <div>
                    <button type="button" className={buttonClass} disabled={busy !== null || proposed !== null} onClick={() => void doPropose()}>
                      {busy === "propose" ? t("sending") : t("sendForApproval", { n: preview.length })}
                    </button>
                  </div>
                </section>
              )}

              {proposed && (
                <section aria-label={t("resultTitle")} className="flex flex-col gap-2">
                  <h3 className="font-display text-base font-bold">{t("resultTitle")}</h3>
                  <ul className="flex flex-col gap-1 text-sm">
                    {proposed.map((p) => (
                      <li key={p.workspaceId}>
                        <strong>{p.workspaceName}:</strong>{" "}
                        {p.error ? (
                          <span className="text-bad">{p.error}</span>
                        ) : p.status === "blocked" ? (
                          <span className="text-bad">{t("blocked")}</span>
                        ) : (
                          <>
                            {t("waitingApproval")} <Link className="font-semibold text-brand-text underline" href={`/approvals?ws=${p.workspaceId}`}>{t("openApprovals")}</Link>
                          </>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          )}
        </Panel>
      )}
    </div>
  );
}

function LocationDiff({ loc }: { loc: PreviewLoc }) {
  const t = useTranslations("services");
  if (loc.error) {
    return (
      <div className="rounded-control border border-bad-border bg-bad-bg px-3 py-2 text-sm text-bad">
        <strong>{loc.locationName}</strong>: {failureLabel(loc.error)} · {t("skipped")}
      </div>
    );
  }
  const change = loc.changes.find((c) => c.field === "serviceItems");
  const lines: DiffLine[] = change ? serviceDiff(change.before, change.after) : serviceDiff((loc.current as { fields?: { serviceItems?: unknown } })?.fields?.serviceItems, (loc.current as { fields?: { serviceItems?: unknown } })?.fields?.serviceItems);
  const c = diffCounts(lines);
  const violations = loc.guardrail?.violations ?? [];
  return (
    <details className="rounded-control border border-border px-3 py-2 text-sm" open={!loc.noChange}>
      <summary className="cursor-pointer">
        <strong>{loc.locationName}</strong>{" "}
        {loc.noChange ? <Pill>{t("noChange")}</Pill> : <span className="text-muted-foreground">{t("diffCounts", c)}</span>}
      </summary>
      {loc.serviceOps && loc.serviceOps.missing.length > 0 && <p className="mt-1 text-xs text-warn">{t("missingKeys", { n: loc.serviceOps.missing.length })}</p>}
      {violations.map((v, i) => (
        <p key={i} className={`mt-1 text-xs ${v.severity === "block" ? "text-bad" : "text-warn"}`}>{v.message}</p>
      ))}
      <table className="mt-2 w-full text-left text-xs">
        <thead>
          <tr>
            <th scope="col" className="py-1 pr-2">{t("serviceName")}</th>
            <th scope="col" className="py-1 pr-2">{t("before")}</th>
            <th scope="col" className="py-1 pr-2">{t("after")}</th>
            <th scope="col" className="py-1">{t("status")}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className={l.status === "removed" ? "text-bad" : l.status === "added" ? "text-good" : ""}>
              <td className="py-1 pr-2 font-medium">{l.name}</td>
              <td className="py-1 pr-2">{l.before ?? "—"}</td>
              <td className="py-1 pr-2">{l.after ?? "—"}</td>
              <td className="py-1">{t(`st.${l.status}`)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
