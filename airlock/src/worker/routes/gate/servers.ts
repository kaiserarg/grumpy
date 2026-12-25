import { type Context, Hono } from "hono";
import type { ServerInfo } from "../../../gate/messages";
import type { Policy } from "../../../gate/policy";
import type { Server } from "../../../gate/records";
import { CODE_MINUTES, serverChanges, serverInput } from "../../../shared/servers";
import { record } from "../../activity";
import { hasRoom, planOf, serversInPlan } from "../../billing";
import { hashToken, newId } from "../../crypto";
import { gateOf } from "../../gate/stub";
import { type AppEnv, body, fail } from "../../http";
import { adminOnly } from "../../session";

/** Servers and their enrollment. */
export const servers = new Hono<AppEnv>();

type Row = {
	id: string;
	name: string;
	public_key: string | null;
	about: string | null;
	policy: string | null;
	enrolled_at: number | null;
	last_seen_at: number | null;
};

const toServer = (row: Row, online: string[], inPlan: Set<string>): Server => ({
	id: row.id,
	name: row.name,
	online: online.includes(row.id),
	inPlan: inPlan.has(row.id),
	enrolledAt: row.enrolled_at,
	lastSeenAt: row.last_seen_at,
	about: row.about ? (JSON.parse(row.about) as ServerInfo) : null,
	policy: row.policy ? (JSON.parse(row.policy) as Policy) : null,
});

/** The server in the path, if it is this workspace's. */
async function serverHere(c: Context<AppEnv>) {
	const row = await c.env.DB.prepare("SELECT * FROM servers WHERE id = ? AND workspace_id = ?")
		.bind(c.req.param("id") ?? "", c.var.workspaceId)
		.first<Row>();
	return row ?? fail(404, "Server not found");
}

// Without letters and digits that look alike, because somebody types it. 32 of them, so no code is likelier.
const LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function newCode() {
	const letters = [...crypto.getRandomValues(new Uint8Array(12))].map((n) => LETTERS[n % 32]);
	return [0, 4, 8].map((i) => letters.slice(i, i + 4).join("")).join("-");
}
/** What is stored of a code. Small letters, spaces and dashes make no difference when typing it. */
export const hashCode = (code: string) =>
	hashToken(`enroll:${code.toUpperCase().replace(/[^A-Z0-9]/g, "")}`);

/** A code for a server that isn't connected yet, in place of any earlier one. */
async function giveCode(c: Context<AppEnv>, serverId: string) {
	const code = newCode();
	const expiresAt = Date.now() + CODE_MINUTES * 60_000;
	const [, made] = await c.env.DB.batch([
		c.env.DB.prepare("DELETE FROM enrollments WHERE server_id = ?").bind(serverId),
		c.env.DB.prepare(
			`INSERT INTO enrollments (id, server_id, expires_at)
			 SELECT ?1, id, ?2 FROM servers WHERE id = ?3 AND workspace_id = ?4 AND public_key IS NULL`,
		).bind(await hashCode(code), expiresAt, serverId, c.var.workspaceId),
	]);
	if (!made?.meta.changes) return fail(409, "This server is already connected");
	return { code, expiresAt };
}

servers.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		"SELECT * FROM servers WHERE workspace_id = ? ORDER BY created_at, id",
	)
		.bind(c.var.workspaceId)
		.all<Row>();
	const online = results.length ? await gateOf(c.var.workspaceId).online() : [];
	const inPlan = await serversInPlan(c.env.DB, c.var.workspaceId);
	return c.json({ servers: results.map((row) => toServer(row, online, inPlan)) });
});

servers.post("/", adminOnly, async (c) => {
	const { name } = await body(c, serverInput);
	const id = newId();
	const added = await c.env.DB.prepare(
		`INSERT INTO servers (id, workspace_id, name, created_at)
		 SELECT ?1, ?2, ?3, ?4 WHERE ${hasRoom("?2", "servers")}`,
	)
		.bind(id, c.var.workspaceId, name, Date.now())
		.run();
	if (!added.meta.changes) {
		const plan = await planOf(c.env.DB, c.var.workspaceId);
		const most = plan.limits.servers === 1 ? "1 server" : `${plan.limits.servers} servers`;
		return fail(409, `The ${plan.name} plan allows ${most}. Upgrade or remove one first.`);
	}
	const code = await giveCode(c, id);
	await record(c, "server.added", { server: name });
	const server: Server = {
		id,
		name,
		online: false,
		inPlan: true,
		enrolledAt: null,
		lastSeenAt: null,
		about: null,
		policy: null,
	};
	return c.json({ server, ...code }, 201);
});

servers.post("/:id/code", adminOnly, async (c) => {
	const { id, name } = await serverHere(c);
	const code = await giveCode(c, id);
	await record(c, "server.code", { server: name });
	return c.json(code);
});

servers.patch("/:id", adminOnly, async (c) => {
	const old = await serverHere(c);
	const { name = old.name, policy } = await body(c, serverChanges);
	const rules = policy === undefined ? old.policy : policy && JSON.stringify(policy);
	await c.env.DB.prepare(
		"UPDATE servers SET name = ?, policy = ? WHERE id = ? AND workspace_id = ?",
	)
		.bind(name, rules, old.id, c.var.workspaceId)
		.run();
	if (name !== old.name) await record(c, "server.renamed", { from: old.name, to: name });
	if (rules !== old.policy) await record(c, "server.rules", { server: name, own: rules !== null });
	return c.json({ ok: true });
});

servers.delete("/:id", adminOnly, async (c) => {
	const { id, name } = await serverHere(c);
	// Without its key it can't connect again while the rest is being cleared. If that fails, this can
	// simply be repeated.
	await c.env.DB.batch([
		c.env.DB.prepare("DELETE FROM enrollments WHERE server_id = ?").bind(id),
		c.env.DB.prepare("UPDATE servers SET public_key = NULL WHERE id = ? AND workspace_id = ?").bind(
			id,
			c.var.workspaceId,
		),
	]);
	await gateOf(c.var.workspaceId).dropServer(id);
	await c.env.DB.prepare("DELETE FROM servers WHERE id = ? AND workspace_id = ?")
		.bind(id, c.var.workspaceId)
		.run();
	await record(c, "server.removed", { server: name });
	return c.json({ ok: true });
});
