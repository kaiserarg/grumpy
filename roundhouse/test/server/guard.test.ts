import { expect, test } from "vitest";
import { signInPath } from "../../src/server/guard.ts";
import { testApp } from "./helpers.ts";

test("nobody gets in without the link, and the link works once", async () => {
	const { hub, server, call } = await testApp();
	expect((await call("/api/models")).status).toBe(200);
	expect((await call("/api/models", { headers: { cookie: "" } })).status).toBe(401);
	expect((await call("/api/models", { headers: { cookie: "roundhouse=guess" } })).status).toBe(401);
	const link = `http://127.0.0.1:4100${signInPath(hub)}`;
	const headers = { host: "127.0.0.1:4100" };
	const cookies = async (url: string) =>
		(await server.request(url, { headers })).headers.getSetCookie().map((one) => one.split("=")[0]);
	expect(await cookies(link)).toEqual(["roundhouse"]);
	for (const none of [link, "http://127.0.0.1:4100/in?t=", "http://127.0.0.1:4100/in"])
		expect(await cookies(none)).toEqual([]);
});

test("other sites can't reach it, by name or from their pages", async () => {
	const { call } = await testApp();
	expect((await call("/api/models", { headers: { host: "evil.example:4100" } })).status).toBe(421);
	expect((await call("/api/models", { headers: { origin: "https://evil.example" } })).status).toBe(403);
	expect((await call("/api/models", { headers: { origin: "http://127.0.0.1:4100" } })).status).toBe(200);
});
