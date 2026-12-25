import { type Context, Hono } from "hono";
import { z } from "zod";
import type { OperationState } from "../../../gate/records";
import { historyDaysOf } from "../../gate/history";
import { screenSocket } from "../../gate/object";
import { gateOf } from "../../gate/stub";
import { type AppEnv, fail } from "../../http";

/** What agents asked for. */
export const operations = new Hono<AppEnv>();

const PAGE = 50;
const STATES = [
	"sent",
	"waiting",
	"approved",
	"done",
	"refused",
	"denied",
	"expired",
	"failed",
] as const satisfies OperationState[];
const id = z.string().min(1).max(100).optional();
const query = z.object({
	/** One or more, with commas between them. */
	state: z
		.string()
		.optional()
		.transform((text) => (text ? text.split(",") : undefined))
		.pipe(z.array(z.enum(STATES, "There is no such state")).optional()),
	serverId: id,
	agent: id,
	/** "1" leaves out what only looks. */
	changes: z.literal("1").optional(),
	before: id,
});

/** From when on the workspace's plan shows its history. */
const shownSince = async (c: Context<AppEnv>) =>
	Date.now() - (await historyDaysOf(c.env.DB, c.var.workspaceId)) * 24 * 60 * 60 * 1000;

operations.get("/", async (c) => {
	const parsed = query.safeParse(c.req.query());
	if (!parsed.success) return fail(400, parsed.error.issues[0]?.message ?? "Invalid request");
	const { state: states, serverId, agent: askerId, changes, before } = parsed.data;
	const since = await shownSince(c);
	const found = await gateOf(c.var.workspaceId).list({
		states,
		serverId,
		askerId,
		changes: changes === "1",
		before,
		since,
		limit: PAGE + 1,
	});
	return c.json({ operations: found.slice(0, PAGE), more: found.length > PAGE });
});

/** Before `/:operationId`, or it would be taken for an id. */
operations.get("/live", async (c) => {
	if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
		return fail(400, "Open this as a WebSocket");
	}
	// Browsers let any page open one with this site's cookie, and `csrf` only looks at changes.
	if (c.req.header("origin") !== new URL(c.req.url).origin) {
		return fail(403, "That request isn't allowed");
	}
	return gateOf(c.var.workspaceId).fetch(screenSocket(c.var.user.id));
});

operations.get("/:operationId", async (c) => {
	const [operation, since] = await Promise.all([
		gateOf(c.var.workspaceId).get(c.req.param("operationId")),
		shownSince(c),
	]);
	return operation && operation.createdAt >= since
		? c.json({ operation })
		: fail(404, "That operation is gone, or never was");
});
