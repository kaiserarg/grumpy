import { chmod, chown, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { open, seal } from "../../src/gate/envelope.ts";
import { keyFile, loadKeys, newServerKey, writeOwn } from "../src/keys.ts";
import { newReplay, openReplay } from "../src/replay.ts";

let folder: string;
beforeEach(async () => {
	folder = await mkdtemp(join(tmpdir(), "airlock-replay-"));
	await newReplay(folder);
});

describe("replay", () => {
	it("lets a message through once, also when copies come together or after a restart", async () => {
		await writeOwn(folder, "key.json", (await newServerKey()).text);
		const keys = await loadKeys(folder);
		const now = Date.now();
		const message = await seal(
			"to-server",
			{ type: "denied", operationId: "op" },
			{ serverId: "a", seq: 1, now, keys },
		);
		const first = await openReplay(folder);
		const receive = async (replay: typeof first) =>
			(await open("to-server", message, { ...keys, serverId: "a", now, seen: replay.seen })).ok;
		const copies = await Promise.all([receive(first), receive(first), receive(first)]);
		expect(copies.filter(Boolean)).toHaveLength(1);
		expect(await receive(await openReplay(folder))).toBe(false);
	});

	it("wants higher numbers and new ids, and may skip numbers", async () => {
		const replay = await openReplay(folder);
		expect(await replay.seen({ id: "a", seq: 5 })).toBe(true);
		expect(await replay.seen({ id: "b", seq: 5 })).toBe(false);
		expect(await replay.seen({ id: "c", seq: 4 })).toBe(false);
		expect(await replay.seen({ id: "a", seq: 6 })).toBe(false);
		expect(await replay.seen({ id: "d", seq: 9 })).toBe(true);
		expect((await openReplay(folder)).lastSeq()).toBe(9);
	});

	it("says nothing is new when that can't be saved", async () => {
		const replay = await openReplay(folder);
		await rm(folder, { recursive: true });
		await expect(replay.seen({ id: "a", seq: 1 })).rejects.toThrow();
		await expect(replay.useNonce({ nonce: "n", expiresAt: 10 }, 1)).rejects.toThrow();
		await expect(replay.nextSeq()).rejects.toThrow();
		expect(replay.lastSeq()).toBe(0);
	});

	it("never gives a number twice", async () => {
		const given: number[] = [];
		for (let restart = 0; restart < 3; restart++) {
			const replay = await openReplay(folder);
			given.push(...(await Promise.all(Array.from({ length: 130 }, replay.nextSeq))));
		}
		expect(given).toEqual([...new Set(given)].sort((a, b) => a - b));
		expect(given[0]).toBe(1);
	});

	it("takes an approval once, and not after its time", async () => {
		const approval = { nonce: "n", expiresAt: 1000 };
		const replay = await openReplay(folder);
		expect(await replay.useNonce(approval, 1001)).toBe(false);
		expect(await replay.useNonce(approval, 1000)).toBe(true);
		expect(await replay.useNonce(approval, 1000)).toBe(false);
		expect(await (await openReplay(folder)).useNonce(approval, 900)).toBe(false);
	});

	it("doesn't start from nothing when the record is gone or damaged", async () => {
		await writeFile(join(folder, "replay.json"), "{");
		await expect(openReplay(folder)).rejects.toThrow("Enroll this server again");
		await rm(join(folder, "replay.json"));
		await expect(openReplay(folder)).rejects.toThrow("Enroll this server again");
	});
});

describe("the server's key", () => {
	it.runIf(process.getuid?.() === 0)("belongs to the connector when root made it", async () => {
		await chown(folder, 12345, 12346);
		await writeOwn(folder, "key.json", "{}");
		expect(await stat(keyFile(folder))).toMatchObject({ uid: 12345, gid: 12346 });
	});

	it("is readable by its owner only, and refused otherwise", async () => {
		await expect(loadKeys(folder)).rejects.toThrow("isn't enrolled");
		const key = await newServerKey();
		await writeOwn(folder, "key.json", key.text);
		expect((await stat(keyFile(folder))).mode & 0o777).toBe(0o600);
		expect(await loadKeys(folder)).toMatchObject({ publicKey: key.publicKey });
		expect((await loadKeys(folder)).privateKey.extractable).toBe(false);
		expect(await readFile(keyFile(folder), "utf8")).toContain("privateKey");
		await chmod(keyFile(folder), 0o640);
		await expect(loadKeys(folder)).rejects.toThrow("mode 0600");
	});
});
