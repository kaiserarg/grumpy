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
	expect((await server.request(link, { headers })).status).toBe(302);
	expect((await server.request(link, { headers })).status).toBe(403);
	expect((await call("/in?t=")).status).toBe(403);
});

test("other sites can't reach it, by name or from their pages", async () => {
	const { call } = await testApp();
	expect((await call("/api/models", { headers: { host: "evil.example:4100" } })).status).toBe(421);
	expect((await call("/api/models", { headers: { origin: "https://evil.example" } })).status).toBe(403);
	expect((await call("/api/models", { headers: { origin: "http://127.0.0.1:4100" } })).status).toBe(200);
});
