import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import type { Plan } from "../../src/gate/messages.ts";
import type { Operation } from "../../src/gate/operations.ts";
import { Refusal } from "../src/executor.ts";
import { runnerFor } from "../src/registry.ts";
import { restorePointsIn } from "../src/restore.ts";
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

	test("no restore point is saved when the disk is almost full, except a tiny one", async () => {
		const { settings } = await testContext();
		const folder = join(settings.stateFolder, "almost-full");
		const MB = 1024 * 1024;
		const disk = { free: 513 * MB, size: 100_000 * MB };
		const points = restorePointsIn(folder, async () => disk);
		const large = { before: "x".repeat(2 * MB) };
		await expect(points.save("op1", "file.write", large)).rejects.toThrow(Refusal);
		expect(await readdir(folder)).toEqual([]);
		await points.save("op2", "container.stop", { name: "web" });
		disk.free = 600 * MB;
		await points.save("op3", "file.write", large);
		// A small disk may be fuller.
		Object.assign(disk, { free: 60 * MB, size: 1000 * MB });
		await points.save("op4", "file.write", large);
		disk.free = 51 * MB;
		await expect(points.save("op5", "file.write", large)).rejects.toThrow(/almost full/);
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

test("secrets are hidden in what is found, planned and said about errors", async () => {
	const secret = `postgres://app:${"hunter2".repeat(2)}@db/shop`;
	const { files, executors } = fakeExecutors(new Map([["/srv/a", secret]]));
	const runner = runnerFor(executors);
	const { context } = await testContext();
	const read: Operation = { kind: "file.read", path: "/srv/a", offset: 0, length: 100 };
	expect(await runner.look(read, context)).toMatchObject({ hidden: 1 });
	const texts = [await runner.look(read, context), await runner.plan(write, context)];
	vi.spyOn(files, "get").mockImplementation(() => {
		throw new Error(`Can't reach ${secret}`);
	});
	texts.push(await runner.look(read, context).catch((error: Error) => error.message as never));
	for (const text of texts) expect(JSON.stringify(text)).not.toContain("hunter2");
	expect(texts[2]).toContain("Can't reach");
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
