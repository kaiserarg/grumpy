import { describe, expect, it } from "vitest";
import { canonical, type Json } from "../../src/gate/canonical.ts";
import { exportPublic, hashOf, keyId, newKeyPair, sign, verify } from "../../src/gate/sign.ts";

const signer = async () => {
	const pair = await newKeyPair(true);
	return { ...pair, publicKey: await exportPublic(pair.publicKey) };
};

describe("two different things never look the same when signed", () => {
	it("keeps types, nesting and odd keys apart", async () => {
		const values: Json[] = [
			{},
			[],
			null,
			"null",
			"",
			0,
			"0",
			false,
			"false",
			[[]],
			[null],
			{ a: null },
			{ a: "null" },
			{ "a:null": 1 },
			{ a: [1, 2] },
			{ a: "[1,2]" },
			["a", "b"],
			['a","b'],
			{ a: 1, b: 2 },
			{ 'a":1,"b': 2 },
			JSON.parse('{"__proto__":{"a":1}}'),
			JSON.parse('{"__proto__":{"a":2}}'),
			{ constructor: 1 },
			// The same letter written in two ways, and a letter with an invisible one beside it.
			"\u00e9",
			"e\u0301",
			"a\u200bb",
			"ab",
		];
		const texts = values.map(canonical);
		expect(new Set(texts).size).toBe(texts.length);
		const hashes = await Promise.all(values.map(hashOf));
		expect(new Set(hashes).size).toBe(values.length);
	});

	it("survives a trip through JSON unchanged", () => {
		const value = JSON.parse(
			'{"b":[1,{"z":"\\u2028","10":1,"9":2}],"__proto__":"x","a":"\\ud83d\\ude00"}',
		);
		expect(canonical(JSON.parse(canonical(value)))).toBe(canonical(value));
	});
});

describe("a signature that doesn't fit is refused, never an error", () => {
	it("takes no rubbish as key, signature or body", async () => {
		const keys = await signer();
		const message = await sign("approval", { a: 1 }, keys);
		for (const signature of ["", "AAAA", "%%%", "A".repeat(86), message.signature.slice(0, -4)]) {
			expect(await verify("approval", { ...message, signature }, keys.publicKey)).toBe(false);
		}
		for (const key of ["", "%%%", "A".repeat(87), keys.publicKey.slice(1)]) {
			expect(await verify("approval", message, key)).toBe(false);
		}
		let deep: Json = 1;
		for (let i = 0; i < 200_000; i++) deep = [deep];
		expect(await verify("approval", { ...message, body: deep }, keys.publicKey)).toBe(false);
		expect(await verify("approval", { ...message, body: { a: 0.5 } }, keys.publicKey)).toBe(false);
	});

	it("doesn't believe the key's name in the message", async () => {
		const [owner, attacker] = [await signer(), await signer()];
		const forged = await sign("approval", { a: 1 }, attacker);
		forged.key = await keyId(owner.publicKey);
		expect(await verify("approval", forged, owner.publicKey)).toBe(false);
	});

	it("notices a new field beside the signed ones", async () => {
		const keys = await signer();
		const message = await sign("approval", { a: 1 }, keys);
		expect(await verify("approval", { ...message, body: { a: 1, b: 2 } }, keys.publicKey)).toBe(
			false,
		);
	});
});
