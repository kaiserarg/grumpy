import { describe, expect, it } from "vitest";
import { folders } from "../src/local.ts";
import { addDatabase, addressOf, dockerOn } from "../src/setup.ts";
import { testContext } from "./fakes.ts";

describe("a database's address", () => {
	it("takes any password as it is", () => {
		for (const password of ["p@ss/w:rd?#%41", " space ", "é'\"\\"]) {
			const url = new URL(addressOf("127.0.0.1:5432/shop", "airlock_read", password));
			expect(decodeURIComponent(url.password)).toBe(password);
			expect([url.host, url.pathname]).toEqual(["127.0.0.1:5432", "/shop"]);
		}
	});
	it("keeps options, and takes a whole address without a password", () => {
		expect(addressOf("postgresql://db.internal/shop?sslmode=require", "a", "b")).toBe(
			"postgres://a:b@db.internal/shop?sslmode=require",
		);
	});
	it.each(["", "shop", "127.0.0.1:5432", "127.0.0.1:5432/", "a:b@127.0.0.1/shop", "x:y:z/shop"])(
		"refuses %j",
		(place) => {
			expect(() => addressOf(place, "a", "b")).toThrow(/Give the place as/);
		},
	);
});

it("saves nothing that doesn't work, and never repeats a password", async () => {
	const { settings } = await testContext();
	// Saving here would fail in another way, because these folders don't exist.
	const at = folders({ AIRLOCK_CONFIG: "/nowhere/etc", AIRLOCK_STATE: "/nowhere/state" });
	const said: string[] = [];
	const say = (...lines: string[]) => void said.push(...lines);
	const ask = async (_question: string, { usual = "", hidden = false } = {}) =>
		hidden ? "planted-password" : usual.replace("5432", "1");
	const failure = await addDatabase("shop", { at, settings, say, ask }).catch(
		(error: Error) => error.message,
	);
	expect(failure).toMatch(/nothing was saved.*readUrl doesn't work.*writeUrl doesn't work/s);
	expect(failure + said.join()).not.toContain("planted-password");
	await expect(addDatabase("My Shop", { at, settings, say, ask })).rejects.toThrow(/small letters/);
	await expect(dockerOn("/nowhere/docker.sock", { at, settings, say })).rejects.toThrow(/ENOENT/);
});
