// Shows the map in a browser, on this machine only. It reads and never writes, so no page elsewhere can use it to.

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { stripTypeScriptTypes } from "node:module";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { open } from "../index.ts";
import { projects } from "../ledger.ts";
import type { Crosstie } from "../types.ts";

const file = (name: string) => readFileSync(join(import.meta.dirname, name), "utf8");
const script = (name: string) => () => stripTypeScriptTypes(file(name));
const FILES: Record<string, [string, () => string]> = {
	"/": ["text/html; charset=utf-8", () => file("page.html")],
	"/page.css": ["text/css; charset=utf-8", () => file("page.css")],
	"/page.ts": ["text/javascript; charset=utf-8", script("page.ts")],
	"/layout.ts": ["text/javascript; charset=utf-8", script("layout.ts")],
};
const HEADERS = {
	"content-security-policy":
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
	"x-content-type-options": "nosniff",
	"referrer-policy": "no-referrer",
	"cache-control": "no-store",
};

/** `port` 0 takes any that is free. */
export async function serveMap(port = 0): Promise<{ url: string; close(): Promise<void> }> {
	const opened = new Map<string, Promise<Crosstie>>();
	const memory = (project: string) => {
		if (!projects().some(({ name }) => name === project)) return null;
		let mine = opened.get(project);
		if (!mine) {
			mine = open(null, { project });
			opened.set(project, mine);
		}
		return mine;
	};
	const streams = new Set<ServerResponse>();

	const answer = async (request: IncomingMessage, response: ServerResponse) => {
		const say = (status: number, body: unknown, type = "application/json; charset=utf-8") => {
			response.writeHead(status, { ...HEADERS, "content-type": type });
			response.end(typeof body === "string" ? body : JSON.stringify(body));
		};
		// A name that someone points at 127.0.0.1 would let their page read this one.
		const { port: mine } = server.address() as AddressInfo;
		if (![`127.0.0.1:${mine}`, `localhost:${mine}`].includes(request.headers.host ?? ""))
			return say(403, { error: "Open it at the address that crosstie printed." });
		if (request.method !== "GET") return say(405, { error: "This only shows things." });
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		const page = Object.hasOwn(FILES, url.pathname) ? FILES[url.pathname] : undefined;
		if (page) return say(200, page[1](), page[0]);
		if (url.pathname === "/api/projects")
			return say(
				200,
				projects().map(({ name, pieces }) => ({ name, pieces })),
			);
		const found = memory(url.searchParams.get("project") ?? "");
		if (!found) return say(404, { error: "There is no such project." });
		if (url.pathname === "/api/picture")
			return say(200, await (await found).picture(url.searchParams.get("on") ?? undefined));
		if (url.pathname === "/api/changes") {
			const stop = (await found).watch(() => response.write("data: changed\n\n"));
			response.writeHead(200, { ...HEADERS, "content-type": "text/event-stream" });
			response.write(": hello\n\n");
			streams.add(response);
			response.on("close", () => {
				streams.delete(response);
				stop();
			});
			return;
		}
		say(404, { error: "There is nothing here." });
	};
	const server = createServer((request, response) => {
		answer(request, response).catch((error: Error) => {
			if (!response.headersSent) response.writeHead(400, { ...HEADERS, "content-type": "application/json" });
			response.end(JSON.stringify({ error: error.message }));
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", resolve);
	});
	return {
		url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		async close() {
			for (const stream of streams) stream.end();
			await new Promise((resolve) => server.close(resolve));
			for (const one of opened.values()) (await one).close();
		},
	};
}
