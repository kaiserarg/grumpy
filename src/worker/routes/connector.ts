import { Hono } from "hono";
import { serverSocket } from "../gate/object";
import { gateOf } from "../gate/stub";
import { type AppEnv, fail } from "../http";

/** What a server's connector calls: enrolling once, then staying connected. */
export const connector = new Hono<AppEnv>();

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
