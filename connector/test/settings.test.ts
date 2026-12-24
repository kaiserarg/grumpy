import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { readPolicy, readSettings } from "../src/settings.ts";

const good = {
	serverId: "server1",
	service: "https://example.com",
	workspaceKey: "key",
	stateFolder: "/var/lib/airlock/connector",
};
async function folderWith(files: Record<string, unknown>) {
	const folder = await mkdtemp(join(tmpdir(), "airlock-test-"));
	for (const [name, value] of Object.entries(files)) {
		await writeFile(join(folder, name), typeof value === "string" ? value : JSON.stringify(value));
	}
	return folder;
}

describe("connector.json", () => {
	test("fills in what isn't set", async () => {
		expect(await readSettings(await folderWith({ "connector.json": good }))).toMatchObject({
			folders: [],
			devices: [],
			dockerSocket: null,
		});
	});

	test("is refused when missing, misspelled, or without encryption to another machine", async () => {
		await expect(readSettings(await folderWith({}))).rejects.toThrow(/airlock enroll/);
		for (const wrong of [
			{ ...good, folder: ["/srv"] },
			{ ...good, service: "http://example.com" },
			{ ...good, stateFolder: "here" },
		]) {
			await expect(readSettings(await folderWith({ "connector.json": wrong }))).rejects.toThrow();
		}
	});

	test("an error never repeats what is in the file", async () => {
		const databases = { shop: { readUrl: "postgres://u:hunter2@db/x" } };
		const wrong = await folderWith({ "connector.json": { ...good, databases } });
		await expect(readSettings(wrong)).rejects.toThrow(/databases.shop.writeUrl/);
		await expect(readSettings(wrong)).rejects.not.toThrow(/hunter2/);
	});
});

test("a policy file that is missing, broken or misspelled allows nothing", async () => {
	for (const files of [{}, { "policy.json": "{" }, { "policy.json": { version: 1, rule: [] } }]) {
		const { policy, problem } = await readPolicy(await folderWith(files));
		expect(problem).toBeTruthy();
		expect(policy.rules).toMatchObject([{ outcome: "never", kinds: [] }]);
	}
});
