import { Hono } from "hono";
import type { Device } from "../../../gate/records";
import { exportPublic, importPublic, keyId } from "../../../gate/sign";
import { deviceInput } from "../../../shared/devices";
import { record, recording } from "../../activity";
import { newId } from "../../crypto";
import { type AppEnv, body, fail } from "../../http";

const MAX_DEVICES = 20;

/** Phones and browsers that can approve. */
export const devices = new Hono<AppEnv>();

type Row = {
	id: string;
	user_id: string;
	key_id: string;
	public_key: string;
	name: string;
	person: string;
	created_at: number;
};
const show = (row: Row, userId: string): Device => ({
	id: row.id,
	key: row.key_id,
	publicKey: row.public_key,
	name: row.name,
	person: row.person,
	mine: row.user_id === userId,
	createdAt: row.created_at,
});
/** Someone who left and is invited again starts without devices. Use it like `dropInvitesBy`. */
export const dropDevicesOf = (db: D1Database, workspaceId: string, userId: string) =>
	db
		.prepare(
			`DELETE FROM devices WHERE workspace_id = ? AND user_id = ? AND NOT EXISTS (
				SELECT 1 FROM members WHERE workspace_id = devices.workspace_id
				AND user_id = devices.user_id)`,
		)
		.bind(workspaceId, userId);

/** Only of people who are still in the workspace. */
const SELECT = `SELECT devices.*, users.name AS person FROM devices
	JOIN users ON users.id = devices.user_id
	JOIN members ON members.user_id = devices.user_id AND members.workspace_id = devices.workspace_id
	WHERE devices.workspace_id = ?`;

devices.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY devices.created_at, devices.id`)
		.bind(c.var.workspaceId)
		.all<Row>();
	return c.json({ devices: results.map((row) => show(row, c.var.user.id)) });
});

devices.post("/", async (c) => {
	const { name, publicKey } = await body(c, deviceInput);
	const same = await importPublic(publicKey).then(exportPublic, () => null);
	// The same key can be written in more than one way, and each would have another fingerprint.
	if (same !== publicKey) return fail(400, "That isn't a device's key");
	const device: Device = {
		id: newId(),
		key: await keyId(publicKey),
		publicKey,
		name,
		person: c.var.user.name,
		mine: true,
		createdAt: Date.now(),
	};
	// Membership is checked again, so someone who is being removed right now leaves nothing behind.
	const { meta } = await c.env.DB.prepare(
		`INSERT INTO devices (id, workspace_id, user_id, name, public_key, key_id, created_at)
		 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
		 WHERE (SELECT COUNT(*) FROM devices WHERE workspace_id = ?2 AND user_id = ?3) < ?8
		 AND EXISTS (SELECT 1 FROM members WHERE workspace_id = ?2 AND user_id = ?3)
		 ON CONFLICT DO NOTHING`,
	)
		.bind(
			device.id,
			c.var.workspaceId,
			c.var.user.id,
			name,
			publicKey,
			device.key,
			device.createdAt,
			MAX_DEVICES,
		)
		.run();
	if (!meta.changes) {
		const taken = await c.env.DB.prepare(
			"SELECT 1 FROM devices WHERE workspace_id = ? AND key_id = ?",
		)
			.bind(c.var.workspaceId, device.key)
			.first();
		return fail(
			409,
			taken
				? "This device is already paired"
				: `You can pair at most ${MAX_DEVICES} devices. Remove one first`,
		);
	}
	await record(c, "device.added", {});
	return c.json({ device }, 201);
});

devices.delete("/:id", async (c) => {
	const row = await c.env.DB.prepare(
		"SELECT id, user_id FROM devices WHERE workspace_id = ? AND id = ?",
	)
		.bind(c.var.workspaceId, c.req.param("id"))
		.first<{ id: string; user_id: string }>();
	if (!row) return fail(404, "Device not found");
	if (row.user_id !== c.var.user.id && c.var.role === "member") {
		return fail(403, "Only admins can remove other people's devices");
	}
	await c.env.DB.batch([
		c.env.DB.prepare("DELETE FROM devices WHERE workspace_id = ? AND id = ?").bind(
			c.var.workspaceId,
			row.id,
		),
		recording(c, "device.removed", { userId: row.user_id }),
	]);
	return c.json({ ok: true });
});
