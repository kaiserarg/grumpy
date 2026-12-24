import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { exportPublic, newKeyPair } from "../../src/gate/sign.ts";
import { enroll, serviceAddress } from "../src/enroll.ts";
import type { Settings } from "../src/executor.ts";
import { loadKeys } from "../src/keys.ts";
import { type Folders, folders } from "../src/local.ts";
import { openReplay } from "../src/replay.ts";

let at: Folders;
let service: string;
let server: Server;
let requests: { code: string; publicKey: string; hostname: string }[];
let answer: { status: number; body: unknown; location?: string };

beforeEach(async () => {
	const folder = await mkdtemp(join(tmpdir(), "airlock-enroll-"));
	at = folders({ AIRLOCK_CONFIG: join(folder, "etc"), AIRLOCK_STATE: join(folder, "state") });
	await mkdir(at.config);
	await mkdir(at.connector, { recursive: true });
	requests = [];
	const workspaceKey = await exportPublic((await newKeyPair(true)).publicKey);
	answer = { status: 201, body: { serverId: "server-1", serverName: "Shop", workspaceKey } };
	server = createServer(async (request, response) => {
		let text = "";
		for await (const chunk of request) text += chunk;
		if (request.url === "/api/connector/enroll") requests.push(JSON.parse(text));
		response.writeHead(answer.status, answer.location ? { location: answer.location } : {});
		response.end(JSON.stringify(answer.body));
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	service = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => server.close());

const run = (extra: { replace?: boolean } = {}) =>
	enroll({ service, code: " ABCD-EFGH-JKLM ", hostname: "shop-1", at, ...extra });
const settings = async () => JSON.parse(await readFile(at.settingsFile, "utf8")) as Settings;

describe("enrolling", () => {
	it("sends only the public key, and keeps the workspace's", async () => {
		const result = await run();
		expect(result).toMatchObject({ serverId: "server-1", serverName: "Shop" });
		const keys = await loadKeys(at.connector);
		expect(requests).toEqual([
			{ code: "ABCD-EFGH-JKLM", publicKey: keys.publicKey, hostname: "shop-1" },
		]);
		expect(await settings()).toMatchObject({
			serverId: "server-1",
			service,
			workspaceKey: (answer.body as { workspaceKey: string }).workspaceKey,
			stateFolder: at.connector,
		});
		expect((await stat(at.settingsFile)).mode & 0o777).toBe(0o640);
		expect((await openReplay(at.connector)).lastSeq()).toBe(0);
		expect((await readdir(at.connector)).sort()).toEqual(["key.json", "replay.json"]);
	});

	it("doesn't replace a key by accident", async () => {
		await run();
		const before = [await loadKeys(at.connector).then((k) => k.publicKey), await settings()];
		await expect(run()).rejects.toThrow("already enrolled");
		expect(requests).toHaveLength(1);
		expect([(await loadKeys(at.connector)).publicKey, await settings()]).toEqual(before);
	});

	it("replaces it when told to, keeping the owner's settings but not the phones", async () => {
		await run();
		const first = (await loadKeys(at.connector)).publicKey;
		const changed = {
			...(await settings()),
			folders: ["/srv/app"],
			devices: [{ key: "k", publicKey: "p", name: "Phone" }],
		};
		await writeFile(at.settingsFile, JSON.stringify(changed));
		await run({ replace: true });
		expect((await loadKeys(at.connector)).publicKey).not.toBe(first);
		expect(await settings()).toMatchObject({ folders: ["/srv/app"], devices: [] });
	});

	it("leaves nothing behind when the service refuses or answers nonsense", async () => {
		for (const [next, message] of [
			[{ status: 404, body: { error: "That code is wrong" } }, "That code is wrong"],
			[{ status: 500, body: null }, "answered 500"],
			[{ status: 201, body: { serverId: "../x", serverName: "", workspaceKey: "x" } }, "isn't an"],
			[
				{ status: 201, body: { serverId: "a", serverName: "", workspaceKey: "x".repeat(87) } },
				"isn't an",
			],
			[{ status: 307, body: null, location: "/elsewhere" }, "can't be reached"],
		] as const) {
			answer = next;
			await expect(run()).rejects.toThrow(message);
			expect(await readdir(at.connector)).toEqual([]);
			expect(await readdir(at.config)).toEqual([]);
		}
	});

	it("only talks to an encrypted address, or this same machine", () => {
		expect(serviceAddress("https://example.com/servers")).toBe("https://example.com");
		expect(serviceAddress("http://localhost:5173")).toBe("http://localhost:5173");
		for (const bad of [
			"http://example.com",
			"example.com",
			"ftp://localhost",
			"https://me:secret@example.com",
			"",
		]) {
			expect(() => serviceAddress(bad)).toThrow("https://");
		}
	});
});
