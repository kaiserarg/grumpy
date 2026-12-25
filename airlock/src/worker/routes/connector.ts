import { Hono } from "hono";
import { enrollRequestSchema } from "../../gate/envelope";
import type { EnrollResponse } from "../../gate/messages";
import { exportPublic, importPublic } from "../../gate/sign";
import { record } from "../activity";
import { serverSocket } from "../gate/object";
import { gateOf } from "../gate/stub";
import { type AppEnv, body, fail } from "../http";
import { address, countTry, forgiveTry } from "../limit";
import { hashCode } from "./gate/servers";

/** What a server's connector calls: enrolling once, then staying connected. */
export const connector = new Hono<AppEnv>();

connector.post("/enroll", async (c) => {
	const { code, publicKey } = await body(c, enrollRequestSchema);
	const limit = { key: `enroll:${address(c)}`, max: 10, minutes: 15 };
	await countTry(c, limit);
	// Stored the way we write it, so one key has one text and one `keyId`.
	const key = await importPublic(publicKey).then(exportPublic, () => fail(400, "That isn't a key"));

	const id = await hashCode(code);
	const now = Date.now();
	const wrong = "That code is wrong, used or too old. Make a new one in the app.";
	const found = await c.env.DB.prepare(
		`SELECT servers.id, servers.name, servers.workspace_id FROM enrollments
		 JOIN servers ON servers.id = enrollments.server_id
		 WHERE enrollments.id = ? AND enrollments.expires_at > ? AND servers.public_key IS NULL`,
	)
		.bind(id, now)
		.first<{ id: string; name: string; workspace_id: string }>();
	if (!found) return fail(404, wrong);
	// Before the code is used up, in case this fails.
	const workspaceKey = await gateOf(found.workspace_id).publicKey();

	// One transaction, so of two servers with the same code only one gets in.
	const [enrolled] = await c.env.DB.batch([
		c.env.DB.prepare(
			`UPDATE servers SET public_key = ?1, enrolled_at = ?2 WHERE id = ?3 AND public_key IS NULL
			 AND EXISTS (SELECT 1 FROM enrollments WHERE id = ?4 AND server_id = ?3 AND expires_at > ?2)`,
		).bind(key, now, found.id, id),
		c.env.DB.prepare("DELETE FROM enrollments WHERE id = ?").bind(id),
	]);
	if (!enrolled?.meta.changes) return fail(404, wrong);
	await forgiveTry(c, limit);
	await record(c, "server.enrolled", { server: found.name }, { workspaceId: found.workspace_id });
	const answer: EnrollResponse = {
		serverId: found.id,
		workspaceKey,
		serverName: found.name,
	};
	return c.json(answer, 201);
});

/** Who it is gets checked in the Gate, by a signature with the key from its enrollment. */
connector.get("/connect", async (c) => {
	if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
		return fail(400, "Open this as a WebSocket");
	}
	const server = await c.env.DB.prepare(
		`SELECT id, workspace_id AS workspaceId, public_key AS publicKey FROM servers
		 WHERE id = ? AND public_key IS NOT NULL`,
	)
		.bind(c.req.query("server") ?? "")
		.first<{ id: string; workspaceId: string; publicKey: string }>();
	if (!server) return fail(404, "That server isn't known");
	return gateOf(server.workspaceId).fetch(serverSocket(server));
});
