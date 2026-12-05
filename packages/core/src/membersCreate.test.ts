import { afterAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { verifyPassword } from "better-auth/crypto";
import { accounts, auditLog, createDb, memberships, organizations, users, workspaces } from "@opengmb/db";
import { loadActor, type Actor } from "./actor";
import { executeAction } from "./executor";
import { roleHasPermission } from "./permissions";
import { codeOf, uniq } from "./testkit";

/** Team members in the community edition: members.create, the editor role, and client scoping. */
const url = process.env.DATABASE_URL_TEST;
if (!url) throw new Error("DATABASE_URL_TEST is not set");
const { db, sql } = createDb(url);
afterAll(() => sql.end());
const run = <T = never>(actor: Actor, name: string, input: unknown = {}) => executeAction(db, actor, name, input) as Promise<T>;
type Created = { userId: string; email: string; membershipIds: string[]; temporaryPassword: string };

async function makeOrg() {
  const [org] = await db.insert(organizations).values({ name: `org-${uniq()}` }).returning();
  const orgId = org!.id;
  const [a, b] = await db.insert(workspaces).values([{ orgId, name: "A" }, { orgId, name: "B" }]).returning();
  const mk = async (role: "owner" | "admin" | "manager" | "client_viewer", workspaceId?: string) => {
    const id = `u-${uniq()}`;
    await db.insert(users).values({ id, name: "T", email: `${id}@example.test` });
    await db.insert(memberships).values({ orgId, userId: id, role, workspaceId });
    return loadActor(db, { userId: id, surface: "ui", actorType: "user" });
  };
  return { orgId, a: a!.id, b: b!.id, owner: await mk("owner"), admin: await mk("admin"), manager: await mk("manager"), viewerA: await mk("client_viewer", a!.id) };
}
const email = () => `new-${uniq()}@example.test`;

describe("members.create", () => {
  it("creates an editor with a hashed one-time password and an audit row without the password", async () => {
    const org = await makeOrg();
    const out = await run<Created>(org.owner, "members.create", { email: email().toUpperCase(), name: "Asha", role: "editor" });
    expect(out.email).toBe(out.email.toLowerCase());
    expect(out.temporaryPassword.length).toBeGreaterThanOrEqual(20);
    const [acc] = await db.select().from(accounts).where(eq(accounts.userId, out.userId));
    expect(acc!.password).not.toContain(out.temporaryPassword);
    expect(await verifyPassword({ hash: acc!.password!, password: out.temporaryPassword })).toBe(true);
    const [m] = await db.select().from(memberships).where(eq(memberships.userId, out.userId));
    expect(m).toMatchObject({ role: "editor", workspaceId: null, orgId: org.orgId });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.orgId, org.orgId), eq(auditLog.action, "membership.create")));
    expect(rows.length).toBe(1);
    expect(JSON.stringify(rows)).not.toContain(out.temporaryPassword);
  });

  it("an editor drafts but can never approve or publish, and cannot manage members or Google", async () => {
    for (const p of ["review:draft", "profile:edit", "location:read"] as const) expect(roleHasPermission("editor", p)).toBe(true);
    for (const p of ["review:approve", "review:publish", "member:invite", "google:manage", "workspace:manage"] as const) {
      expect(roleHasPermission("editor", p)).toBe(false);
    }
    const org = await makeOrg();
    const out = await run<Created>(org.owner, "members.create", { email: email(), name: "E", role: "editor" });
    const editor = await loadActor(db, { userId: out.userId, surface: "ui", actorType: "user" });
    expect(editor.workspaceIds).toBe("all");
    expect(await codeOf(run(editor, "members.create", { email: email(), name: "X", role: "client_viewer", workspaceIds: [org.a] }))).toBe("FORBIDDEN");
  });

  it("a client viewer created for client A sees only A", async () => {
    const org = await makeOrg();
    const out = await run<Created>(org.admin, "members.create", { email: email(), name: "V", role: "client_viewer", workspaceIds: [org.a] });
    const viewer = await loadActor(db, { userId: out.userId, surface: "ui", actorType: "user" });
    expect(viewer.workspaceIds).toEqual([org.a]);
    const list = await run<{ workspaces: { id: string }[] }>(viewer, "workspaces.list");
    expect(list.workspaces.map((w) => w.id)).toEqual([org.a]);
  });

  it("enforces the role hierarchy", async () => {
    const org = await makeOrg();
    expect(await codeOf(run(org.admin, "members.create", { email: email(), name: "O", role: "owner" }))).toBe("FORBIDDEN");
    expect(await codeOf(run(org.manager, "members.create", { email: email(), name: "A", role: "admin" }))).toBe("FORBIDDEN");
    expect(await codeOf(run(org.manager, "members.create", { email: email(), name: "E", role: "editor" }))).toBe("FORBIDDEN");
    expect(await codeOf(run(org.manager, "members.create", { email: email(), name: "C", role: "client_viewer", workspaceIds: [org.b] }))).toBe("no error");
    expect(await codeOf(run(org.viewerA, "members.create", { email: email(), name: "C", role: "client_viewer", workspaceIds: [org.a] }))).toBe("FORBIDDEN");
  });

  it("validates client scoping and never touches an existing account", async () => {
    const org = await makeOrg();
    const other = await makeOrg();
    expect(await codeOf(run(org.owner, "members.create", { email: email(), name: "C", role: "client_viewer" }))).toBe("INVALID_INPUT");
    expect(await codeOf(run(org.owner, "members.create", { email: email(), name: "C", role: "admin", workspaceIds: [org.a] }))).toBe("INVALID_INPUT");
    // Another organization's client id is not found, not attached.
    expect(await codeOf(run(org.owner, "members.create", { email: email(), name: "C", role: "client_viewer", workspaceIds: [other.a] }))).toBe("NOT_FOUND");
    const taken = email();
    await run(org.owner, "members.create", { email: taken, name: "First", role: "editor" });
    expect(await codeOf(run(other.owner, "members.create", { email: taken, name: "Second", role: "editor" }))).toBe("CONFLICT");
  });

  it("API tokens cannot add members", async () => {
    const org = await makeOrg();
    const token: Actor = { ...org.owner, actorType: "api_token", scopes: ["read", "write"], tokenMode: "full_autonomy" };
    expect(await codeOf(run(token, "members.create", { email: email(), name: "T", role: "editor" }))).toBe("FORBIDDEN");
  });
});
