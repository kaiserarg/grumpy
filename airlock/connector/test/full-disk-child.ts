import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	unlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import type { Plan } from "../../src/gate/messages.ts";
import { type OperationInput, operationSchema } from "../../src/gate/operations.ts";
import type { Context } from "../src/executor.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { restorePointsIn } from "../src/restore.ts";

/**
 * Runs in a throwaway container as root, with a very small disk at /state. Plans one change of each kind,
 * fills the disk, tries them, then makes room and tries again. Prints what happened as JSON.
 */
const [databaseUrl = "", container = ""] = process.argv.slice(2);
mkdirSync("/srv/site", { recursive: true });
writeFileSync("/srv/site/a.txt", "old");

const context = (operationId: string): Context => ({
	operationId,
	settings: {
		serverId: "s",
		service: "http://127.0.0.1:1",
		workspaceKey: "",
		folders: ["/srv/site"],
		databases: { shop: { readUrl: databaseUrl, writeUrl: databaseUrl } },
		dockerSocket: "/var/run/docker.sock",
		devices: [],
		stateFolder: "/state",
	},
	restorePoints: restorePointsIn("/state/restore"),
	signal: AbortSignal.timeout(30_000),
});
const changes: Record<string, OperationInput> = {
	file: { kind: "file.write", path: "/srv/site/a.txt", content: "new" },
	container: { kind: "container.stop", container },
	rows: {
		kind: "database.update",
		database: "shop",
		table: { name: "things" },
		where: [{ column: "id", is: "=", value: 1 }],
		set: { note: "new" },
	},
};

const runner = runnerFor(executors);
const plans = new Map<string, Plan>();
for (const [name, input] of Object.entries(changes)) {
	plans.set(
		name,
		(await runner.plan(operationSchema.parse(input), context(name))) as unknown as Plan,
	);
}
const tryAll = async () => {
	const results: Record<string, string> = {};
	for (const [name, input] of Object.entries(changes)) {
		results[name] = await runner
			.run(operationSchema.parse(input), plans.get(name) as Plan, context(name))
			.then(
				() => "done",
				(error: Error) => `${error.constructor.name}: ${error.message}`,
			);
	}
	return { results, file: readFileSync("/srv/site/a.txt", "utf8") };
};

const filler = openSync("/state/filler", "w");
let code = "";
while (!code) {
	try {
		writeSync(filler, Buffer.alloc(4096));
	} catch (error) {
		code = String((error as NodeJS.ErrnoException).code);
	}
}
closeSync(filler);
const full = await tryAll();
// Says how far it is, and waits until the test has looked at the database and the container.
console.log(JSON.stringify({ code, full }));
await new Promise((resolve) => process.stdin.once("data", resolve));
unlinkSync("/state/filler");
console.log(JSON.stringify({ later: await tryAll() }));
process.exit(0);
