import { beforeAll, describe, expect, it } from "vitest";
import { type Keys, open, openApproval, type Seen, seal } from "../../src/gate/envelope.ts";
import { APPROVAL_TIME, CLOCK_SKEW, MAX_AGE } from "../../src/gate/messages.ts";
import { exportPublic, hashOf, newKeyPair, type Signed, sign } from "../../src/gate/sign.ts";

const NOW = 1_800_000_000_000;
const yes: Seen = () => true;
let service: Keys;
let stranger: Keys;

async function newKeys(): Promise<Keys> {
	const pair = await newKeyPair(true);
	return { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
}
beforeAll(async () => {
	service = await newKeys();
	stranger = await newKeys();
});

const ask = {
	type: "ask",
	operationId: "op-1",
	operation: { kind: "file.write", path: "/srv/app/a.txt", content: "hello" },
	policy: { version: 1, rules: [] },
	askedBy: "Claude",
} as const;
const sealed = (seq = 1, serverId = "a") =>
	seal(
		"to-server",
		{ ...ask, policy: { version: 1, rules: [] } },
		{
			serverId,
			seq,
			now: NOW,
			keys: service,
		},
	);
const opened = (message: unknown, changes: Partial<Parameters<typeof open>[2]> = {}) =>
	open("to-server", message, {
		publicKey: service.publicKey,
		serverId: "a",
		now: NOW,
		seen: yes,
		...changes,
	});

/** Every way to change one value somewhere in the body. */
function* oneChange(value: unknown): Generator<unknown> {
	if (typeof value === "string") {
		yield `${value}x`;
		yield value.slice(1);
	} else if (typeof value === "number") yield value + 1;
	else if (Array.isArray(value)) {
		yield [...value, null];
		for (const [i, item] of value.entries())
			for (const other of oneChange(item)) yield value.with(i, other);
	} else if (typeof value === "object" && value) {
		yield { ...value, extra: 1 };
		for (const [key, item] of Object.entries(value)) {
			const { [key as never]: _, ...rest } = value;
			yield rest;
			for (const other of oneChange(item)) yield { ...value, [key]: other };
		}
	}
}

describe("messages", () => {
	it("arrive as they were sent", async () => {
		const result = await opened(await sealed());
		expect(result).toMatchObject({ ok: true, body: { ...ask, v: 1, serverId: "a", seq: 1 } });
	});

	it("are refused after any change to the body or signature, and never count as seen", async () => {
		const message = JSON.parse(await sealed()) as Signed<object>;
		const seen: Seen = () => {
			throw new Error("Asked about a forged message");
		};
		let tried = 0;
		for (const body of oneChange(message.body)) {
			tried++;
			expect(await opened({ ...message, body }, { seen })).toEqual({
				ok: false,
				reason: "The signature is wrong",
			});
		}
		expect(tried).toBeGreaterThan(30);
		const first = message.signature.startsWith("A") ? "B" : "A";
		const signature = first + message.signature.slice(1);
		expect((await opened({ ...message, signature }, { seen })).ok).toBe(false);
	});

	it("are refused from another key, for another server, or going the other way", async () => {
		const message = await sealed();
		expect((await opened(message, { publicKey: stranger.publicKey })).ok).toBe(false);
		expect(await opened(message, { serverId: "b" })).toEqual({
			ok: false,
			reason: "It is for another server",
		});
		const back = await open("to-service", message, {
			publicKey: service.publicKey,
			serverId: "a",
			now: NOW,
			seen: yes,
		});
		expect(back).toEqual({ ok: false, reason: "The signature is wrong" });
	});

	it("hold from half a minute early until they expire", async () => {
		const message = await sealed();
		const at = async (time: number) => (await opened(message, { now: time })).ok;
		expect(await at(NOW - CLOCK_SKEW)).toBe(true);
		expect(await at(NOW - CLOCK_SKEW - 1)).toBe(false);
		expect(await at(NOW + MAX_AGE)).toBe(true);
		expect(await at(NOW + MAX_AGE + 1)).toBe(false);
	});

	it("can't give themselves more time, another version or an unknown type", async () => {
		const { body } = JSON.parse(await sealed()) as Signed<object>;
		for (const [change, reason] of [
			[{ expiresAt: NOW + MAX_AGE + 1 }, "Its times don't fit"],
			[{ expiresAt: NOW }, "Its times don't fit"],
			[{ v: 2 }, "Its version isn't known"],
			[{ type: "run" }, "It isn't a message we know"],
			[{ note: "x" }, "It has fields we don't know"],
			[{ operation: { ...ask.operation, mode: "0777" } }, "It has fields we don't know"],
			[{ operation: { kind: "file.read", path: "/a" } }, "It has fields we don't know"],
			[{ operation: { kind: "shell", command: "id" } }, "It isn't a message we know"],
		] as const) {
			const message = await sign("to-server", { ...body, ...change }, service);
			expect(await opened(message)).toEqual({ ok: false, reason });
		}
	});

	it("are sent with every default written out", async () => {
		const operation = { kind: "file.read", path: "/a" } as never;
		const context = { serverId: "a", seq: 1, now: NOW, keys: service };
		const policy = { version: 1 as const, rules: [] };
		const text = await seal("to-server", { ...ask, policy, operation }, context);
		expect(JSON.parse(text).body.operation).toMatchObject({ offset: 0, length: 65536 });
		expect((await opened(text)).ok).toBe(true);
		const shell = { kind: "shell", command: "id" } as never;
		await expect(
			seal("to-server", { ...ask, policy, operation: shell }, context),
		).rejects.toThrow();
	});

	it("are refused when they came before", async () => {
		expect(await opened(await sealed(), { seen: () => false })).toEqual({
			ok: false,
			reason: "It came before",
		});
	});

	it("can be nonsense without breaking anything", async () => {
		const deep = `${'{"body":'.repeat(50_000)}1${"}".repeat(50_000)}`;
		for (const bad of ["", "{", "null", "[]", '{"body":null}', deep, 4, null, undefined]) {
			expect((await opened(bad)).ok).toBe(false);
		}
		for (const body of [null, 1, "x", []]) {
			expect((await opened(await sign("to-server", body, service))).ok).toBe(false);
		}
	});
});

describe("approvals", () => {
	const expected = async () => ({
		publicKey: stranger.publicKey,
		serverId: "a",
		operationId: "op-1",
		planHash: await hashOf("plan"),
		now: NOW,
	});
	const body = async () => ({
		v: 1,
		operationId: "op-1",
		serverId: "a",
		planHash: await hashOf("plan"),
		issuedAt: NOW,
		expiresAt: NOW + APPROVAL_TIME,
		nonce: "0123456789abcdef",
	});

	it("hold for five minutes and not a second more", async () => {
		const approval = await sign("approval", await body(), stranger);
		const at = async (now: number) =>
			(await openApproval(approval, { ...(await expected()), now })).ok;
		expect(await at(NOW + APPROVAL_TIME)).toBe(true);
		expect(await at(NOW + APPROVAL_TIME + 1000)).toBe(false);
	});

	it("are refused for anything but the plan they were given for", async () => {
		for (const change of [
			{ operationId: "op-2" },
			{ serverId: "b" },
			{ planHash: await hashOf("other") },
			{ expiresAt: NOW + APPROVAL_TIME + 1 },
			{ v: 2 },
			{ note: "unknown" },
		]) {
			const approval = await sign("approval", { ...(await body()), ...change }, stranger);
			expect([change, (await openApproval(approval, await expected())).ok]).toEqual([
				change,
				false,
			]);
		}
		// The service can't make one up with its own key.
		const forged = await sign("approval", await body(), service);
		expect((await openApproval(forged, await expected())).ok).toBe(false);
	});
});
