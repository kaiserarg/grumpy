// Stand-ins for a model file, a llama-server and Hugging Face, for tests of local models.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { Hub } from "../../src/server/hub.ts";
import type { Machine } from "../../src/shared/local.ts";

const u32 = (n: number) => {
	const b = Buffer.alloc(4);
	b.writeUInt32LE(n);
	return b;
};
export const u64 = (n: number | bigint) => {
	const b = Buffer.alloc(8);
	b.writeBigUInt64LE(BigInt(n));
	return b;
};
const text = (value: string) => Buffer.concat([u64(Buffer.byteLength(value)), Buffer.from(value)]);

type Setting = number | string | boolean[] | number[] | string[];
/** A GGUF file with these settings, one word table and `extra` bytes of weights. */
export function gguf(settings: Record<string, Setting>, options: { extra?: number; output?: boolean } = {}) {
	const pair = ([key, value]: [string, Setting]) => {
		if (typeof value === "string") return [text(key), u32(8), text(value)];
		if (typeof value === "number") return [text(key), u32(4), u32(value)];
		const kind = typeof value[0] === "string" ? 8 : typeof value[0] === "boolean" ? 7 : 4;
		const items = value.map((item) =>
			typeof item === "string" ? text(item) : typeof item === "boolean" ? Buffer.from([+item]) : u32(item),
		);
		return [text(key), u32(9), u32(kind), u64(value.length), ...items];
	};
	const names = ["token_embd.weight", "blk.0.attn_q.weight", ...(options.output ? ["output.weight"] : [])];
	const tensors = names.flatMap((name, i) => [text(name), u32(2), u64(8), u64(16), u32(0), u64(i * 512)]);
	const all = Object.entries(settings);
	return Buffer.concat([
		Buffer.from("GGUF"),
		u32(3),
		u64(names.length),
		u64(all.length),
		...all.flatMap(pair),
		...tensors,
		Buffer.alloc(names.length * 512 + (options.extra ?? 0), 7),
	]);
}
export const small = (name = "Tiny", more: Record<string, Setting> = {}) => ({
	"general.architecture": "llama",
	"general.name": name,
	"llama.block_count": 2,
	"llama.context_length": 8192,
	"llama.embedding_length": 64,
	"llama.feed_forward_length": 128,
	"llama.attention.head_count": 4,
	"tokenizer.ggml.tokens": ["a", "b", "c"],
	"tokenizer.chat_template": "{% if tools %}{{ tools }}{% endif %}<think>",
	...more,
});

const gb = 1024 ** 3;
export const roomy = async (): Promise<Machine> => ({
	ram: 32 * gb,
	free: 28 * gb,
	gpus: [],
	unified: false,
});

/** Speaks /health and /v1/chat/completions. The model file's folder may hold orders: slow-start, die, die-loading, refuse. */
const program = `#!${process.execPath}
const { createServer } = require("node:http");
const { existsSync, appendFileSync, readFileSync, unlinkSync } = require("node:fs");
const { join, dirname } = require("node:path");
if (process.argv.includes("--help")) { console.log("--cache-ram N"); process.exit(0); }
const after = (flag) => process.argv[process.argv.indexOf(flag) + 1];
const key = readFileSync(after("--api-key-file"), "utf8").trim();
const folder = dirname(after("--model"));
const order = (name) => existsSync(join(folder, name));
appendFileSync(join(folder, "starts"), JSON.stringify({ pid: process.pid, args: process.argv.slice(2), env: process.env }) + "\\n");
if (order("refuse")) {
	console.error("0.00.01 E llama_model_load: error loading model: unknown model architecture: 'newthing'");
	process.exit(1);
}
if (order("die-loading")) {
	if (readFileSync(join(folder, "die-loading"), "utf8") === "once") unlinkSync(join(folder, "die-loading"));
	process.kill(process.pid, "SIGSEGV");
	setTimeout(() => {}, 1000);
}
let ready = !order("slow-start");
if (!ready) setTimeout(() => { ready = true; }, 600);
createServer((request, answer) => {
	if (request.url === "/health") return answer.writeHead(ready ? 200 : 503).end("{}");
	if (request.headers.authorization !== "Bearer " + key && !order("open")) return answer.writeHead(401).end();
	if (request.url === "/die") { console.error("0.01.00 E ggml: something broke"); process.exit(3); }
	answer.end(JSON.stringify({ pid: process.pid, build: process.env.BUILD_NAME ?? dirname(process.argv[1]) }));
}).listen(Number(after("--port")), "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;

export function fakeServer(folder: string) {
	mkdirSync(folder, { recursive: true });
	const path = join(folder, "llama-server");
	writeFileSync(path, program);
	chmodSync(path, 0o755);
	return path;
}

/** An engine whose current build is the fake server. */
export function addBuild(hub: Hub, id: string, use = true) {
	const folder = join(hub.home, "builds", id);
	fakeServer(folder);
	hub.db.run(
		`INSERT INTO engines (id, name, recipe, repo, follow, created_at)
		VALUES ('llama', 'llama.cpp', 'llama.cpp', 'https://example.com/x', 'branch:master', '2026') ON CONFLICT DO NOTHING`,
	);
	hub.db.run(
		"INSERT INTO builds (id, engine, sha, label, state, path, created_at) VALUES (?, 'llama', ?, ?, 'ready', ?, '2026')",
		id,
		id,
		id,
		folder,
	);
	if (use) hub.db.run("UPDATE engines SET current_build = ? WHERE id = 'llama'", id);
}

export const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

/** Hugging Face with one repository. `trouble` changes how files are sent; `asked` keeps the ranges asked for. */
export async function fakeHub(files: Record<string, Buffer>) {
	const state = {
		asked: [] as (string | undefined)[],
		trouble: null as null | "cut" | "wrong" | "gone" | "hang",
		headers: [] as string[],
	};
	const server = createServer((request, answer) => {
		const url = new URL(request.url!, "http://x");
		const json = (value: unknown) =>
			answer.setHeader("content-type", "application/json").end(JSON.stringify(value));
		if (url.pathname === "/api/models") {
			return json([
				{
					id: "some/model-GGUF",
					downloads: 5,
					likes: 2,
					gated: false,
					lastModified: null,
					gguf: { architecture: "llama", context_length: 8192 },
				},
				{ id: "../../etc", downloads: 5, likes: 2 },
				{ id: "some/closed", gated: "manual" },
			]);
		}
		if (url.pathname === "/api/models/some/model-GGUF") return json({ sha: "a".repeat(40) });
		if (url.pathname.startsWith("/api/models/some/model-GGUF/tree/")) {
			return json(
				Object.entries(files).map(([path, bytes]) => ({
					type: "file",
					path,
					size: bytes.length,
					lfs: { oid: createHash("sha256").update(bytes).digest("hex"), size: bytes.length },
				})),
			);
		}
		const name = decodeURIComponent(url.pathname.split(`/resolve/${"a".repeat(40)}/`)[1] ?? "");
		let bytes = files[name];
		if (!bytes || state.trouble === "gone") return answer.writeHead(404).end();
		if (state.trouble === "wrong") bytes = Buffer.concat([bytes.subarray(0, -1), Buffer.from([1])]);
		state.asked.push(request.headers.range);
		state.headers.push(JSON.stringify(request.headers));
		const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "");
		const from = Number(range?.[1] ?? 0);
		const part = bytes.subarray(from, range?.[2] ? Number(range[2]) + 1 : undefined);
		answer.writeHead(range ? 206 : 200, {
			"content-length": part.length,
			...(range ? { "content-range": `bytes ${from}-${from + part.length - 1}/${bytes.length}` } : {}),
		});
		const probing = !!range?.[2];
		if (state.trouble === "cut" && !probing) {
			state.trouble = null;
			answer.write(part.subarray(0, Math.floor(part.length / 2)), () =>
				setTimeout(() => answer.destroy(), 30),
			);
		} else if (state.trouble === "hang" && !probing)
			answer.write(part.subarray(0, Math.floor(part.length / 2)));
		else answer.end(part);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const before = process.env.HF_ENDPOINT;
	process.env.HF_ENDPOINT = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	onTestFinished(() => {
		if (before === undefined) delete process.env.HF_ENDPOINT;
		else process.env.HF_ENDPOINT = before;
		server.closeAllConnections();
		server.close();
	});
	return state;
}

export async function until<T>(
	what: () => T | Promise<T>,
	ms = 8000,
): Promise<Exclude<T, false | null | undefined | 0 | "">> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await what();
		if (value) return value as Exclude<T, false | null | undefined | 0 | "">;
		if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}
