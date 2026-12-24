import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashOf } from "../../src/gate/sign.ts";
import { type Change, type Context, Refusal, type Settings } from "../src/executor.ts";
import type { Executors } from "../src/registry.ts";
import { restorePointsIn } from "../src/restore.ts";

/** Files that exist only in memory, done by the same interface as the real ones. `runs` counts changes. */
export function fakeExecutors(files = new Map<string, string>()) {
	const log = { runs: 0 };
	const hash = (text: string | null) => (text === null ? Promise.resolve(null) : hashOf(text));
	const read = (path: string) => files.get(path) ?? null;
	const put = (path: string, text: string | null) =>
		text === null ? files.delete(path) : files.set(path, text);

	const draft = async (path: string, after: string | null, summary: string) => ({
		summary,
		preview: { type: "file" as const, path, before: read(path), after, mode: null },
		before: await hash(read(path)),
		after: await hash(after),
		rows: null,
		undoable: true,
	});
	const undo: Pick<Change<"file.write">, "planUndo" | "runUndo"> = {
		planUndo: async (saved) => {
			const { path, before, after } = saved as Saved;
			if (read(path) !== after) throw new Refusal(`${path} was changed since`);
			return draft(path, before, `Put ${path} back`);
		},
		runUndo: async (saved, plan) => {
			const { path, before } = saved as Saved;
			if ((await hash(read(path))) !== plan.before) throw new Refusal(`${path} was changed since`);
			log.runs++;
			put(path, before);
		},
	};
	const change = async (path: string, after: string | null, before: string | null, c: Context) => {
		if ((await hash(read(path))) !== before) throw new Refusal(`${path} was changed since`);
		const kind = after === null ? "file.delete" : "file.write";
		await c.restorePoints.save(c.operationId, kind, { path, before: read(path), after });
		log.runs++;
		put(path, after);
	};
	const executors: Executors = {
		"file.read": async ({ path }) => {
			const text = read(path);
			if (text === null) throw new Refusal(`There is no ${path}`);
			return { type: "text", text, truncated: false, hidden: 0 };
		},
		"file.write": {
			plan: ({ path, content }) => draft(path, content, `Write ${path}`),
			run: ({ path, content }, plan, context) => change(path, content, plan.before, context),
			...undo,
		},
		"file.delete": {
			plan: ({ path }) => draft(path, null, `Delete ${path}`),
			run: ({ path }, plan, context) => change(path, null, plan.before, context),
			...undo,
		},
	};
	return { files, executors, log };
}
type Saved = { path: string; before: string | null; after: string | null };

/** Settings and a context in a new temporary folder. */
export async function testContext(operationId = "op1") {
	const stateFolder = await mkdtemp(join(tmpdir(), "airlock-test-"));
	const settings: Settings = {
		serverId: "server1",
		service: "http://127.0.0.1:1",
		workspaceKey: "",
		folders: [],
		databases: {},
		dockerSocket: null,
		devices: [],
		stateFolder,
	};
	const context: Context = {
		operationId,
		settings,
		restorePoints: restorePointsIn(join(stateFolder, "restore")),
		signal: AbortSignal.timeout(20_000),
	};
	return { settings, context };
}
