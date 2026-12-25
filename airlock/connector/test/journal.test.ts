import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { type Entry, Journal, KEEP_FOR, readEntry } from "../src/journal.ts";

const folder = () => mkdtemp(join(tmpdir(), "airlock-test-"));
const entry = (operationId: string, changes: Partial<Entry> = {}): Entry => ({
	v: 1,
	operationId,
	ask: null,
	operation: { kind: "file.delete", path: "/srv/a" },
	operationHash: "",
	state: "waiting",
	plan: null,
	planHash: null,
	nonce: null,
	answer: null,
	answerId: null,
	received: false,
	updatedAt: 1000,
	...changes,
});

describe("the journal", () => {
	test("is the same after a restart, and drops what a crash cut off", async () => {
		const at = await folder();
		const journal = await Journal.open(at);
		await journal.save(entry("a"));
		await journal.save(entry("a", { state: "started" }));
		await writeFile(join(at, "a.json.123.tmp"), "{ half");
		const again = await Journal.open(at);
		expect(again.all()).toEqual([entry("a", { state: "started" })]);
		expect(await readdir(at)).toEqual(["a.json"]);
		expect(await readEntry(at, "a")).toEqual(again.get("a"));
	});

	test("doesn't start with a record it can't read, because guessing could run something twice", async () => {
		const at = await folder();
		await writeFile(join(at, "a.json"), "{ half");
		await expect(Journal.open(at)).rejects.toThrow();
	});

	test("keeps ids inside its folder", async () => {
		const at = await folder();
		const journal = await Journal.open(at);
		await expect(journal.save(entry("../a"))).rejects.toThrow(/id/);
		expect(await readEntry(at, "../a")).toBeNull();
		expect(await readEntry(at, "missing")).toBeNull();
	});

	test("forgets old ones, but never one that was started", async () => {
		const at = await folder();
		const journal = await Journal.open(at);
		await journal.save(entry("over", { state: "answered" }));
		await journal.save(entry("waiting"));
		await journal.save(entry("started", { state: "started" }));
		await journal.prune(KEEP_FOR);
		expect(journal.all().map(({ operationId }) => operationId)).toEqual(["over", "started"]);
		await journal.prune(KEEP_FOR + 2000);
		expect(await readdir(at)).toEqual(["started.json"]);
	});
});
