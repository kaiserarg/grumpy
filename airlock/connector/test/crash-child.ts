import { appendFileSync } from "node:fs";
import { folders } from "../src/local.ts";
import { startConnector } from "../src/main.ts";
import type { Runner } from "../src/registry.ts";

// A connector as a process of its own, for connection.test.ts to kill. Its one change adds a line to a
// file, and then never finishes.
const [marks = "", root = ""] = process.argv.slice(2);
const runner: Runner = {
	look: async () => ({ type: "nothing" }),
	plan: async () => ({
		summary: "Add a line",
		preview: { type: "file", path: "/srv/a", before: null, after: "new", mode: null },
		before: null,
		after: null,
		rows: null,
		undoable: true,
	}),
	run: async () => {
		appendFileSync(marks, "ran\n");
		await new Promise(() => {});
	},
};
await startConnector({
	folders: folders({ AIRLOCK_CONFIG: `${root}/etc`, AIRLOCK_STATE: `${root}/var` }),
	helper: runner,
	local: runner,
	waits: { first: 20, longest: 50 },
});
