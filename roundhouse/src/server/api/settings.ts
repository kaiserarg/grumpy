import { type Context, Hono } from "hono";
import { stream } from "hono/streaming";
import { z } from "zod";
import { knownProviders } from "../../shared/model.ts";
import {
	type AgentLimits,
	agentLimits,
	SecretsMode,
	type Settings,
	SettingsChange,
} from "../../shared/settings.ts";
import { sandbox } from "../agents/sandbox.ts";
import {
	BackupProblem,
	backUp,
	cancelRestore,
	dataState,
	exported,
	forgetRequestsBefore,
	removeBackup,
	requestsBefore,
	restoreNext,
} from "../backup.ts";
import type { Hub } from "../hub.ts";
import { body } from "./check.ts";

const Before = z.object({ before: z.iso.datetime() });

export const settingsRoutes = (hub: Hub) => {
	const all = async (): Promise<Settings> => ({
		welcomed: hub.db.setting("welcomed", false),
		secrets: hub.db.setting<SecretsMode>("secrets", "replace"),
		projects: hub.db
			.all<{ id: string; name: string }>("SELECT id, name FROM projects ORDER BY name")
			.map((project) => ({
				...project,
				secrets: hub.db.setting<SecretsMode | null>(`secrets:${project.id}`, null),
			})),
		agents: hub.db.setting<AgentLimits>("agents", agentLimits),
		keyPages: Object.fromEntries(knownProviders.map((one) => [one.id, one.keyPage])),
		sandbox: await sandbox(hub),
	});
	const attempt = (c: Context, work: () => void) => {
		try {
			work();
		} catch (error) {
			if (error instanceof BackupProblem) return c.json({ error: error.message }, 400);
			throw error;
		}
		hub.bus.tell("settings");
		return c.json(dataState(hub));
	};
	return new Hono()
		.get("/", async (c) => c.json(await all()))
		.patch("/", body(SettingsChange), async (c) => {
			for (const [key, value] of Object.entries(c.req.valid("json"))) hub.db.set(key, value);
			hub.bus.tell("settings");
			return c.json(await all());
		})
		.put("/projects/:id/secrets", body(z.object({ secrets: SecretsMode.nullable() })), async (c) => {
			const id = c.req.param("id");
			if (!hub.db.get("SELECT 1 FROM projects WHERE id = ?", id))
				return c.json({ error: "There is no such project." }, 404);
			hub.db.set(`secrets:${id}`, c.req.valid("json").secrets);
			hub.bus.tell("settings");
			return c.json(await all());
		})
		.get("/data", (c) => c.json(dataState(hub)))
		.get("/export", (c) => {
			const now = hub.now();
			c.header("content-type", "application/json");
			c.header(
				"content-disposition",
				`attachment; filename="roundhouse-${now.toISOString().slice(0, 10)}.json"`,
			);
			return stream(c, async (out) => {
				for (const piece of exported(hub.db, now)) {
					if (out.aborted) return;
					await out.write(piece);
				}
			});
		})
		.post("/backups", (c) => attempt(c, () => backUp(hub)))
		.delete("/backups/:name", (c) => attempt(c, () => removeBackup(hub.home, c.req.param("name"))))
		.post("/backups/:name/restore", (c) => attempt(c, () => restoreNext(hub.home, c.req.param("name"))))
		.delete("/restore", (c) => attempt(c, () => cancelRestore(hub.home)))
		.post("/ledger/count", body(Before), (c) =>
			c.json({ requests: requestsBefore(hub, c.req.valid("json").before) }),
		)
		.post("/ledger/forget", body(Before), (c) => {
			const requests = forgetRequestsBefore(hub, c.req.valid("json").before);
			hub.bus.tell("usage");
			hub.bus.tell("settings");
			return c.json({ requests });
		});
};
