import { createServer, type RequestListener } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { described, listed, readableLog } from "../src/containers.ts";
import { dockerAt, type InspectedContainer, unframe } from "../src/docker.ts";
import { Refusal } from "../src/executor.ts";
import { executors, runnerFor } from "../src/registry.ts";
import { testContext } from "./fakes.ts";

const frame = (text: string, stream = 1) => {
	const bytes = Buffer.from(text);
	const header = Buffer.alloc(8);
	header[0] = stream;
	header.writeUInt32BE(bytes.length, 4);
	return Buffer.concat([header, bytes]);
};

const container = (extra: Partial<InspectedContainer> = {}): InspectedContainer => ({
	Id: "3f".repeat(32),
	Name: "/web",
	Image: "sha256:1",
	State: { Status: "running", Running: true },
	Config: { Image: "web:1" },
	...extra,
});

let close = () => {};
afterEach(() => close());
/** Something that answers like Docker, on a socket of its own. `calls` is what it was asked. */
async function fakeDocker(inspected: InspectedContainer | null, answer?: RequestListener) {
	const { settings, context } = await testContext();
	settings.dockerSocket = join(settings.stateFolder, "docker.sock");
	const calls: string[] = [];
	const server = createServer((request, response) => {
		if (request.url === "/_ping") return response.setHeader("api-version", "1.44").end();
		calls.push(`${request.method} ${request.url}`);
		if (answer && !request.url?.endsWith("/json")) return answer(request, response);
		if (request.url?.endsWith("/json") && inspected) return response.end(JSON.stringify(inspected));
		return response.writeHead(404).end('{"message":"no"}');
	});
	await new Promise<void>((resolve) => server.listen(settings.dockerSocket as string, resolve));
	close = () => {
		server.closeAllConnections();
		server.close();
	};
	return { context, calls, runner: runnerFor(executors) };
}

test("frames come apart however they are cut into chunks", () => {
	const all = Buffer.concat([frame("one\n"), frame("", 2), frame("twé\n", 2), frame("three")]);
	for (let size = 1; size <= all.length; size++) {
		const parts: Buffer[] = [];
		const take = unframe((part) => parts.push(Buffer.from(part)));
		for (let at = 0; at < all.length; at += size) take(all.subarray(at, at + size));
		expect(Buffer.concat(parts).toString()).toBe("one\ntwé\nthree");
	}
	expect(() => unframe(() => {})(Buffer.from("GET /orders 200"))).toThrow(/form/);
});

describe("logs", () => {
	test("a long one is cut between lines, and a secret across the cut stays hidden", () => {
		const key = `AK${"IA"}QWERTY7ZXCVB2NMK`;
		const line = "x".repeat(99);
		const log = readableLog(Buffer.from(`${line}\n`.repeat(3000)), true);
		expect(log.truncated).toBe(true);
		expect(log.text.length).toBeLessThanOrEqual(256 * 1024);
		expect(log.text.startsWith(`${line}\n`)).toBe(true);
		// One endless line, with the cut in the middle of the key.
		const long = `${" ".repeat(9000)}${key}${" ".repeat(256 * 1024 - 10)}`;
		const shown = readableLog(Buffer.from(long), true);
		expect(shown.text.trim()).toBe("[hidden: looks like an AWS key]");
	});
	test("colors and control characters are gone, also inside a secret", () => {
		const log = readableLog(
			Buffer.from("\u001b[31mPASS\u001b[0mWORD=hunter2\r\n\u0007a\tb\n"),
			false,
		);
		expect(log).toEqual({
			text: "PASSWORD=[hidden: looks like a password]\na\tb\n",
			hidden: 1,
			truncated: false,
		});
	});
	test("only the end of a huge one is kept", async () => {
		const { context } = await fakeDocker(container(), (_request, response) => {
			for (let i = 0; i < 400; i++) response.write(frame(`${i} ${"y".repeat(9995)}\n`));
			response.end(frame("last\n"));
		});
		const docker = dockerAt(context.settings.dockerSocket, context.signal);
		const { bytes, cut } = await docker.logs(container(), 5, 50_000);
		expect(cut).toBe(true);
		expect(bytes.length).toBe(50_000);
		expect(bytes.toString().endsWith("y\nlast\n")).toBe(true);
	});
});

test("inspecting never returns environment values, and hides secrets elsewhere", () => {
	const { text, hidden } = described(
		container({
			Path: "/usr/bin/app",
			Args: ["--token", "planted-1", "--port", "80"],
			Config: {
				Image: "web:1",
				Env: ["API_KEY=planted-2", "COLOR=planted-3", "ODD=a=planted-4", "TWO=x\nplanted-5"],
				Labels: { "app.secret": "planted-6", team: "shop" },
				Healthcheck: { Test: ["CMD", "mysqladmin", "-pplanted-7", "ping"] },
			},
		}),
	);
	expect(text).not.toContain("planted");
	expect(hidden).toBe(3);
	expect(JSON.parse(text)).toMatchObject({
		name: "web",
		environmentNames: ["API_KEY", "COLOR", "ODD", "TWO"],
		command: ["/usr/bin/app", "--token", "[hidden: looks like a password]", "--port", "80"],
	});
	expect(text).toContain("team=shop");
});

test("a list shows each container's own name", () => {
	expect(
		listed([
			{ Names: ["/web/db", "/db"], Image: "pg", State: "running", Status: "Up", Ports: [] },
			{
				Names: ["/app"],
				Ports: [{ IP: "::", PrivatePort: 80, PublicPort: 8080, Type: "tcp" }],
				Labels: { "com.docker.compose.project": "shop" },
			},
		]),
	).toEqual([
		["app", "", "", "", "[::]:8080->80/tcp", "shop"],
		["db", "pg", "running", "Up", "", null],
	]);
});

describe("refusals", () => {
	const stop = { kind: "container.stop", container: "web" } as const;
	test("an id, or the start of one, because rules go by name", async () => {
		const { runner, context, calls } = await fakeDocker(container());
		for (const id of ["3f", "3f".repeat(32)])
			for (const kind of ["container.inspect", "container.logs"] as const)
				await expect(runner.look({ kind, container: id, lines: 1 }, context)).rejects.toThrow(
					/name, web/,
				);
		await expect(runner.plan({ kind: "container.stop", container: "3f" }, context)).rejects.toThrow(
			Refusal,
		);
		expect(calls.every((call) => call.startsWith("GET ") && call.endsWith("/json"))).toBe(true);
	});
	test.each([
		["there is none", null, /no container/],
		["it is stopped", container({ State: { Status: "exited" } }), /already stopped/],
		[
			"it is paused",
			container({ State: { Running: true, Paused: true, Status: "paused" } }),
			/paused/,
		],
		["stopping deletes it", container({ HostConfig: { AutoRemove: true } }), /deleted/],
	])("when %s", async (_name, inspected, reason) => {
		const { runner, context } = await fakeDocker(inspected);
		await expect(runner.plan(stop, context)).rejects.toThrow(reason);
	});
	test("without Docker", async () => {
		const { context } = await testContext();
		const runner = runnerFor(executors);
		await expect(runner.look({ kind: "container.list" }, context)).rejects.toThrow(/set up/);
		context.settings.dockerSocket = "/nowhere/docker.sock";
		await expect(runner.look({ kind: "container.list" }, context)).rejects.toThrow(/ENOENT/);
	});
	test("a container that takes too long to stop is not called unchanged", async () => {
		const { runner, context } = await fakeDocker(container(), () => {});
		const plan = (await runner.plan(stop, context)) as never;
		await expect(
			runner.run(stop, plan, { ...context, signal: AbortSignal.timeout(500) }),
		).rejects.toThrow(/may still do it/);
	});
	test("when the restore point can't be saved, nothing is stopped", async () => {
		const { runner, context, calls } = await fakeDocker(container());
		const plan = (await runner.plan(stop, context)) as never;
		context.restorePoints.save = () => Promise.reject(new Error("The disk is full"));
		await expect(runner.run(stop, plan, context)).rejects.toThrow(/full/);
		expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
	});
});
