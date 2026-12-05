import { getTranslations } from "next-intl/server";
import type { membersList, Role, workspacesList } from "@opengmb/core";
import { roleHasPermission } from "@opengmb/core";
import { SettingsShell } from "../../../../components/settings/settings-shell";
import { TeamManager } from "../../../../components/settings/team-manager";
import { ErrorText } from "../../../../components/ui";
import { actorContextFor } from "../../../../lib/auth";
import { requireUser } from "../../../../lib/guard";
import { members_list, workspaces_list } from "../../../_generated/actions";

type Handler<T extends { handler: (...a: never[]) => unknown }> = Awaited<ReturnType<T["handler"]>>;

const ALL: Role[] = ["owner", "admin", "manager", "editor", "client_approver", "client_viewer"];
const CLIENT: Role[] = ["client_approver", "client_viewer"];
/** The same rules core enforces in members.create / members.remove; the server refuses anything else anyway. */
function manageable(role: Role): Role[] {
  if (role === "owner") return ALL;
  if (role === "admin") return ALL.filter((r) => r !== "owner");
  if (role === "manager") return CLIENT;
  return [];
}

export default async function TeamPage() {
  const { userId } = await requireUser();
  const { role } = await actorContextFor(userId);
  const t = await getTranslations("settingsTeam.team");
  const allowed = roleHasPermission(role, "member:invite");
  const [members, ws] = allowed ? await Promise.all([members_list({}), workspaces_list()]) : [null, null];
  return (
    <SettingsShell current="/settings/team" role={role} title={t("title")} description={t("description")}>
      {!allowed ? (
        <p className="text-sm text-muted-foreground">{t("notAllowed")}</p>
      ) : !members?.ok ? (
        <ErrorText message={members ? `${members.error.code}: ${members.error.message}` : null} />
      ) : (
        <TeamManager
          selfUserId={userId}
          members={(members.data as Handler<typeof membersList>).members}
          workspaces={ws?.ok ? (ws.data as Handler<typeof workspacesList>).workspaces.map((w) => ({ id: w.id, name: w.name })) : []}
          creatableRoles={manageable(role)}
          removableRoles={manageable(role)}
        />
      )}
    </SettingsShell>
  );
}
