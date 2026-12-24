import { type Context, Hono } from "hono";
import { evaluate } from "../../../gate/evaluate";
import type { ServerInfo } from "../../../gate/messages";
import { stricter } from "../../../gate/policy";
import type { OperationRecord } from "../../../gate/records";
import { acceptCommand, approveInput } from "../../../shared/devices";
import { askable } from "../../gate/ask";
import { gateOf } from "../../gate/stub";
import { type AppEnv, body, fail } from "../../http";

/**
 * What only a person does: approve, deny and undo. The Gate checks the approval itself, all at once with
 * changing the state, and the server checks it again. Here it is about who sends it, and with which device.
 */
export const decide = new Hono<AppEnv>();

async function operation(c: Context<AppEnv>) {
	const found = await gateOf(c.var.workspaceId).get(c.req.param("operationId") ?? "");
	return found ?? fail(404, "Operation not found");
}

/**
 * What the service's rules say by now. They may have become stricter since the server was asked, and it
 * only knows the ones it got then. An undo is judged as the change it takes back, too.
 */
async function decisionNow(c: Context<AppEnv>, { serverId, operation, plan }: OperationRecord) {
	const known = await askable(c.env.DB, c.var.workspaceId, serverId);
	if (!known) return fail(409, "Its server isn't connected to this workspace any more");
	const facts = { now: Date.now(), rows: plan?.rows ?? null };
	const decision = evaluate(known.policy, operation, facts);
	if (operation.kind !== "undo") return decision;
	const original = await gateOf(c.var.workspaceId).get(operation.operationId);
	if (!original) return fail(409, "What this would undo is no longer known");
	return stricter(decision, evaluate(known.policy, original.operation, facts));
}

decide.post("/:operationId/approve", async (c) => {
	const found = await operation(c);
	const { id, serverId } = found;
	const { approval } = await body(c, approveInput);
	const device = await c.env.DB.prepare(
		"SELECT name, public_key FROM devices WHERE workspace_id = ? AND user_id = ? AND key_id = ?",
	)
		.bind(c.var.workspaceId, c.var.user.id, approval.key)
		.first<{ name: string; public_key: string }>();
	if (!device) {
		return fail(403, "This isn't one of your paired devices. Pair it under Approval devices");
	}
	const server = await c.env.DB.prepare(
		"SELECT name, about FROM servers WHERE workspace_id = ? AND id = ?",
	)
		.bind(c.var.workspaceId, serverId)
		.first<{ name: string; about: string | null }>();
	const about = server?.about && (JSON.parse(server.about) as ServerInfo);
	// The server would refuse it, and the agent would have to ask again. This way it keeps waiting.
	if (server && about && !about.devices.includes(approval.key)) {
		const command = acceptCommand({ name: device.name, publicKey: device.public_key });
		return fail(409, `${server.name} doesn't trust this device yet. Run this there: ${command}`);
	}
	if (found.state === "waiting") {
		const { outcome, critical, reason } = await decisionNow(c, found);
		if (outcome === "never") return fail(409, `The rules no longer allow this. ${reason}`);
		if (critical) {
			return fail(409, `By now this takes a command on the server itself: airlock approve ${id}`);
		}
	}
	const person = { id: c.var.user.id, name: c.var.user.name };
	const result = await gateOf(c.var.workspaceId).approve(id, approval, {
		publicKey: device.public_key,
		person,
	});
	if (!result.ok) return fail(409, result.error);
	return c.json({ operation: result.record });
});

decide.post("/:operationId/deny", async (c) => {
	const { id } = await operation(c);
	const { user } = c.var;
	const result = await gateOf(c.var.workspaceId).deny(id, { id: user.id, name: user.name });
	if (!result.ok) return fail(409, result.error);
	return c.json({ operation: result.record });
});

/** Asks the server to put back what the operation changed. That waits for approval like any change. */
decide.post("/:operationId/undo", async (c) => {
	const { id, serverId } = await operation(c);
	const known = await askable(c.env.DB, c.var.workspaceId, serverId);
	if (!known) return fail(409, "Its server isn't connected to this workspace any more");
	const { user } = c.var;
	const result = await gateOf(c.var.workspaceId).ask({
		...known,
		operation: { kind: "undo", operationId: id },
		asker: { id: user.id, name: user.name },
	});
	if (!result.ok) return fail(409, result.error);
	return c.json({ operation: result.record }, 201);
});
