import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { idle, requestBuild, requestRelease, requestTrial, resume } from "../../src/server/engines/build.ts";
import {
	buildFor,
	engines,
	goBack,
	holdBuild,
	promote,
	removeBuild,
} from "../../src/server/engines/builds.ts";
import { addEngine, look } from "../../src/server/engines/follow.ts";
import { progressOf, whatWentWrong } from "../../src/server/engines/log.ts";
import { cleanEnv, run } from "../../src/server/engines/process.ts";
import { llama } from "../../src/server/engines/recipe.ts";
import { github } from "../../src/server/engines/release.ts";
import { judge, patience } from "../../src/server/engines/trial.ts";
import { check, newest } from "../../src/server/engines/upstream.ts";
import type { Hub } from "../../src/server/hub.ts";
import { Follow, NewEngine, RepoAddress } from "../../src/shared/engine.ts";
import { fakeModel, fakeServer, fakeUpstream } from "./engine-kit.ts";
import { testApp, testHub } from "./helpers.ts";

// These start real programs, many of them, on machines that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const only = (hub: Hub) => engines(hub)[0]!;
const add = (hub: Hub, more: Partial<NewEngine> = {}) =>
	addEngine(hub, { recipe: "fake", runsItsCode: true, ...more });
const build = async (hub: Hub, id: string) => {
	const made = await requestBuild(hub, id);
	await idle(hub);
	return only(hub).builds.find((one) => one.id === made)!;
};
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		// A zombie that nobody collected yet counts as gone.
		return !/\) Z /.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
	} catch {
		return false;
	}
};

test("only public https addresses and names git can't misread", () => {
	for (const good of ["https://github.com/ggml-org/llama.cpp", "https://codeberg.org/a/b.git"])
		expect(RepoAddress.safeParse(good).success, good).toBe(true);
	for (const bad of [
		"http://github.com/a/b",
		"git@github.com:a/b.git",
		"ssh://git@github.com/a/b",
		"file:///etc",
		"ext::sh -c touch% /tmp/x",
		"--upload-pack=touch /tmp/x",
		"https://me:secret@github.com/a/b",
		"https://token@github.com/a/b",
		"/home/me/repo",
	])
		expect(RepoAddress.safeParse(bad).success, bad).toBe(false);
	for (const good of [
		"branch:master",
		"branch:feature/x-1",
		"tag:b#",
		"tag:v#.#.#",
		`commit:${"a".repeat(40)}`,
	])
		expect(Follow.safeParse(good).success, good).toBe(true);
	for (const bad of ["master", "branch:--upload-pack=x", "branch:a..b", "tag:-x", "commit:abc", "branch:a b"])
		expect(Follow.safeParse(bad).success, bad).toBe(false);
	expect(NewEngine.safeParse({ recipe: "llama.cpp" }).success).toBe(false);
});

test("the newest tag is the one with the highest number, and an annotated one gives its commit", () => {
	const [a, b, c, d] = ["a", "b", "c", "d"].map((letter) => letter.repeat(40));
	const output = [
		`${a}\trefs/tags/b999`,
		`${b}\trefs/tags/b1000`,
		`${c}\trefs/tags/b1000^{}`,
		`${d}\trefs/tags/b1000-b1000-abc`,
		`${d}\trefs/tags/backup/b2000`,
		`${d}\trefs/heads/main`,
	].join("\n");
	expect(newest(output, "tag:b#")).toMatchObject({ sha: c, label: "b1000" });
	expect(newest(output, "branch:main")).toMatchObject({ sha: d });
	expect(newest(output, "tag:v#")).toBeNull();
});

test("follow, build, compare, switch, go back", async () => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	upstream.commit("First");
	const id = await add(hub);
	fakeModel(hub);
	expect(only(hub).upstream?.label).toBe("b1");

	const first = await build(hub, id);
	expect(first).toMatchObject({ state: "ready", label: "b1", trial: { verdict: "alone" } });
	expect(only(hub).current).toBe(first.id);
	const at = buildFor(hub, id)!;
	expect(existsSync(at.server)).toBe(true);
	expect(buildFor(hub, null)?.id).toBe(first.id);
	// The source is gone, the program stays.
	expect(readdirSync(join(at.server, "../.."))).toEqual(["bin"]);

	upstream.commit("Read <b>faster</b>\twith tabs", {}, null);
	const sha = upstream.commit("Write faster", { speed: 200 });
	await check(hub, id);
	expect(only(hub).news).toMatchObject({
		count: 2,
		subjects: [{ sha, subject: "Write faster" }, { subject: "Read <b>faster</b> with tabs" }],
	});

	const second = await build(hub, id);
	expect(second.trial).toMatchObject({
		verdict: "better",
		noise: 0,
		next: { output: 200 },
		current: { output: 100 },
	});
	// It waits for a person, because nobody asked for switching by itself.
	expect(only(hub).current).toBe(first.id);
	promote(hub, second.id);
	expect(buildFor(hub, id)?.id).toBe(second.id);
	expect(buildFor(hub, id, first.id)?.id).toBe(first.id);
	goBack(hub, id);
	expect(buildFor(hub, id)?.id).toBe(first.id);
	goBack(hub, id);
	expect(buildFor(hub, id)?.id).toBe(second.id);
	await expect(requestBuild(hub, id)).rejects.toThrow("already here");
});

test("an engine nobody chose yet says why it wasn't tried, and can be tried once a model uses it", async () => {
	const { hub } = testHub();
	fakeUpstream().commit("First");
	const id = await add(hub);
	const other = await add(hub, { follow: "branch:main" });
	fakeModel(hub);
	const use = (engine: string) => hub.db.run("UPDATE local_files SET engine = ?", engine);
	use(other);
	const made = await build(hub, id);
	const mine = () => engines(hub).find((one) => one.id === id)!;
	expect(made.trial?.words).toContain("set to another engine");
	expect(mine().current).toBe(made.id);
	use(id);
	requestTrial(hub, made.id);
	await idle(hub);
	expect(mine().builds[0]).toMatchObject({ state: "ready", trial: { verdict: "alone", current: null } });
	expect(() => requestTrial(hub, made.id)).toThrow("nothing to compare");
});

test.each([
	["the same", { speed: 101 }, "ready", "same", true],
	["slower", { speed: 50 }, "ready", "worse", false],
	["nonsense", { speed: 300, fault: "nonsense" }, "ready", "worse", false],
	["one that doesn't start", { fault: "no-start" }, "failed", undefined, false],
] as const)("switching by itself: %s", async (_, behavior, state, verdict, switches) => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	upstream.commit("First");
	const id = await add(hub, { autoPromote: true });
	fakeModel(hub);
	const first = await build(hub, id);
	upstream.commit("Second", behavior);
	await check(hub, id);
	const second = await build(hub, id);
	expect(second.state).toBe(state);
	expect(second.trial?.verdict).toBe(verdict);
	expect(only(hub).current).toBe(switches ? second.id : first.id);
	if (state === "failed") {
		expect(second.error).toContain("unknown model architecture");
		expect(second.bytes).toBe(0);
	}
});

test("being too slow is never a reason to switch", async () => {
	const real = patience.answer;
	patience.answer = 1000;
	onTestFinished(() => {
		patience.answer = real;
	});
	const { hub } = testHub();
	const upstream = fakeUpstream();
	upstream.commit("First");
	const id = await add(hub, { autoPromote: true });
	fakeModel(hub);
	const first = await build(hub, id);
	const { server } = buildFor(hub, id)!;
	const works = readFileSync(server);
	writeFileSync(server, fakeServer({ fault: "hangs" }));
	upstream.commit("Second", { speed: 200 });
	await check(hub, id);
	const second = await build(hub, id);
	expect(second).toMatchObject({ state: "ready", trial: { verdict: "noisy" } });
	expect(only(hub).current).toBe(first.id);

	writeFileSync(server, works);
	upstream.commit("Third", { fault: "hangs" });
	await check(hub, id);
	expect(await build(hub, id)).toMatchObject({ state: "ready", trial: { verdict: "worse" } });
	expect(only(hub).current).toBe(first.id);
});

test("a build that fails says why, keeps its log, and can be tried again", async () => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	upstream.commit("Broken", { fault: "build-fails" });
	const id = await add(hub);
	const failed = await build(hub, id);
	expect(failed).toMatchObject({
		state: "failed",
		bytes: 0,
		error: "Build stopped. engine.cpp:7: error: no such thing",
	});
	expect(readFileSync(join(hub.home, "engines", id, "logs", `${failed.id}.log`), "utf8")).toContain(
		"engine.cpp:7: error",
	);
	expect(only(hub).current).toBeNull();
	expect((await build(hub, id)).id).toBe(failed.id);
});

test("a program that can't start here isn't used", async () => {
	const { hub } = testHub();
	fakeUpstream().commit("First", { fault: "no-version" });
	const made = await build(hub, await add(hub));
	expect(made).toMatchObject({ state: "failed", error: expect.stringContaining("GLIBC_9.99") });
});

test("cancelling ends everything the build started, and the next in the queue goes on", async () => {
	const { hub, call } = await testApp();
	const upstream = fakeUpstream();
	upstream.commit("Hangs", { fault: "build-hangs" });
	const id = await add(hub);
	let child = 0;
	hub.bus.listen((event) => {
		const line = (event.data as { line?: string } | undefined)?.line;
		child ||= Number(/child (\d+)/.exec(line ?? "")?.[1] ?? 0);
	});
	const hanging = await requestBuild(hub, id);
	await vi.waitFor(() => expect(child).toBeGreaterThan(0), 10_000);
	expect(alive(child)).toBe(true);
	expect(only(hub).builds[0]).toMatchObject({ state: "building", progress: 0.1 });

	upstream.commit("Works");
	await check(hub, id);
	const next = await requestBuild(hub, id);
	expect(only(hub).builds.find((one) => one.id === next)?.state).toBe("queued");
	expect((await call(`/api/engines/builds/${hanging}/cancel`, { method: "POST" })).status).toBe(200);
	await idle(hub);
	await vi.waitFor(() => expect(alive(child)).toBe(false), 2000);
	expect(only(hub).builds.map((one) => [one.id, one.state, one.error])).toEqual([
		[next, "ready", null],
		[hanging, "failed", "Cancelled."],
	]);
	expect((await call(`/api/engines/builds/${hanging}/cancel`, { method: "POST" })).status).toBe(409);
});

test("closing the hub stops a build and leaves no process", async () => {
	const { hub } = testHub();
	fakeUpstream().commit("Hangs", { fault: "build-hangs" });
	let child = 0;
	hub.bus.listen((event) => {
		const line = (event.data as { line?: string } | undefined)?.line;
		child ||= Number(/child (\d+)/.exec(line ?? "")?.[1] ?? 0);
	});
	await requestBuild(hub, await add(hub));
	await vi.waitFor(() => expect(child).toBeGreaterThan(0), 10_000);
	await hub.close();
	// Killed by now, though a busy machine may need a moment to clear it away.
	await vi.waitFor(() => expect(alive(child)).toBe(false), 2000);
	// The helper closes it again at the end; that has to be harmless here.
	hub.close = async () => {};
});

test("stopping a command also ends a child that doesn't listen", async () => {
	const stop = new AbortController();
	let child = 0;
	const script = `sh -c 'trap "" TERM; echo ready >&2; exec sleep 300' >/dev/null 2>"$0" & echo "child $!"; wait`;
	const said = join(mkdtempSync(join(tmpdir(), "stubborn-")), "said");
	onTestFinished(() => rmSync(dirname(said), { recursive: true, force: true }));
	const ran = run("sh", ["-c", script, said], {
		signal: stop.signal,
		line: (text) => {
			child ||= Number(/child (\d+)/.exec(text)?.[1] ?? 0);
		},
	});
	const stopped = expect(ran).rejects.toThrow("Stopped");
	await vi.waitFor(() => expect(readFileSync(said, "utf8")).toContain("ready"), 10_000);
	await vi.waitFor(() => expect(child).toBeGreaterThan(0), 10_000);
	stop.abort();
	await stopped;
	await vi.waitFor(() => expect(alive(child)).toBe(false), 2000);
});

test("what a killed hub left running is stopped, but not a stranger with the same number", async () => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	upstream.commit("Hangs", { fault: "build-hangs" });
	const id = await add(hub);
	const { spawn } = await import("node:child_process");
	const folder = join(hub.home, "engines", id);
	const start = (mark: string) => {
		const child = spawn("sh", ["-c", "sleep 300; true", mark], { detached: true, stdio: "ignore" });
		onTestFinished(() => void child.kill("SIGKILL"));
		return child.pid!;
	};
	const [ours, stranger] = [start(folder), start("someone else")];
	hub.db.run(
		"INSERT INTO builds (id, engine, sha, label, state, created_at) VALUES ('x', ?, ?, 'b1', 'building', '2026')",
		id,
		"a".repeat(40),
	);
	writeFileSync(join(folder, "running.pid"), String(stranger));
	await resume(hub);
	expect(alive(stranger)).toBe(true);
	writeFileSync(join(folder, "running.pid"), String(ours));
	await resume(hub);
	await vi.waitFor(() => expect(alive(ours)).toBe(false));
	expect(only(hub).builds[0]).toMatchObject({
		state: "failed",
		error: expect.stringContaining("stopped in the middle"),
	});
});

test("old builds go; the one in use, the one before, pinned and running ones stay", async () => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	const id = await (async () => {
		upstream.commit("1");
		return add(hub, { autoPromote: true });
	})();
	fakeModel(hub);
	const made = [await build(hub, id)];
	const next = async () => {
		upstream.commit(String(made.length + 1));
		await check(hub, id);
		made.push(await build(hub, id));
	};
	hub.db.run("UPDATE local_files SET pinned_build = ?", made[0]!.id);
	await next();
	const release = holdBuild(hub, made[1]!.id);
	await next();
	await next();
	const there = () =>
		made.filter((one) => only(hub).builds.some((left) => left.id === one.id)).map((one) => one.label);
	expect(there()).toEqual(["b1", "b2", "b3", "b4"]);
	hub.db.run("UPDATE local_files SET pinned_build = NULL");
	release();
	release();
	await next();
	expect(there()).toEqual(["b4", "b5"]);
	expect(only(hub).bytes).toBe(only(hub).builds.reduce((sum, one) => sum + one.bytes, 0));
	expect(
		readdirSync(join(hub.home, "engines", id)).filter((name) => /^[0-9a-f]{16}$/.test(name)),
	).toHaveLength(2);
	expect(() => removeBuild(hub, made[4]!.id)).toThrow("in use");
});

test("a build's log can't fill the disk", async () => {
	const { hub } = testHub();
	fakeUpstream().commit("Loud", { fault: "loud" });
	const made = await build(hub, await add(hub));
	const path = join(hub.home, "engines", made.engine, "logs", `${made.id}.log`);
	expect(made.state).toBe("ready");
	expect(statSync(path).size).toBeLessThan(2_500_000);
	expect(readFileSync(path, "utf8")).toMatch(/^\(The beginning was removed[\s\S]*\[100%\] done/);
});

test("looks upstream now and then, and builds by itself only once per commit", async () => {
	let now = Date.parse("2026-12-25T08:00:00Z");
	const { hub } = testHub({ now: () => new Date(now) });
	const upstream = fakeUpstream();
	upstream.commit("Broken", { fault: "build-fails" });
	await add(hub, { autoBuild: true });
	await look(hub);
	await idle(hub);
	expect(only(hub).builds).toHaveLength(0);
	now += 7 * 60 * 60_000;
	await look(hub);
	await idle(hub);
	expect(only(hub).builds).toMatchObject([{ state: "failed" }]);
	const { finishedAt } = only(hub).builds[0]!;
	now += 7 * 60 * 60_000;
	await look(hub);
	await idle(hub);
	expect(only(hub).builds[0]?.finishedAt).toBe(finishedAt);
	upstream.commit("Fixed");
	now += 7 * 60 * 60_000;
	await look(hub);
	await idle(hub);
	expect(only(hub).builds[0]).toMatchObject({ label: "b2", state: "ready" });
});

test("an upstream that is gone is said in words, and what was known stays", async () => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	upstream.commit("First");
	const id = await add(hub);
	rmSync(upstream.folder, { recursive: true });
	await check(hub, id);
	expect(only(hub).checkError).toBeTruthy();
	expect(only(hub).upstream?.label).toBe("b1");
});

test("the project's own release: right checksum, right commit, and refused when it was changed", async () => {
	const { hub } = testHub();
	const upstream = fakeUpstream();
	const sha = upstream.commit("First");
	const folder = mkdtempSync(join(tmpdir(), "release-"));
	mkdirSync(join(folder, "llama-b1"));
	writeFileSync(join(folder, "llama-b1/fake-server"), fakeServer({}), { mode: 0o755 });
	execFileSync("tar", ["-czf", "file.tar.gz", "llama-b1"], { cwd: folder });
	const file = readFileSync(join(folder, "file.tar.gz"));
	let digest: string | null = `sha256:${"0".repeat(64)}`;
	const server = createServer((request, response) => {
		if (request.url === "/file") return void response.end(file);
		response.setHeader("content-type", "application/json");
		response.end(
			JSON.stringify([
				{
					tag_name: "b1",
					draft: false,
					assets: [
						{
							name: "llama-b1-bin-test.tar.gz",
							size: file.length,
							digest,
							browser_download_url: `${github.api}/file`,
						},
					],
				},
			]),
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const real = { ...github };
	Object.assign(github, {
		api: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		web: `file://${dirname(dirname(upstream.folder)).replace(/\/$/, "")}`,
	});
	onTestFinished(() => {
		Object.assign(github, real);
		server.close();
		rmSync(folder, { recursive: true });
	});
	const id = await add(hub);
	const release = async () => {
		const made = await requestRelease(hub, id);
		await idle(hub);
		return only(hub).builds.find((one) => one.id === made)!;
	};
	const changed = await release();
	expect(changed).toMatchObject({
		state: "failed",
		error: expect.stringContaining("doesn't match the checksum"),
	});
	expect(existsSync(join(hub.home, "engines", id, `${sha.slice(0, 16)}-release`))).toBe(false);
	digest = null;
	await expect(requestRelease(hub, id)).rejects.toThrow("with a checksum");
	digest = `sha256:${createHash("sha256").update(file).digest("hex")}`;
	const good = await release();
	expect(good).toMatchObject({ state: "ready", origin: "release", sha, label: "b1" });
	expect(only(hub).current).toBe(good.id);
	expect(existsSync(buildFor(hub, id)!.server)).toBe(true);
	// The same commit can be built from source beside it.
	expect(await build(hub, id)).toMatchObject({ state: "ready", origin: "source", sha });
});

test("words of the verdict carry the numbers, and noise is allowed for", () => {
	const side = (build: string, output: number, right = 3) => ({
		build,
		starts: true,
		right,
		prompt: 300,
		output,
	});
	expect(judge(side("n", 92), side("c", 100), 0.1).verdict).toBe("same");
	expect(judge(side("n", 92), side("c", 100), 0.02).verdict).toBe("same");
	expect(judge(side("n", 88), side("c", 100), 0.02).verdict).toBe("worse");
	expect(judge(side("n", 200), side("c", 100), 0.4).verdict).toBe("noisy");
	expect(judge(side("n", 200, 2), side("c", 100), 0.01).verdict).toBe("worse");
	expect(judge(side("n", 120), side("c", 100), 0.02).words).toBe(
		"Faster: writing by 20%. It writes 120 tokens a second against 100, and reads 300 against 300. 3 of 3 answers were right, against 3. Two runs of the same build differed by up to 2%.",
	);
});

test("a build gets what a compiler needs and no keys", () => {
	vi.stubEnv("ANTHROPIC_API_KEY", "secret");
	vi.stubEnv("CXX", "clang++");
	onTestFinished(() => void vi.unstubAllEnvs());
	expect(cleanEnv()).toMatchObject({ CXX: "clang++" });
	expect(JSON.stringify(cleanEnv())).not.toContain("secret");
});

test("says what stopped a build, from what the tools wrote", () => {
	// The first is what Ninja wrote for a real repository without a server.
	expect(whatWentWrong(["-- Configuring", "ninja: error: unknown target 'llama-server'"])).toContain(
		"no llama-server to build",
	);
	expect(
		whatWentWrong([
			"CMake Error at CMakeLists.txt:11 (find_package):",
			"",
			"  Could NOT find Vulkan",
			"more",
		]),
	).toBe("Could NOT find Vulkan");
	expect(
		whatWentWrong(["/home/x/engines/e/a/source/src/llama.cpp:5:1: error: 'x' was not declared", ""]),
	).toBe("src/llama.cpp:5:1: error: 'x' was not declared");
	expect(whatWentWrong(["c++: fatal error: Killed signal terminated program cc1plus"])).toContain("memory");
	expect(whatWentWrong(["-- Performing Test error_format - Success"])).toBeNull();
});

test("reads how far a build is", () => {
	expect(progressOf("[ 45%] Building CXX object")).toBe(0.45);
	expect(progressOf("[30/300] Linking")).toBe(0.1);
	expect(progressOf("[info] hello")).toBeNull();
});

test("the routes: asks before running code, and says why something can't be done", async () => {
	const { hub, call } = await testApp();
	fakeUpstream().commit("First");
	const refused = await call("/api/engines", { json: { recipe: "fake" } });
	expect(refused.status).toBe(400);
	expect(await refused.json()).toMatchObject({ error: expect.stringContaining("on your machine") });
	const added = await call("/api/engines", { json: { recipe: "fake", runsItsCode: true } });
	expect(added.status).toBe(201);
	const { id } = (await added.json()) as { id: string };
	expect((await call("/api/engines", { json: { recipe: "fake", runsItsCode: true } })).status).toBe(409);
	expect((await call(`/api/engines/${id}/back`, { method: "POST" })).status).toBe(409);
	expect((await call("/api/engines/nope/build", { method: "POST" })).status).toBe(404);
	const started = await call(`/api/engines/${id}/build`, { method: "POST" });
	expect(started.status).toBe(202);
	const built = ((await started.json()) as { id: string }).id;
	await idle(hub);
	const { log } = (await (await call(`/api/engines/builds/${built}/log`)).json()) as { log: string };
	expect(log).toContain("[100%] done");
	expect((await call(`/api/engines/builds/${built}`, { method: "DELETE" })).status).toBe(409);
	expect(await (await call("/api/engines")).json()).toMatchObject({
		engines: [{ id, current: built, builds: [{ trial: { verdict: "untried" } }] }],
		machines: { "llama.cpp": { tools: expect.any(Array) } },
	});
	expect((await call(`/api/engines/${id}`, { method: "DELETE" })).status).toBe(200);
	expect(existsSync(join(hub.home, "engines", id))).toBe(false);
});

// LAB is a folder with bin/ (llama.cpp's programs) and gguf/ (Qwen3-0.6B-Q8_0.gguf).
test.skipIf(!process.env.LAB)(
	"with a real llama.cpp: the same build twice is as good as itself, or too noisy to tell",
	async () => {
		const lab = process.env.LAB!;
		const { hub } = testHub();
		const model = join(lab, "gguf/Qwen3-0.6B-Q8_0.gguf");
		hub.db.run(
			"INSERT INTO engines (id, name, recipe, repo, follow, created_at) VALUES ('e', 'llama.cpp', 'llama.cpp', 'https://github.com/ggml-org/llama.cpp', 'tag:b#', '2026')",
		);
		for (const [id, sha] of [
			["now", "a"],
			["new", "b"],
		] as const)
			hub.db.run(
				"INSERT INTO builds (id, engine, sha, label, state, path, created_at) VALUES (?, 'e', ?, ?, 'ready', ?, '2026')",
				id,
				sha.repeat(40),
				id,
				join(lab, "bin"),
			);
		promote(hub, "now");
		hub.db.run(
			"INSERT INTO local_files (id, file, path, bytes, state, created_at) VALUES ('m', 'q.gguf', ?, ?, 'ready', '2026')",
			model,
			statSync(model).size,
		);
		requestTrial(hub, "new");
		await idle(hub);
		const made = only(hub).builds.find((one) => one.id === "new")!;
		console.log(made.trial?.words);
		expect(["same", "better", "worse", "noisy"]).toContain(made.trial?.verdict);
		expect(made.trial?.answers.every((one) => one.right)).toBe(true);
		expect(made.trial?.next?.output).toBeGreaterThan(1);
	},
	600_000,
);

test("older forks build their server from the examples, and glslc is asked for only where it is needed", () => {
	const source = mkdtempSync(join(tmpdir(), "source-"));
	onTestFinished(() => rmSync(source, { recursive: true, force: true }));
	const put = (path: string, text = "") => {
		mkdirSync(join(source, dirname(path)), { recursive: true });
		writeFileSync(join(source, path), text);
	};
	const flags = (backend: "cpu" | "vulkan") => llama.steps({ source, backend, jobs: 2 })[0]!.args;
	vi.stubEnv("PATH", source);
	put("examples/server/CMakeLists.txt");
	expect(flags("cpu")).toContain("-DLLAMA_BUILD_EXAMPLES=ON");
	put("tools/server/CMakeLists.txt");
	expect(flags("cpu")).toContain("-DLLAMA_BUILD_EXAMPLES=OFF");
	put("ggml/src/ggml-vulkan/CMakeLists.txt", "find_package(Vulkan REQUIRED)");
	expect(flags("vulkan")).toContain("-DGGML_VULKAN=ON");
	put("ggml/src/ggml-vulkan/CMakeLists.txt", "find_package(Vulkan COMPONENTS glslc REQUIRED)");
	expect(() => flags("vulkan")).toThrow("glslc");
});
