import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { Plan } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import { Refusal } from "../src/executor.ts";
import { runnerFor } from "../src/registry.ts";
import { fakeExecutors, testContext } from "./fakes.ts";

const write: Operation = { kind: "file.write", path: "/srv/a", content: "new" };

describe("doing operations", () => {
	test("a change saves a restore point, and an undo uses it", async () => {
		const { files, executors } = fakeExecutors(new Map([["/srv/a", "old"]]));
		const runner = runnerFor(executors);
		const { context } = await testContext("op1");
		await runner.run(write, (await runner.plan(write, context)) as unknown as Plan, context);
		expect(files.get("/srv/a")).toBe("new");

		const undo: Operation = { kind: "undo", operationId: "op1" };
		const later = { ...context, operationId: "op2" };
		const plan = await runner.plan(undo, later);
		expect(plan).toMatchObject({ undoable: false, preview: { before: "new", after: "old" } });
		await runner.run(undo, plan as unknown as Plan, later);
		expect(files.get("/srv/a")).toBe("old");
	});

	test("what nobody does here is refused", async () => {
		const runner = runnerFor({});
		const { context } = await testContext();
		await expect(runner.plan(write, context)).rejects.toThrow(Refusal);
		await expect(runner.look({ kind: "host.info" }, context)).rejects.toThrow(Refusal);
		// A change can't get in through the door for looks, which asks nobody.
		const { executors } = fakeExecutors();
		await expect(runnerFor(executors).look(write, context)).rejects.toThrow(Refusal);
		await expect(runner.plan({ kind: "undo", operationId: "never" }, context)).rejects.toThrow(
			/no restore point/,
		);
	});
});

describe("restore points", () => {
	test("are private, whole, and never replaced", async () => {
		const { context, settings } = await testContext();
		const { save, load } = context.restorePoints;
		await save("op1", "file.write", { text: "é\u0000" });
		expect(await load("op1")).toEqual({ kind: "file.write", data: { text: "é\u0000" } });
		await expect(save("op1", "file.write", {})).rejects.toThrow();
		expect(await load("op1")).toEqual({ kind: "file.write", data: { text: "é\u0000" } });
		const folder = join(settings.stateFolder, "restore");
		expect(await readdir(folder)).toEqual(["op1.json"]);
		expect((await stat(join(folder, "op1.json"))).mode & 0o777).toBe(0o600);
	});

	test("an id can't lead to another folder", async () => {
		const { context } = await testContext();
		for (const id of ["../op1", "a/b", "", ".", "a\0"]) {
			await expect(context.restorePoints.save(id, "file.write", {})).rejects.toThrow(/id/);
			await expect(context.restorePoints.load(id)).rejects.toThrow(/id/);
		}
	});
});
