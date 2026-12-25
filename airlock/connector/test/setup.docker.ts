import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, test } from "vitest";
import type { Settings } from "../src/executor.ts";
import { folders } from "../src/local.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
let environment: Record<string, string>;
let file: string;

beforeEach(async () => {
	const base = await mkdtemp(join(tmpdir(), "airlock-setup-"));
	environment = { AIRLOCK_CONFIG: base, AIRLOCK_STATE: base };
	const at = folders(environment);
	file = at.settingsFile;
	await mkdir(at.connector);
	await writeFile(
		file,
		JSON.stringify({
			serverId: "s",
			service: "http://127.0.0.1:1",
			workspaceKey: "k",
			stateFolder: base,
		}),
	);
});
const settings = async () => JSON.parse(await readFile(file, "utf8")) as Settings;

async function airlock(given: string[], answers: string[] = []) {
	const child = spawn(process.execPath, [CLI, ...given], {
		env: { ...process.env, ...environment },
		stdio: ["pipe", "pipe", "pipe"],
	});
	let text = "";
	for (const stream of [child.stdout, child.stderr])
		stream.on("data", (part) => {
			text += part;
		});
	child.stdin.end(answers.map((line) => `${line}\n`).join(""));
	const code = await new Promise((resolve) => child.on("close", resolve));
	return { code, text };
}
const PLACE = "127.0.0.1:55432/shop";

test("a database is tried, added, listed and removed", async () => {
	const add = (...answers: string[]) => airlock(["databases", "add", "shop"], answers);
	const wrong = await add(PLACE, "", "wrong-one", "", "testbed-write");
	expect(wrong).toMatchObject({ code: 1, text: expect.stringMatching(/didn't accept the name/) });
	// The changing role can do more than read, so it is refused as the reading one.
	const swapped = await add(PLACE, "airlock_write", "testbed-write", "", "testbed-write");
	expect(swapped).toMatchObject({ code: 1, text: expect.stringMatching(/more than read/) });
	expect(await add(PLACE, "")).toMatchObject({ code: 1, text: expect.stringMatching(/Nobody/) });
	expect((await settings()).databases ?? {}).toEqual({});

	const added = await add(PLACE, "", "testbed-read", "", "testbed-write");
	expect(added).toMatchObject({ code: 0, text: expect.stringMatching(/Added/) });
	for (const { text } of [wrong, swapped, added]) expect(text).not.toMatch(/testbed-|wrong-one/);
	expect((await settings()).databases).toEqual({
		shop: {
			readUrl: `postgres://airlock_read:testbed-read@${PLACE}`,
			writeUrl: `postgres://airlock_write:testbed-write@${PLACE}`,
		},
	});
	// Passwords are in it.
	expect((await stat(file)).mode & 0o007).toBe(0);
	expect((await airlock(["databases", "list"])).text.trim()).toBe("shop");
	expect(await add(PLACE)).toMatchObject({ code: 1, text: expect.stringMatching(/already/) });
	expect((await airlock(["databases", "remove", "shop"])).code).toBe(0);
	expect((await settings()).databases).toEqual({});
});

test("Docker is tried before it is on", async () => {
	expect((await airlock(["docker", "on", "/nowhere.sock"])).code).toBe(1);
	expect((await settings()).dockerSocket ?? null).toBeNull();
	const on = await airlock(["docker", "on"]);
	expect(on).toMatchObject({ code: 0, text: expect.stringMatching(/look at all \d+ containers/) });
	expect((await settings()).dockerSocket).toBe("/var/run/docker.sock");
	expect((await airlock(["docker", "off"])).code).toBe(0);
	expect((await settings()).dockerSocket).toBeNull();
	expect((await airlock(["docker"])).code).toBe(2);
});
