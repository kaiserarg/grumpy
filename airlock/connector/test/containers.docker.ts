import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterEach, expect, test } from "vitest";
import type { Plan } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import type { Context } from "../src/executor.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { testContext } from "./fakes.ts";

// Only containers made here, with a name of their own and the testbed's label.
const run = promisify(execFile);
const docker = async (...args: string[]) => (await run("docker", args)).stdout.trim();
const made: string[] = [];
async function make(command: string, ...options: string[]) {
	const name = `airlock-test-${randomUUID().slice(0, 8)}`;
	made.push(name);
	await docker(
		...["run", "-d", "--name", name, "--label", "airlock.testbed=true", "--stop-timeout", "1"],
		...[...options, "alpine:3.20", "sh", "-c", command],
	);
	return name;
}
afterEach(async () => {
	for (const name of made.splice(0)) await docker("rm", "-f", name).catch(() => {});
});

const runner = runnerFor(executors);
async function contexts() {
	const { context } = await testContext();
	context.settings.dockerSocket = "/var/run/docker.sock";
	let count = 0;
	return () => ({ ...context, operationId: `op${++count}` });
}
async function doIt(operation: Operation, context: Context) {
	const plan = (await runner.plan(operation, context)) as unknown as Plan;
	await runner.run(operation, plan, context);
	return plan;
}
const running = (name: string) => docker("inspect", "-f", "{{.State.Running}}", name);
const LOOP = "echo started; while true; do sleep 0.2; done";

test("list, inspect and logs", async () => {
	const next = await contexts();
	const name = await make(
		"echo out; sleep 0.2; echo err >&2; sleep 0.2; echo DB_PASSWORD=planted-log; sleep 100",
		...["-e", "API_KEY=planted-env", "--label", "my.token=planted-label"],
	);
	const list = await runner.look({ kind: "container.list" }, next());
	if (list.type !== "rows") throw new Error("Expected rows");
	expect(list.rows.find((row) => row[0] === name)?.slice(1, 3)).toEqual(["alpine:3.20", "running"]);

	const seen = await runner.look({ kind: "container.inspect", container: name }, next());
	expect(JSON.stringify(seen)).not.toContain("planted-env");
	expect(JSON.stringify(seen)).not.toContain("planted-label");
	expect(JSON.stringify(seen)).toContain("API_KEY");

	await expect
		.poll(async () => {
			const log = await runner.look({ kind: "container.logs", container: name, lines: 10 }, next());
			return log.type === "text" ? log.text : "";
		})
		.toMatch(/Z out\n.*Z err\n.*Z DB_PASSWORD=\[hidden: looks like a password\]\n$/s);
});

test("logs of a container with a terminal, and only as many lines as asked", async () => {
	const next = await contexts();
	const name = await make("seq 1 50; sleep 100", "-t");
	await expect
		.poll(async () => {
			const log = await runner.look({ kind: "container.logs", container: name, lines: 2 }, next());
			return log.type === "text" ? log.text : "";
		})
		.toMatch(/^\S+Z 49\n\S+Z 50\n$/);
});

test("stop, undo, and start, undo", async () => {
	const next = await contexts();
	const name = await make(LOOP);
	const plan = await doIt({ kind: "container.stop", container: name }, next());
	expect(plan).toMatchObject({
		undoable: true,
		preview: { type: "container", name, image: "alpine:3.20", from: "running", to: "stopped" },
	});
	expect(await running(name)).toBe("false");
	await doIt({ kind: "undo", operationId: "op1" }, next());
	expect(await running(name)).toBe("true");
	// It runs again, so there is nothing left to undo.
	await expect(runner.plan({ kind: "undo", operationId: "op1" }, next())).rejects.toThrow(/since/);

	await docker("stop", name);
	const start = next();
	await doIt({ kind: "container.start", container: name }, start);
	expect(await running(name)).toBe("true");
	await doIt({ kind: "undo", operationId: start.operationId }, next());
	expect(await running(name)).toBe("false");
});

test("restart gives a new start, and no undo", async () => {
	const next = await contexts();
	const name = await make(LOOP);
	const startedAt = () => docker("inspect", "-f", "{{.State.StartedAt}}", name);
	const before = await startedAt();
	const context = next();
	const plan = await doIt({ kind: "container.restart", container: name }, context);
	expect(plan.undoable).toBe(false);
	expect(await startedAt()).not.toBe(before);
	expect(await context.restorePoints.load(context.operationId)).toBeNull();
});

test("a plan is only good for the container and the state it was made for", async () => {
	const next = await contexts();
	const name = await make(LOOP);
	const operation = { kind: "container.stop", container: name } as const;
	const context = next();
	const plan = (await runner.plan(operation, context)) as unknown as Plan;

	// Another container takes the name.
	await docker("rm", "-f", name);
	await docker(
		...["run", "-d", "--name", name, "--label", "airlock.testbed=true", "--stop-timeout", "1"],
		...["alpine:3.20", "sh", "-c", LOOP],
	);
	await expect(runner.run(operation, plan, context)).rejects.toThrow(/changed since/);
	expect(await running(name)).toBe("true");

	const again = next();
	const second = (await runner.plan(operation, again)) as unknown as Plan;
	await docker("stop", name);
	await expect(runner.run(operation, second, again)).rejects.toThrow(/already stopped/);
	expect(await again.restorePoints.load(again.operationId)).toBeNull();
});

test("says so when a container ends right after starting", async () => {
	const next = await contexts();
	const name = await make("exit 3");
	await expect.poll(() => running(name)).toBe("false");
	await expect(doIt({ kind: "container.start", container: name }, next())).rejects.toThrow(
		/exit code 3/,
	);
});
