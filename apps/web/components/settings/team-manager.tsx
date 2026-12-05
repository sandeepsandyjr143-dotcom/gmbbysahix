"use client";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { members_create, members_remove } from "../../app/_generated/actions";
import { roleLabel } from "../../lib/account";
import { TableWrap, tdClass, thClass } from "../page-parts";
import { runCall } from "../post-card";
import { buttonClass, destructiveButtonClass, ErrorText, inputClass, Panel, secondaryButtonClass } from "../ui";

export type TeamMember = {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  twoFactorEnabled: boolean;
  workspaceName: string | null;
};
type Created = { email: string; role: string; temporaryPassword: string };

const CLIENT_ROLES = new Set(["client_approver", "client_viewer"]);

export function TeamManager({
  members,
  workspaces,
  creatableRoles,
  removableRoles,
  selfUserId,
}: {
  members: TeamMember[];
  workspaces: { id: string; name: string }[];
  /** Roles this caller may add (decided on the server from core's rules). */
  creatableRoles: string[];
  removableRoles: string[];
  selfUserId: string;
}) {
  const t = useTranslations("settingsTeam.team");
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState(creatableRoles.includes("editor") ? "editor" : (creatableRoles[0] ?? ""));
  const [clients, setClients] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [copied, setCopied] = useState(false);
  const isClient = CLIENT_ROLES.has(role);
  const ready = name.trim() && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) && role && (!isClient || clients.length > 0);

  async function add() {
    setBusy(true);
    setError(null);
    setCreated(null);
    const r = await runCall<Created>(() =>
      members_create({ name: name.trim(), email: email.trim(), role, ...(isClient ? { workspaceIds: clients } : {}) }),
    );
    setBusy(false);
    if ("error" in r) return setError(r.error);
    setCreated(r.data);
    setCopied(false);
    setName("");
    setEmail("");
    setClients([]);
    router.refresh();
  }

  async function remove(m: TeamMember) {
    if (!window.confirm(t("confirmRemove", { email: m.email, role: roleLabel(m.role) }))) return;
    setError(null);
    const r = await runCall(() => members_remove({ membershipId: m.membershipId }));
    if ("error" in r) return setError(r.error);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-5">
      <Panel title={t("rolesTitle")}>
        <ul className="flex flex-col gap-1 text-sm">
          {(["owner", "admin", "manager", "editor", "client_approver", "client_viewer"] as const).map((r) => (
            <li key={r}>
              <strong>{roleLabel(r)}</strong>: {t(`roleHelp.${r}`)}
            </li>
          ))}
        </ul>
      </Panel>

      {creatableRoles.length > 0 && (
        <Panel title={t("addTitle")}>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (ready) void add();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex flex-col gap-1 text-sm">
                {t("name")}
                <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} required maxLength={200} autoComplete="off" />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t("email")}
                <input className={inputClass} type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={320} autoComplete="off" />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                {t("role")}
                <select className={inputClass} value={role} onChange={(e) => setRole(e.target.value)}>
                  {creatableRoles.map((r) => (
                    <option key={r} value={r}>{roleLabel(r)}</option>
                  ))}
                </select>
              </label>
            </div>
            {isClient && (
              <fieldset className="flex flex-col gap-2 text-sm">
                <legend className="font-medium">{t("clients")}</legend>
                {workspaces.length === 0 ? (
                  <p className="text-muted-foreground">{t("noClients")}</p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-3">
                    {workspaces.map((w) => (
                      <label key={w.id} className="flex items-center gap-2">
                        <input type="checkbox" checked={clients.includes(w.id)}
                          onChange={(e) => setClients(e.target.checked ? [...clients, w.id] : clients.filter((x) => x !== w.id))} />
                        {w.name}
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            )}
            <p className="text-xs text-muted-foreground">{t("passwordNote")}</p>
            <div>
              <button type="submit" className={buttonClass} disabled={!ready || busy}>{busy ? t("adding") : t("add")}</button>
            </div>
          </form>
          {created && (
            <div role="status" className="mt-3 flex flex-col gap-2 rounded-control border border-warn-border bg-warn-bg px-3 py-2 text-sm">
              <p className="font-semibold">{t("createdTitle", { email: created.email, role: roleLabel(created.role) })}</p>
              <p>{t("createdBody")}</p>
              <code className="w-fit rounded bg-card px-2 py-1 font-mono text-sm select-all">{created.temporaryPassword}</code>
              <div className="flex gap-2">
                <button type="button" className={secondaryButtonClass}
                  onClick={async () => { try { await navigator.clipboard.writeText(created.temporaryPassword); setCopied(true); } catch { setCopied(false); } }}>
                  {copied ? t("copied") : t("copy")}
                </button>
                <button type="button" className={secondaryButtonClass} onClick={() => setCreated(null)}>{t("done")}</button>
              </div>
            </div>
          )}
        </Panel>
      )}

      <ErrorText message={error} />

      <Panel title={t("membersTitle", { n: members.length })}>
        <TableWrap>
          <table className="w-full text-left text-sm">
            <caption className="sr-only">{t("membersCaption")}</caption>
            <thead className="border-b border-border bg-muted">
              <tr>
                <th scope="col" className={thClass}>{t("name")}</th>
                <th scope="col" className={thClass}>{t("email")}</th>
                <th scope="col" className={thClass}>{t("role")}</th>
                <th scope="col" className={thClass}>{t("access")}</th>
                <th scope="col" className={thClass}>{t("twoFactor")}</th>
                <th scope="col" className={thClass}><span className="sr-only">{t("actions")}</span></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {members.map((m) => (
                <tr key={m.membershipId}>
                  <td className={tdClass}>{m.name}</td>
                  <td className={tdClass}>{m.email}</td>
                  <td className={tdClass}>{roleLabel(m.role)}</td>
                  <td className={tdClass}>{m.workspaceName ?? t("allClients")}</td>
                  <td className={tdClass}>{m.twoFactorEnabled ? t("on") : t("notYet")}</td>
                  <td className={tdClass}>
                    {m.userId !== selfUserId && removableRoles.includes(m.role) && (
                      <button type="button" className={destructiveButtonClass} onClick={() => void remove(m)}>{t("remove")}</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </Panel>
    </div>
  );
}
