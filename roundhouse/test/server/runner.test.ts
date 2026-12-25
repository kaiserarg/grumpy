import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { Chats } from "../../src/server/chat/chat.ts";
import { dispatch } from "../../src/server/dispatch.ts";
import { localFiles } from "../../src/server/engines/index.ts";
import { runFolder } from "../../src/server/engines/server.ts";
import type { Hub } from "../../src/server/hub.ts";
import type { Grown } from "../../src/shared/chat.ts";
import type { Machine } from "../../src/shared/local.ts";
import { addModel, collect, testApp, testHub, user } from "./helpers.ts";
import { addBuild, alive, fakeServer, gguf, roomy, small, until } from "./local.ts";

type Start = { pid: number; args: string[]; env: Record<string, string> };

/** A hub with an engine and models of about 0.1 GB, each in its own folder, where a test can leave orders. */
async function setup(names = ["one"], machine: () => Promise<Machine> = roomy) {
	const { hub, calls } = testHub();
	const local = localFiles(hub, { machine, tickMs: 50, restMs: 60_000 });
	addBuild(hub, "b1");
	const folders: Record<string, string> = {};
	for (const name of names) {
		const folder = join(hub.home, name);
		mkdirSync(folder);
		writeFileSync(join(folder, `${name}.gguf`), gguf(small(name)));
		await local.own(join(folder, `${name}.gguf`));
		folders[name] = folder;
	}
	const starts = (name: string): Start[] => {
		try {
			return readFileSync(join(folders[name]!, "starts"), "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
		} catch {
			return [];
		}
	};
	const order = (name: string, what: string, text = "") => writeFileSync(join(folders[name]!, what), text);
	return { hub, calls, local, runner: local.runner, starts, order };
}
const never = new AbortController().signal;
const ask = (loan: { url: string; key: string }, path = "/v1/x") =>
	fetch(`${loan.url}${path}`, { headers: { authorization: `Bearer ${loan.key}` } });
const chat = (hub: Hub, model: string, signal?: AbortSignal) =>
	collect(dispatch(hub, { model, messages: [user("hi")], who: { type: "chat", id: "1" }, signal }));

it("starts on first use, once for everyone who asks, and stops after a while without use", async () => {
	const { hub, runner, starts, order } = await setup();
	order("one", "slow-start");
	expect(runner.state("one").state).toBe("off");
	const loans = await Promise.all([runner.borrow("one", never), runner.borrow("one", never)]);
	expect(starts("one")).toHaveLength(1);
	expect(runner.state("one")).toMatchObject({ state: "on", uses: 2, build: "b1" });
	expect((await ask(loans[0])).status).toBe(200);
	expect((await fetch(`${loans[0].url}/v1/x`)).status).toBe(401);

	const { args, env, pid } = starts("one")[0]!;
	expect(args.join(" ")).toContain("--host 127.0.0.1");
	expect(args.join(" ")).toContain("--ctx-size 8192");
	expect(env.LLAMA_ARG_CORS_ORIGINS).toBe("localhost");

	hub.db.set("local_idle_minutes", 0.001);
	loans[0].release();
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(alive(pid)).toBe(true);
	loans[1].release();
	await until(() => !alive(pid));
	await until(() => runner.state("one").state === "off");
});

it("gives a server no keys from the environment", async () => {
	process.env.ANTHROPIC_API_KEY = "sk-secret";
	process.env.LLAMA_ARG_TOOLS = "all";
	onTestFinished(() => {
		delete process.env.ANTHROPIC_API_KEY;
		delete process.env.LLAMA_ARG_TOOLS;
	});
	const { runner, starts } = await setup();
	(await runner.borrow("one", never)).release();
	const { env } = starts("one")[0]!;
	expect(env).not.toHaveProperty("ANTHROPIC_API_KEY");
	expect(env).not.toHaveProperty("LLAMA_ARG_TOOLS");
});

it("stops an engine that answers without the key, as a fork may, and leaves no key behind", async () => {
	const { hub, runner, starts, order } = await setup(["one", "two"]);
	(await runner.borrow("one", never)).release();
	const { args } = starts("one")[0]!;
	expect(args.join(" ")).toContain("--cache-ram 256");
	expect(readdirSync(runFolder(hub.home)).filter((name) => name.endsWith(".key"))).toEqual([]);
	order("two", "open");
	await expect(runner.borrow("two", never)).rejects.toThrow("answers without a key");
	expect(starts("two").some(({ pid }) => alive(pid))).toBe(false);
	expect(runner.state("two")).toMatchObject({ state: "failed" });
});

it("answers through dispatch, saying that it loads first", async () => {
	const { hub, calls, runner, starts } = await setup();
	const { all, last, text } = await chat(hub, "engine/one");
	expect(all.map((event) => event.type).slice(0, 2)).toEqual(["routed", "waiting"]);
	expect(all[1]).toMatchObject({ why: expect.stringContaining("Starting one on this machine") });
	expect(text).toBe("one heard: hi");
	expect(last).toMatchObject({ type: "done", cost: 0, model: "engine/one" });
	expect(runner.state("one").uses).toBe(0);
	const again = await chat(hub, "engine/one");
	expect(again.all.some((event) => event.type === "waiting")).toBe(false);
	expect(starts("one")).toHaveLength(1);
	expect(calls[0]).toMatchObject({ provider: "engine" });
});

it("tells a conversation what it is waiting for, until the first words", async () => {
	const { hub } = await setup();
	const told: (string | null)[] = [];
	hub.bus.listen((event) => {
		if (event.topic === "answers") told.push((event.data as Grown).waiting);
	});
	const chats = new Chats(hub);
	const { id } = chats.start({ text: "hi", images: [], model: "engine/one", private: true });
	await until(() => !chats.thread(id).writing);
	expect(told.some((one) => one?.startsWith("Starting one on this machine"))).toBe(true);
	expect(told.at(-1)).toBe(null);
	expect(chats.thread(id).messages[1]).toMatchObject({ state: "done", text: "one heard: hi", waiting: null });
});

it("moves on to another model when this one can't start, and says why when there is none", async () => {
	const { hub, order, runner } = await setup();
	order("one", "refuse");
	const alone = await chat(hub, "engine/one");
	expect(alone.last).toMatchObject({
		type: "error",
		code: "unreachable",
		message: expect.stringContaining('"newthing"'),
	});
	expect(runner.state("one")).toMatchObject({ state: "failed", why: expect.stringContaining("newer build") });
	addModel(hub, "cloud/good", { tier: 1 });
	hub.db.run("UPDATE models SET tier = 3 WHERE id = 'engine/one'");
	expect((await chat(hub, "auto")).last).toMatchObject({ type: "done", model: "cloud/good" });
});

it("starts again after one crash, and gives up after two with the reason", async () => {
	const { hub, runner, starts } = await setup();
	const first = await runner.borrow("one", never);
	await ask(first, "/die").catch(() => {});
	first.release();
	await until(() => starts("one").length === 2);
	const second = await runner.borrow("one", never);
	await ask(second, "/die").catch(() => {});
	second.release();
	await until(() => runner.state("one").state === "failed");
	expect(runner.state("one").why).toBe("It stopped: ggml: something broke");
	expect(runner.log("one").join("\n")).toContain("something broke");
	await expect(runner.borrow("one", never)).rejects.toThrow("something broke");
	expect(starts("one")).toHaveLength(2);
	// Another build is another chance, without waiting.
	addBuild(hub, "b2");
	hub.bus.tell("engines", "llama");
	await until(() => runner.state("one").state === "off");
	// A person can insist, too.
	await runner.start("one");
	expect(runner.state("one").state).toBe("on");
});

it("tries loading once more when it crashed while loading", async () => {
	const { runner, starts, order } = await setup(["one", "two"]);
	order("one", "die-loading", "once");
	(await runner.borrow("one", never)).release();
	expect(starts("one")).toHaveLength(2);
	order("two", "die-loading");
	await expect(runner.borrow("two", never)).rejects.toThrow("crashed");
	expect(starts("two")).toHaveLength(2);
});

const mb = 1024 ** 2;
/** Room for one of the test's models, not two. */
const cramped = async (): Promise<Machine> => ({
	ram: 1.5 * 1024 ** 3 + 120 * mb,
	free: 1000 * mb,
	gpus: [],
	unified: false,
});

it("never runs two that don't fit together: a busy one finishes its answer first", async () => {
	const { runner, starts } = await setup(["one", "two"], cramped);
	const one = await runner.borrow("one", never);
	const two = runner.borrow("two", never);
	await until(() => runner.state("two").why);
	expect(runner.state("two").why).toBe("Waiting for one to finish its answer: there isn't memory for both.");
	expect((await ask(one)).status).toBe(200);
	expect(starts("two")).toHaveLength(0);
	one.release();
	(await two).release();
	expect(alive(starts("one")[0]!.pid)).toBe(false);
	// An idle one makes room at once.
	(await runner.borrow("one", never)).release();
	expect(alive(starts("two")[0]!.pid)).toBe(false);
});

it("says how much is missing when it can't fit at all", async () => {
	const tiny = async () => ({ ram: 1.5 * 1024 ** 3 + 20 * mb, free: 1000 * mb, gpus: [], unified: false });
	const { runner, starts } = await setup(["one"], tiny);
	await expect(runner.borrow("one", never)).rejects.toThrow(
		/needs about \d+ MB of memory, and this machine can give it 20 MB/,
	);
	expect(starts("one")).toHaveLength(0);
});

it("moves to a new build without dropping an answer", async () => {
	const { hub, runner, starts } = await setup();
	const old = await runner.borrow("one", never);
	addBuild(hub, "b2");
	hub.bus.tell("engines", "llama");
	await until(() => runner.state("one").build === "b2" && runner.state("one").state === "on");
	expect(await (await ask(old)).json()).toMatchObject({ build: expect.stringMatching(/b1$/) });
	const fresh = await runner.borrow("one", never);
	expect(await (await ask(fresh)).json()).toMatchObject({ build: expect.stringMatching(/b2$/) });
	old.release();
	await until(() => !alive(starts("one")[0]!.pid));
	expect((await ask(fresh)).status).toBe(200);
	fresh.release();
});

it("stops while it loads, by a person or by whoever asked", async () => {
	const { runner, starts, order } = await setup();
	order("one", "slow-start");
	const gone = new AbortController();
	const asked = runner.borrow("one", gone.signal);
	gone.abort();
	await expect(asked).rejects.toMatchObject({ code: "stopped" });
	await until(() => starts("one").length);
	const other = runner.borrow("one", never);
	other.catch(() => {});
	await runner.stop("one");
	await expect(other).rejects.toThrow("one was stopped.");
	expect(alive(starts("one")[0]!.pid)).toBe(false);
	expect(runner.state("one").state).toBe("off");
});

it("ends its servers when the hub closes", async () => {
	const { hub, runner, starts } = await setup();
	await runner.borrow("one", never);
	const { pid } = starts("one")[0]!;
	await hub.close();
	expect(alive(pid)).toBe(false);
	Object.assign(hub, { close: async () => {} });
});

it("leaves no server behind when the hub is killed", async () => {
	const home = mkdtempSync(join(tmpdir(), "roundhouse-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	const model = join(home, "x.gguf");
	writeFileSync(model, gguf(small()));
	const hub = spawn(
		process.execPath,
		[join(import.meta.dirname, "local-child.ts"), fakeServer(home), model, home],
		{
			stdio: ["ignore", "pipe", "inherit"],
		},
	);
	const pid = Number(await new Promise((resolve) => hub.stdout.once("data", resolve)));
	expect(alive(pid)).toBe(true);
	hub.kill("SIGKILL");
	await until(() => !alive(pid), 3000);
});

it("stops a leftover from last time, but only if it is really that server", async () => {
	const { hub } = testHub();
	const model = join(hub.home, "x.gguf");
	writeFileSync(model, gguf(small()));
	const leftover = spawn(fakeServer(hub.home), ["--model", model, "--port", "45671"], { stdio: "ignore" });
	const stranger = spawn("sleep", ["60"], { stdio: "ignore" });
	onTestFinished(() => {
		leftover.kill("SIGKILL");
		stranger.kill("SIGKILL");
	});
	await until(() => readFileSync(join(hub.home, "starts"), { encoding: "utf8", flag: "a+" }));
	const run = runFolder(hub.home);
	mkdirSync(run);
	for (const { pid } of [leftover, stranger]) {
		const note = {
			pid,
			server: join(hub.home, "llama-server"),
			model,
			port: 45671,
			hub: 2 ** 22 + 1,
			hubCommand: "node",
		};
		writeFileSync(join(run, `${pid}.json`), JSON.stringify(note));
	}
	writeFileSync(join(run, "7.json"), "{broken");
	localFiles(hub, { machine: roomy });
	await until(() => leftover.signalCode === "SIGKILL");
	expect(alive(stranger.pid!)).toBe(true);
	await until(() => {
		try {
			readFileSync(join(run, `${stranger.pid}.json`));
			return false;
		} catch {
			return true;
		}
	});
});

it("has routes to start, stop and read the log", async () => {
	const { hub, call } = await testApp();
	addBuild(hub, "b1");
	writeFileSync(join(hub.home, "web.gguf"), gguf(small("web")));
	await call("/api/files/own", { json: { path: join(hub.home, "web.gguf") } });
	expect(await (await call("/api/files/web/start", { method: "POST" })).json()).toMatchObject({
		run: { state: "starting" },
	});
	await until(() => localFiles(hub).runner.state("web").state === "on");
	expect(await (await call("/api/files/web/stop", { method: "POST" })).json()).toMatchObject({
		run: { state: "off" },
	});
	expect((await call("/api/files/web/log")).status).toBe(200);
	expect((await call("/api/files/nope/start", { method: "POST" })).status).toBe(404);
});
