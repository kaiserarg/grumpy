import { expect, test } from "vitest";
import { commandOf, disksIn, duration, parseStat } from "../src/host.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { testContext } from "./fakes.ts";

test("a program can't confuse us with its name", () => {
	const rest = `S 7 ${"0 ".repeat(17)}4200 0 25 0`;
	expect(parseStat(`12 (a) R 1 (b) ${rest}`)).toEqual({
		name: "a) R 1 (b",
		state: "S",
		parent: "7",
		started: 4200,
		pages: 25,
	});
});

test("secrets in arguments are hidden, separate or in one text", () => {
	expect(commandOf("mysqld\0--password\0two words\0--port=1\0").text).toBe(
		"mysqld --password [hidden: looks like a password] --port=1",
	);
	expect(commandOf("worker: postgres://a:hunter2@db/x").text).not.toContain("hunter2");
	expect(commandOf("mysql -phunter2 shop").text).not.toContain("hunter2");
	expect(commandOf(`x\0${"y".repeat(900)}\0`).text).toHaveLength(503);
});

test("disks and times", () => {
	expect(
		disksIn(
			"/dev/sda1 / ext4\nproc /proc proc\n/dev/sda1 /etc/hosts ext4\n/dev/sdb /my\\040disk xfs\n/dev/sdc /snap squashfs",
		),
	).toEqual(["/", "/my disk"]);
	expect([59, 3700, 90_000].map(duration)).toEqual(["0 min", "1 h 1 min", "1 d 1 h"]);
});

test("looking at this machine", async () => {
	const { context } = await testContext();
	const runner = runnerFor(executors);
	const info = await runner.look({ kind: "host.info" }, context);
	expect(info).toMatchObject({
		type: "text",
		text: expect.stringMatching(/Memory: .* free of [^0].*\n/),
	});
	process.env.AIRLOCK_PLANTED = "planted-in-environment";
	const list = await runner.look({ kind: "host.processes" }, context);
	if (list.type !== "rows") throw new Error("Expected rows");
	expect(list.rows.some(([pid]) => pid === String(process.pid))).toBe(true);
	expect(JSON.stringify(list)).not.toContain("planted-in-environment");
});
