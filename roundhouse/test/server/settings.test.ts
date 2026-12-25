import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { applyRestore, backUp, restoreNext } from "../../src/server/backup.ts";
import { openHub } from "../../src/server/hub.ts";
import { isFree, isRoundhouse, nextFree, whoHas } from "../../src/server/start.ts";
import type { DataState, Settings } from "../../src/shared/settings.ts";
import { testApp } from "./helpers.ts";

const ledger = (hub: Awaited<ReturnType<typeof testApp>>["hub"], at: string) =>
	hub.db.run(
		"INSERT INTO ledger (at, model, provider, who_type, who_id, status, input) VALUES (?, 'm', 'cloud', 'chat', 'c', 'ok', 5)",
		at,
	);
function home() {
	const path = mkdtempSync(join(tmpdir(), "roundhouse-backup-"));
	onTestFinished(() => rmSync(path, { recursive: true, force: true }));
	return path;
}

test("settings are kept, and wrong ones refused", async () => {
	const { hub, call } = await testApp();
	const read = async () => (await (await call("/api/settings")).json()) as Settings;
	expect(await read()).toMatchObject({
		welcomed: false,
		secrets: "replace",
		agents: { steps: 150 },
		projects: [],
	});
	hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'Shop', '/x', '')");
	const patch = (json: unknown) => call("/api/settings", { method: "PATCH", json });
	expect((await patch({ welcomed: true, secrets: "warn" })).status).toBe(200);
	expect((await patch({ secrets: "maybe" })).status).toBe(400);
	expect((await patch({ sessions: [] })).status).toBe(400);
	expect((await patch({ agents: { steps: 0, minutes: 1, tokens: null, dollars: null } })).status).toBe(400);
	const own = await call("/api/settings/projects/p/secrets", { method: "PUT", json: { secrets: "off" } });
	expect(own.status).toBe(200);
	expect(await read()).toMatchObject({
		welcomed: true,
		secrets: "warn",
		projects: [{ id: "p", secrets: "off" }],
	});
	const nobody = await call("/api/settings/projects/q/secrets", { method: "PUT", json: { secrets: "off" } });
	expect(nobody.status).toBe(404);
});

test("the export has everything but the keys", async () => {
	const { hub, call } = await testApp();
	hub.db.run("UPDATE providers SET key_sealed = 'SEALED' WHERE id = 'cloud'");
	hub.db.run(
		"INSERT INTO apps (id, name, key_hash, key_hint, created_at) VALUES ('a', 'Editor', 'HASHED', '…x', '')",
	);
	hub.db.run(
		"INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c', 'A “title”', '', '')",
	);
	hub.db.set("secrets_salt", "SALTED");
	for (let day = 10; day < 30; day++) ledger(hub, `2026-11-${day}T00:00:00.000Z`);
	const answer = await call("/api/settings/export");
	expect(answer.headers.get("content-disposition")).toMatch(/attachment; filename="roundhouse-/);
	const text = await answer.text();
	const { tables } = JSON.parse(text);
	expect(tables.conversations[0].title).toBe("A “title”");
	expect(tables.ledger).toHaveLength(20);
	expect(tables.apps[0]).toMatchObject({ name: "Editor" });
	for (const word of ["SEALED", "HASHED", "SALTED", "key_sealed", "sign_in", "sessions"])
		expect(text).not.toContain(word);
});

test("forgets the ledger before a day, and the sums with it", async () => {
	const { hub, call } = await testApp();
	ledger(hub, "2026-11-01T10:00:00.000Z");
	ledger(hub, "2026-12-01T10:00:00.000Z");
	const json = { before: "2026-11-15T00:00:00.000Z" };
	expect(await (await call("/api/settings/ledger/count", { json })).json()).toEqual({ requests: 1 });
	expect(await (await call("/api/settings/ledger/forget", { json })).json()).toEqual({ requests: 1 });
	expect(hub.db.all("SELECT hour, requests FROM usage_hours")).toEqual([
		{ hour: "2026-12-01T10", requests: 1 },
	]);
	expect((await call("/api/settings/ledger/forget", { json: { before: "yesterday" } })).status).toBe(400);
});

test("backs up while running, and goes back at the next start, which can be undone", async () => {
	const at = home();
	const first = openHub({ home: at });
	first.db.set("note", "old");
	const backup = backUp(first);
	expect(statSync(join(at, "backups", backup.name)).mode & 0o777).toBe(0o600);
	first.db.set("note", "new");
	restoreNext(at, backup.name);
	expect(first.db.setting("note", "")).toBe("new");
	await first.close();

	const done = applyRestore(at);
	expect(done?.from).toBe(backup.name);
	const second = openHub({ home: at });
	expect(second.db.setting("note", "")).toBe("old");
	await second.close();
	expect(applyRestore(at)).toBeNull();

	restoreNext(at, done!.kept!);
	applyRestore(at);
	const third = openHub({ home: at });
	expect(third.db.setting("note", "")).toBe("new");
	await third.close();
	expect(readdirSync(at).filter((name) => /restore-next|\.new$/.test(name))).toEqual([]);
});

test("refuses a backup that is damaged, newer, or somewhere else", async () => {
	const at = home();
	const hub = openHub({ home: at });
	const { name } = backUp(hub);
	writeFileSync(join(at, "backups", "torn.db"), readFileSync(join(at, "backups", name)).subarray(0, 9000));
	writeFileSync(join(at, "backups", "text.db"), "not a database at all");
	hub.db.run("INSERT INTO migrations (name, at) VALUES ('9999_later.sql', '')");
	const newer = backUp(hub).name;
	expect(newer).not.toBe(name);
	expect(() => restoreNext(at, "torn.db")).toThrow(/damaged/);
	expect(() => restoreNext(at, "text.db")).toThrow(/damaged/);
	expect(() => restoreNext(at, newer)).toThrow(/newer/);
	expect(() => restoreNext(at, "../roundhouse.db")).toThrow(/no such/);
	await hub.close();
	expect(applyRestore(at)).toBeNull();
});

test("backups by the page: make, restore, cancel, delete", async () => {
	const { hub, call } = await testApp();
	const state = async (path: string, method: string) => {
		const answer = await call(`/api/settings/${path}`, { method });
		return { status: answer.status, body: (await answer.json()) as DataState & { error?: string } };
	};
	const { body } = await state("backups", "POST");
	const name = body.backups[0]!.name;
	expect((await state(`backups/${name}/restore`, "POST")).body.restoring).toBe(name);
	expect((await state(`backups/${name}`, "DELETE")).status).toBe(400);
	expect((await state("restore", "DELETE")).body.restoring).toBeNull();
	expect((await state(`backups/${name}`, "DELETE")).body.backups).toEqual([]);
	expect((await state("backups/..%2Froundhouse.db", "DELETE")).status).toBe(400);
	expect(hub.db.setting("welcomed", false)).toBe(false);
});

test("says who has the port, and finds the next one", async () => {
	const server = createServer((_, response) => response.writeHead(401).end("{}"));
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	onTestFinished(() => void server.close());
	const { port } = server.address() as AddressInfo;
	expect(await isFree(port)).toBe(false);
	expect(await isRoundhouse(port)).toBe(false);
	expect(await nextFree(port)).toBeGreaterThan(port);
	const by = await whoHas(port);
	if (by) expect(by).toContain(`process ${process.pid}`);
});
