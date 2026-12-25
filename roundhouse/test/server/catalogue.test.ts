// The engines the hub knows, run as stand-ins: the real recipes, with a small program in place of what they download.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { idle, requestBuild, requestRelease, requestTrial } from "../../src/server/engines/build.ts";
import { buildFor, engines } from "../../src/server/engines/builds.ts";
import { recipes } from "../../src/server/engines/catalogue.ts";
import { cards, type Facts, facts } from "../../src/server/engines/facts.ts";
import { addEngine } from "../../src/server/engines/follow.ts";
import { localFiles } from "../../src/server/engines/index.ts";
import type { Recipe, Want } from "../../src/server/engines/recipe.ts";
import { github } from "../../src/server/engines/release.ts";
import type { Hub } from "../../src/server/hub.ts";
import { NewEngine } from "../../src/shared/engine.ts";
import { fakeUpstream } from "./engine-kit.ts";
import { testHub } from "./helpers.ts";
import { addBuild, alive, gguf, roomy, small, until } from "./local.ts";

vi.setConfig({ testTimeout: 60_000 });

const linux: Facts = {
	platform: "linux",
	arch: "x64",
	macos: null,
	chip: null,
	glibc: "2.39",
	avx2: true,
	nvidia: [],
	amd: false,
};
const card = (said: string): Facts => ({ ...linux, nvidia: cards(said) });
const mac: Facts = {
	...linux,
	platform: "darwin",
	arch: "arm64",
	macos: "26.5",
	chip: "Apple M4 Pro",
	glibc: null,
	avx2: null,
};
const machines: [string, Facts, string[]][] = [
	["Linux, processor only", linux, ["llama.cpp", "ik_llama.cpp", "koboldcpp"]],
	["Linux on arm64", { ...linux, arch: "arm64", avx2: null }, ["llama.cpp", "ik_llama.cpp"]],
	[
		"Linux, RTX 3090",
		card("NVIDIA GeForce RTX 3090, 8.6, 580.95.05"),
		["llama.cpp", "ik_llama.cpp", "koboldcpp", "vllm", "strata"],
	],
	[
		"Linux, RTX 5090",
		card("NVIDIA GeForce RTX 5090, 12.0, 590.10"),
		["llama.cpp", "ik_llama.cpp", "koboldcpp", "vllm", "basalt", "strata"],
	],
	[
		"Linux, GTX 1080 Ti",
		card("NVIDIA GeForce GTX 1080 Ti, 6.1, 580.95.05"),
		["llama.cpp", "ik_llama.cpp", "koboldcpp", "strata"],
	],
	["Linux, AMD", { ...linux, amd: true }, ["llama.cpp", "ik_llama.cpp", "koboldcpp", "strata"]],
	["Mac, M4", mac, ["llama.cpp", "ik_llama.cpp", "koboldcpp", "splash", "strata"]],
	["Mac, M1", { ...mac, chip: "Apple M1" }, ["llama.cpp", "ik_llama.cpp", "koboldcpp", "strata"]],
	["Mac, Intel", { ...mac, arch: "x64", chip: "Intel(R) Core(TM) i7" }, ["llama.cpp", "ik_llama.cpp"]],
	["Windows", { ...linux, platform: "win32", glibc: null }, []],
];
test.each(machines)("what runs on this machine: %s", (_, on, able) => {
	const all = [...recipes.values()].map((recipe) => ({ id: recipe.id, ...recipe.suits(on) }));
	expect(all.filter((one) => one.ok).map((one) => one.id)).toEqual(able);
	for (const one of all) if (!one.ok) expect(one.note).toMatch(/^(Needs|The hub can't) .+[^.]$/);
});

test("what doesn't run says what is missing", () => {
	const why = (id: string, on: Facts) => recipes.get(id)!.suits(on).note;
	expect(why("splash", linux)).toBe("Needs an Apple silicon Mac");
	expect(why("splash", { ...mac, chip: "Apple M2" })).toBe("Needs an Apple M3 or newer");
	expect(why("splash", { ...mac, macos: "26.3.1" })).toContain("macOS 26.4");
	expect(why("basalt", card("NVIDIA GeForce RTX 3090, 8.6, 580.1"))).toBe(
		"Needs an NVIDIA card of the RTX 50 series, and this machine has a NVIDIA GeForce RTX 3090",
	);
	expect(why("basalt", card("NVIDIA GeForce RTX 5090, 12.0, 570.1"))).toContain("driver 580");
	expect(why("basalt", { ...card("RTX 5090, 12.0, 580.1"), glibc: "2.35" })).toContain("glibc 2.38");
	expect(why("ik_llama.cpp", { ...linux, avx2: false })).toContain("AVX2");
	// An AMD card may be too old, and the hub can't see that. It says so instead of promising.
	expect(why("strata", { ...linux, amd: true })).toContain("can't tell");
	expect(cards("[N/A], [N/A], [N/A]\n\ngarbage")).toEqual([]);
});

test("only llama.cpp is said to have been run, and every engine says where it is from", () => {
	const all = [...recipes.values()];
	expect(all[0]!.id).toBe("llama.cpp");
	expect(all.filter((one) => one.tried).map((one) => one.id)).toEqual(["llama.cpp"]);
	for (const recipe of all) {
		expect(NewEngine.safeParse({ ...recipe, recipe: recipe.id, runsItsCode: true }).success).toBe(true);
		expect(recipe.repo).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+$/);
	}
});

const want: Want = {
	path: "/b/bin",
	model: "/m/model",
	port: 4001,
	key: "the-secret-key",
	keyFile: "/run/4001.key",
	socket: "/private/engine.sock",
	context: 8192,
	alias: "mine",
	facts: linux,
};
test("no engine gets its key as an argument, and each listens here only", () => {
	for (const recipe of recipes.values()) {
		if (!recipe.start) continue;
		const { args } = recipe.start(want);
		expect(args.join(" ")).not.toContain(want.key);
		expect(args).toContain(want.model);
		const at = recipe.socket ? args.indexOf("--uds") : args.indexOf("--host");
		expect(args[at + 1]).toBe(recipe.socket ? want.socket : "127.0.0.1");
	}
	const kobold = recipes.get("koboldcpp")!.start!;
	expect(kobold(want).args).not.toContain("--usecuda");
	expect(kobold({ ...want, facts: card("RTX 3090, 8.6, 580.1") }).args).toContain("--usecuda");
	expect(kobold({ ...want, facts: { ...linux, amd: true } }).args).toContain("--usevulkan");
	expect(kobold({ ...want, context: 1_000_000 }).args).toContain("524288");
});

test("only the file meant for this engine and machine is taken", () => {
	const takes = (id: string, name: string) => recipes.get(id)!.release.test(name);
	expect(takes("vllm", "vllm-0.36.0-cp311-abi3-manylinux_2_28_x86_64.whl")).toBe(true);
	expect(takes("vllm", "vllm-0.36.0+cpu-cp311-abi3-manylinux_2_39_x86_64.whl")).toBe(false);
	expect(takes("koboldcpp", "koboldcpp-linux-x64")).toBe(true);
	expect(takes("koboldcpp", "koboldcpp-linux-x64-nocuda")).toBe(false);
	expect(takes("strata", "strata-control-0.1.95-linux-x86_64.tar.gz")).toBe(true);
	expect(takes("splash", "splash-1.9.2-arm64-macos26.tar.gz")).toBe(true);
	expect(takes("basalt", "basalt-v0.11.0-linux-x64.tar.gz")).toBe(true);
	for (const recipe of recipes.values())
		for (const name of ["../x.tar.gz", "/etc/passwd", "a b.whl", "-rf", "vllm-1.0.0-cp311/../../x.whl"])
			expect(recipe.release.test(name)).toBe(false);
});

/** Speaks as each engine does, as far as the hub needs. Starts a child, as most of them do. */
const engine = `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const note = (more) => appendFileSync(join(__dirname, "notes"), JSON.stringify({ args, env: process.env, ...more }) + "\\n");
if (args.includes("--version")) { console.log("1.0"); process.exit(0); }
if (["update", "download-kernels"].includes(args[0])) { note(); process.exit(0); }
const after = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
const { env } = process;
const file = after("--api-key-file");
const key = env.KCPP_PASSWORD ?? env.SPLASH_API_KEY ?? env.STRATA_API_KEY ?? (file && readFileSync(file, "utf8").trim());
const child = require("node:child_process").spawn("sleep", ["300"], { stdio: "inherit" });
note({ pid: process.pid, child: child.pid });
const sane = (text) => text.includes("2 + 2") ? "4" : text.includes("France") ? "Paris" : text.split("exactly: ")[1] ?? "ok";
require("node:http").createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	const send = (status, value) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
	if (["/health", "/ready", "/api/extra/version"].includes(request.url)) return send(200, {});
	if (key && !__OPEN__ && request.headers.authorization !== "Bearer " + key) return send(401, {});
	const { model, messages, max_tokens } = JSON.parse(body);
	send(200, { model, sawKey: request.headers.authorization ?? null,
		choices: [{ message: { content: sane(messages.at(-1).content) } }],
		usage: { prompt_tokens: 400, completion_tokens: max_tokens } });
}).listen(after("--uds") ?? Number(after("--port")), ...(after("--uds") ? [] : ["127.0.0.1"]));
process.on("SIGTERM", () => process.exit(0));
`;
/** Does what the hub asks of uv: makes the environment, and puts the "package" in it. */
const uv = `#!${process.execPath}
const { appendFileSync, chmodSync, copyFileSync, mkdirSync } = require("node:fs");
const { dirname, join } = require("node:path");
const args = process.argv.slice(2);
appendFileSync(join(__dirname, "asked"), JSON.stringify(args) + "\\n");
if (args[0] === "venv") mkdirSync(join(args.at(-1), "bin"), { recursive: true });
if (args[0] === "pip") {
	const to = join(dirname(args[args.indexOf("--python") + 1]), "vllm");
	copyFileSync(args.at(-1), to);
	chmodSync(to, 0o755);
}
`;

const files: Record<string, { asset: string; tag: string }> = {
	koboldcpp: { asset: "koboldcpp-linux-x64", tag: "v1.127.1" },
	vllm: { asset: "vllm-0.36.0-cp311-abi3-manylinux_2_28_x86_64.whl", tag: "v0.36.0" },
	splash: { asset: "splash-1.9.2-arm64-macos26.tar.gz", tag: "1.9.2" },
	basalt: { asset: "basalt-v0.11.0-linux-x64.tar.gz", tag: "v0.11.0" },
	strata: { asset: "strata-control-0.1.95-linux-x86_64.tar.gz", tag: "v0.2.43" },
};

/** The real recipe, with its release from a server here, for a machine that has all it needs. */
async function stage(id: string, options: { open?: boolean; digest?: string; asset?: string } = {}) {
	const { hub } = testHub();
	localFiles(hub, { machine: roomy });
	const real = recipes.get(id)!;
	const { tag, asset } = { ...files[id]!, ...(options.asset && { asset: options.asset }) };
	const folder = mkdtempSync(join(tmpdir(), "stage-"));
	const program = engine.replace("__OPEN__", String(!!options.open));
	let file = Buffer.from(program);
	if (!real.releaseIs) {
		const server = join(folder, "top", real.server);
		mkdirSync(dirname(server), { recursive: true });
		writeFileSync(server, program, { mode: 0o755 });
		execFileSync("tar", ["-czf", "file.tar.gz", "top"], { cwd: folder });
		file = readFileSync(join(folder, "file.tar.gz"));
	}
	const tools = join(folder, "tools");
	mkdirSync(tools);
	writeFileSync(join(tools, "uv"), uv, { mode: 0o755 });
	vi.stubEnv("PATH", `${tools}${delimiter}${process.env.PATH}`);
	vi.stubEnv("ANTHROPIC_API_KEY", "not-for-engines");
	const upstream = fakeUpstream();
	upstream.commit("First", {}, tag);
	const digest = options.digest ?? createHash("sha256").update(file).digest("hex");
	const server = createServer((request, response) => {
		if (request.url === "/file") return void response.end(file);
		const one = { name: asset, size: file.length, digest: `sha256:${digest}` };
		const assets = [{ ...one, browser_download_url: `${github.api}/file` }];
		response.setHeader("content-type", "application/json");
		response.end(JSON.stringify([{ tag_name: tag, draft: false, assets }]));
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const before = { ...github };
	Object.assign(github, {
		api: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		web: `file://${dirname(dirname(upstream.folder)).replace(/\/$/, "")}`,
	});
	const recipe: Recipe = {
		...real,
		repo: upstream.repo,
		suits: () => ({ ok: true, note: null }),
		roomBytes: () => 1,
		releases: () => [files[id]!.asset.replace(/^(vllm-[\d.]+|[a-z]+-(control-)?v?[\d.]+)(?=-)/, "")],
		machine: async () => ({ ...(await real.machine()), tools: [] }),
	};
	recipes.set(id, recipe);
	onTestFinished(() => {
		recipes.set(id, real);
		Object.assign(github, before);
		server.close();
		vi.unstubAllEnvs();
		rmSync(folder, { recursive: true, force: true });
	});
	const added = await addEngine(
		hub,
		NewEngine.parse({ recipe: id, runsItsCode: true, repo: undefined, follow: undefined }),
	);
	const get = async () => {
		const build = await requestRelease(hub, added);
		await idle(hub);
		return engines(hub)[0]!.builds.find((one) => one.id === build)!;
	};
	const asked = () => lines(join(tools, "asked")) as unknown as string[][];
	return { hub, id: added, get, asked };
}
type Note = { args: string[]; env: Record<string, string>; pid?: number; child?: number };
const lines = (path: string): Note[] =>
	existsSync(path)
		? readFileSync(path, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line))
		: [];

const u32 = (value: number) => {
	const bytes = Buffer.alloc(4);
	bytes.writeUInt32LE(value);
	return bytes;
};
/** The head of a .basalt file with this description. */
function pack(kv: object, part = 0) {
	const meta = Buffer.from(JSON.stringify({ gguf_kv: kv }));
	const head = Buffer.alloc(64);
	Buffer.concat([Buffer.from("BASALTMF"), u32(3), u32(1)]).copy(head);
	head[24] = part;
	const entry = Buffer.alloc(128);
	entry.write("meta");
	entry.writeBigUInt64LE(192n, 64);
	entry.writeBigUInt64LE(BigInt(meta.length), 72);
	return Buffer.concat([head, entry, meta]);
}
const config = {
	model_type: "qwen3",
	num_hidden_layers: 2,
	hidden_size: 64,
	intermediate_size: 128,
	num_attention_heads: 4,
	num_key_value_heads: 2,
	max_position_embeddings: 8192,
};
/** A model in the format, and its path. */
function modelOf(hub: Hub, format: string, name = "tiny") {
	const at = join(hub.home, "mine");
	mkdirSync(at, { recursive: true });
	const put = (file: string, bytes: string | Buffer) => {
		writeFileSync(join(at, file), bytes);
		return join(at, file);
	};
	if (format === "gguf") return put(`${name}.gguf`, gguf(small()));
	if (format === "basalt") return put(`${name}.basalt`, pack(small()));
	if (format === "strata")
		return put(
			`strata-${name}.json`,
			JSON.stringify({ exe: "component:strata-engine", args: ["--max-context", "8192"] }),
		);
	mkdirSync(join(at, name));
	put(join(name, "model.safetensors"), "weights");
	put(
		join(name, "config.json"),
		JSON.stringify(format === "mlx" ? { ...config, quantization: { bits: 4 } } : config),
	);
	return join(at, name);
}

test.each([
	["koboldcpp", "gguf"],
	["vllm", "safetensors"],
	["splash", "mlx"],
	["basalt", "basalt"],
	["strata", "strata"],
])("%s: got, started for a model, answers with the key only, and stopped whole", async (name, format) => {
	const { hub, id, get, asked } = await stage(name);
	const made = await get();
	expect(made).toMatchObject({ state: "ready", origin: "release", error: null });
	expect(engines(hub)[0]!.current).toBe(made.id);
	const build = buildFor(hub, id)!;
	const uvs = asked().map((args) => args.join(" ").replaceAll(build.path, "BUILD"));
	expect(uvs).toEqual(
		{
			vllm: [
				"venv --python 3.12 BUILD/.venv",
				`pip install --python BUILD/.venv/bin/python --torch-backend=cu130 BUILD/${files.vllm!.asset}`,
			],
			basalt: ["sync --locked"],
		}[name] ?? [],
	);

	const local = localFiles(hub);
	const file = await local.own(modelOf(hub, format));
	expect(await local.one(file)).toMatchObject({ format, state: "ready", maxContext: 8192 });
	const loan = await local.runner.borrow(file, AbortSignal.timeout(20_000));
	const chat = (key?: string) =>
		fetch(`${loan.url}/v1/chat/completions`, {
			method: "POST",
			headers: { "content-type": "application/json", ...(key && { authorization: `Bearer ${key}` }) },
			body: JSON.stringify({ messages: [{ role: "user", content: "What is 2 + 2?" }] }),
		});
	expect((await chat()).status).toBe(401);
	expect((await chat("wrong")).status).toBe(401);
	const answer = (await (await chat(loan.key)).json()) as { choices: object[]; sawKey: string | null };
	expect(answer.choices).toEqual([{ message: { content: "4" } }]);
	if (name === "splash") expect(loan.model).toBe(`local/${file}`);
	loan.release();

	const notes = lines(join(dirname(build.server), "notes"));
	const { pid, child, env, args } = notes.find((one) => one.pid)!;
	expect(args.join(" ")).not.toContain(loan.key);
	expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
	expect(alive(child!)).toBe(true);
	await local.runner.stop(file);
	await until(() => !alive(pid!) && !alive(child!), 5000);
	if (name === "vllm") {
		// Our gate asks for the key, so the engine has no need to know it, and its door is gone with it.
		expect(answer.sawKey).toBeNull();
		expect(existsSync(dirname(args[args.indexOf("--uds") + 1]!))).toBe(false);
	}

	// A trial works with an engine that doesn't say its own speed.
	await local.change(file, { engine: id });
	requestTrial(hub, made.id);
	await idle(hub);
	const { trial } = engines(hub)[0]!.builds[0]!;
	expect(trial).toMatchObject({ verdict: "alone", next: { right: 3 } });
});

test("an engine whose first process dies takes the rest with it", async () => {
	const { hub, id, get } = await stage("koboldcpp");
	await get();
	const local = localFiles(hub);
	const file = await local.own(modelOf(hub, "gguf"));
	(await local.runner.borrow(file, AbortSignal.timeout(20_000))).release();
	const { pid, child } = lines(join(buildFor(hub, id)!.path, "notes"))[0]!;
	process.kill(pid!, "SIGKILL");
	await until(() => !alive(child!), 5000);
	await hub.close();
	Object.assign(hub, { close: async () => {} });
});

test("an engine that answers without the key is stopped", async () => {
	const { hub, id, get } = await stage("koboldcpp", { open: true });
	await get();
	const local = localFiles(hub);
	const file = await local.own(modelOf(hub, "gguf"));
	await expect(local.runner.borrow(file, AbortSignal.timeout(20_000))).rejects.toThrow("without a key");
	const [{ child } = {}] = lines(join(buildFor(hub, id)!.path, "notes"));
	await until(() => !alive(child!), 5000);
});

test.each(["koboldcpp", "vllm", "basalt"])("%s: a changed download is never run", async (name) => {
	const { hub, id, get, asked } = await stage(name, { digest: "0".repeat(64) });
	expect(await get()).toMatchObject({
		state: "failed",
		error: expect.stringContaining("doesn't match the checksum"),
	});
	expect(asked()).toEqual([]);
	expect(buildFor(hub, id)).toBeUndefined();
});

test("a release file with a hostile name isn't taken", async () => {
	const { get } = await stage("vllm", {
		asset: "vllm-0.36.0/../../../x-cp311-abi3-manylinux_2_28_x86_64.whl",
	});
	await expect(get()).rejects.toThrow("no ready-made release");
});

test("an engine that needs more, or another machine, isn't started on", async () => {
	const { hub, id } = await stage("basalt");
	const recipe = recipes.get("basalt")!;
	const machine = await recipe.machine();
	const tool = { name: "uv", found: false, why: "", get: "https://example.com" };
	recipes.set("basalt", { ...recipe, machine: async () => ({ ...machine, tools: [tool] }) });
	await expect(requestBuild(hub, id)).rejects.toThrow("uv (https://example.com)");
	recipes.set("basalt", { ...recipe, suits: () => ({ ok: false, note: "Needs another card" }) });
	await expect(requestRelease(hub, id)).rejects.toThrow("Needs another card.");
	const again = NewEngine.parse({ recipe: "basalt", runsItsCode: true, follow: "tag:v#" });
	await expect(addEngine(hub, again)).rejects.toThrow("Needs another card.");
	// What the hub installs for vLLM is vLLM's own package, whatever repository was named.
	const fork = NewEngine.parse({
		recipe: "vllm",
		repo: "https://github.com/someone/vllm",
		runsItsCode: true,
	});
	await expect(addEngine(hub, fork)).rejects.toThrow("not a fork");
});

test("each format goes to an engine that runs it, llama.cpp before the others", async () => {
	const { hub, id, get } = await stage("koboldcpp");
	await get();
	expect(buildFor(hub, null, null, "gguf")!.engine).toBe(id);
	addBuild(hub, "newer");
	hub.db.run("UPDATE engines SET created_at = '2099' WHERE id = 'llama'");
	expect(buildFor(hub, null, null, "gguf")!.engine).toBe("llama");
	expect(buildFor(hub, id)!.engine).toBe(id);
	expect(buildFor(hub, null, null, "safetensors")).toBeUndefined();

	const local = localFiles(hub);
	const folder = await local.own(modelOf(hub, "safetensors"));
	await expect(local.runner.borrow(folder, AbortSignal.timeout(5000))).rejects.toThrow("Add one that does");
	await expect(local.change(folder, { engine: "llama" })).rejects.toThrow("It runs GGUF files.");
	const file = await local.own(modelOf(hub, "gguf"));
	await expect(local.change(file, { engine: id, args: ["--threads", "2"] })).rejects.toThrow(
		"Only llama.cpp",
	);
	await local.change(file, { engine: id });
	expect((await local.one(file)).engine).toBe(id);
});

test("models that aren't GGUF: what they are, and what isn't taken", async () => {
	const { hub } = testHub();
	const local = localFiles(hub, { machine: roomy });
	const mine = join(hub.home, "mine");
	const show = async (path: string) => local.one(await local.own(path));
	expect(await show(modelOf(hub, "safetensors", "plain"))).toMatchObject({
		format: "safetensors",
		architecture: "qwen3",
		label: "plain",
		bytes: 7,
	});
	expect(await show(modelOf(hub, "mlx", "apple"))).toMatchObject({ format: "mlx" });
	// Hugging Face's cache, where the folder is called after a commit and the files are links.
	const snapshot = join(mine, "models--some--Model-7B/snapshots", "a".repeat(40));
	mkdirSync(snapshot, { recursive: true });
	symlinkSync(join(mine, "plain/model.safetensors"), join(snapshot, "model.safetensors"));
	symlinkSync(join(mine, "plain/config.json"), join(snapshot, "config.json"));
	expect(await show(snapshot)).toMatchObject({ id: "Model-7B", label: "Model-7B" });

	const refuses = async (name: string, bytes: string | Buffer, words: string) => {
		writeFileSync(join(mine, name), bytes);
		await expect(local.own(join(mine, name))).rejects.toThrow(words);
	};
	// A run configuration names the program to start, so one from somebody else could name any.
	const run = (exe: string) => JSON.stringify({ exe, args: [] });
	await refuses("strata-evil.json", run("/bin/sh"), "program of its own");
	await refuses("strata-sly.json", run("component:strata-../../bin/sh"), "program of its own");
	await refuses("package.json", "{}", "isn't a model");
	await refuses("not.basalt", "x".repeat(300), "isn't a Basalt file");
	await refuses("short.basalt", "BASALTMF", "shorter");
	await refuses("part-02.basalt", pack(small(), 1), "Give the first one");
	mkdirSync(join(mine, "empty"));
	await expect(local.own(join(mine, "empty"))).rejects.toThrow("no .safetensors files");
});

test("this machine's own facts can be read", async () => {
	expect(await facts()).toMatchObject({ platform: process.platform, arch: process.arch });
});
