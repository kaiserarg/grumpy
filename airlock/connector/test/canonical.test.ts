import { describe, expect, it } from "vitest";
import { canonical } from "../../src/gate/canonical.ts";
import { exportPublic, hashOf, newKeyPair, sign, verify } from "../../src/gate/sign.ts";

describe("canonical", () => {
	it("gives the same text whatever order the fields came in", () => {
		expect(canonical({ b: 1, a: [true, null, "é"], c: undefined })).toBe(
			'{"a":[true,null,"é"],"b":1}',
		);
		expect(canonical({ b: 1, a: 2 })).toBe(canonical({ a: 2, b: 1 }));
	});
	it("refuses what can't be written exactly", () => {
		for (const bad of [0.5, -0, Number.NaN, 2 ** 53, "\ud800"]) {
			expect(() => canonical(bad)).toThrow(TypeError);
		}
	});
});

describe("signatures", () => {
	it("hold for exactly the signed body and purpose", async () => {
		const pair = await newKeyPair(true);
		const publicKey = await exportPublic(pair.publicKey);
		const message = await sign("approval", { a: 1, b: "x" }, { ...pair, publicKey });
		expect(await verify("approval", message, publicKey)).toBe(true);
		expect(await verify("to-server", message, publicKey)).toBe(false);
		expect(await verify("approval", { ...message, body: { a: 2, b: "x" } }, publicKey)).toBe(false);
		const other = await exportPublic((await newKeyPair(true)).publicKey);
		expect(await verify("approval", message, other)).toBe(false);
	});
	it("hashes are stable, so old plans stay comparable", async () => {
		expect(await hashOf({ a: 1 })).toBe(
			"015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862",
		);
	});
});
