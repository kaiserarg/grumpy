import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { localFiles } from "../../src/server/engines/index.ts";
import { openHub } from "../../src/server/hub.ts";
import { models } from "../../src/server/providers/models.ts";
import type { LocalFile } from "../../src/shared/local.ts";
import { testApp } from "./helpers.ts";
import { fakeHub, gguf, roomy, small, until } from "./local.ts";

const q4 = gguf(small("Tiny"), { extra: 200_000 });
const files = {
	"Tiny-Q4_K_M.gguf": q4,
	"Tiny-Q8_0.gguf": gguf(small("Tiny"), { extra: 900_000 }),
	"big/Tiny-BF16-00001-of-00002.gguf": gguf(small("Tiny"), { extra: 5000 }),
	"big/Tiny-BF16-00002-of-00002.gguf": Buffer.alloc(9000, 3),
	"mmproj-F16.gguf": Buffer.alloc(10),
	"half-00001-of-00002.gguf": Buffer.alloc(10),
	"../escape-Q4_0.gguf": Buffer.alloc(10),
};
const repo = "some/model-GGUF";
async function setup() {
	const site = await fakeHub(files);
	const app = await testApp();
	const local = localFiles(app.hub);
	const file = async (id: string) =>
		((await (await app.call("/api/files")).json()) as { files: LocalFile[] }).files.find(
			(one) => one.id === id,
		);
	return { ...app, site, local, file };
}

it("searches, and shows a repository's files with whether they fit", async () => {
	const { call } = await setup();
	const { repos } = (await (await call("/api/files/search?q=tiny")).json()) as { repos: { repo: string }[] };
	expect(repos).toMatchObject([
		{ repo, gated: false, architecture: "llama" },
		{ repo: "some/closed", gated: true },
	]);
	const listed = (await (await call(`/api/files/repo?repo=${encodeURIComponent(repo)}`)).json()) as {
		files: unknown[];
	};
	expect(listed.files).toMatchObject([
		{ file: "big/Tiny-BF16-00001-of-00002.gguf", quant: "BF16", parts: 2, have: null },
		{ file: "Tiny-Q4_K_M.gguf", quant: "Q4_K_M", bytes: q4.length, fit: { verdict: "fits" } },
		{ file: "Tiny-Q8_0.gguf", quant: "Q8_0" },
	]);
	expect((await call("/api/files/repo?repo=../x")).status).toBe(400);
});

it("downloads, goes on after a break, checks it, and makes a model of it", async () => {
	const { call, site, hub, file } = await setup();
	site.trouble = "cut";
	const heard: unknown[] = [];
	hub.bus.listen((event) => event.topic === "files" && event.data && heard.push(event.data));
	const started = await call("/api/files", { json: { repo, file: "Tiny-Q4_K_M.gguf" } });
	expect(await started.json()).toMatchObject({ id: "Tiny-Q4_K_M", state: "downloading" });
	expect((await call("/api/files", { json: { repo, file: "Tiny-Q4_K_M.gguf" } })).status).toBe(409);
	const ready = await until(async () => {
		const now = await file("Tiny-Q4_K_M");
		return now?.state === "ready" && now;
	});
	expect(site.asked.at(-1)).toMatch(/^bytes=[1-9]\d*-$/);
	expect(readFileSync(ready.path).equals(q4)).toBe(true);
	expect(heard.length).toBeGreaterThan(0);
	expect(models(hub)).toMatchObject([
		{
			id: "engine/Tiny-Q4_K_M",
			label: "Tiny Q4_K_M",
			local: true,
			context: 8192,
			tools: true,
			price: { input: 0 },
		},
	]);
	const path = ready.path;
	expect((await call("/api/files/Tiny-Q4_K_M", { method: "DELETE" })).status).toBe(200);
	expect(existsSync(path)).toBe(false);
	expect(models(hub)).toEqual([]);
});

it("refuses a file with the wrong checksum, and can try again", async () => {
	const { call, site, file } = await setup();
	site.trouble = "wrong";
	await call("/api/files", { json: { repo, file: "Tiny-Q4_K_M.gguf" } });
	const failed = await until(async () => {
		const now = await file("Tiny-Q4_K_M");
		return now?.state === "failed" && now;
	});
	expect(failed.error).toContain("checksum");
	expect(existsSync(failed.path) || existsSync(`${failed.path}.part`)).toBe(false);
	site.trouble = null;
	expect((await call("/api/files/Tiny-Q4_K_M/retry", { method: "POST" })).status).toBe(200);
	await until(async () => (await file("Tiny-Q4_K_M"))?.state === "ready");
});

it("cancels in the middle and leaves nothing", async () => {
	const { call, site, file, hub } = await setup();
	site.trouble = "hang";
	await call("/api/files", { json: { repo, file: "big/Tiny-BF16-00001-of-00002.gguf" } });
	const path = (await file("Tiny-BF16"))!.path;
	await until(() => existsSync(`${path}.part`));
	expect((await call("/api/files/Tiny-BF16", { method: "DELETE" })).status).toBe(200);
	expect(existsSync(`${path}.part`)).toBe(false);
	expect(hub.db.all("SELECT * FROM local_files")).toEqual([]);
});

it("goes on with a download after the hub was closed", async () => {
	const site = await fakeHub(files);
	const home = mkdtempSync(join(tmpdir(), "roundhouse-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	site.trouble = "hang";
	const first = openHub({ home });
	const id = await localFiles(first, { machine: roomy }).download(repo, "big/Tiny-BF16-00001-of-00002.gguf");
	const part = join(home, "models", repo, "big/Tiny-BF16-00001-of-00002.gguf.part");
	await until(() => existsSync(part) && readFileSync(part).length > 1000);
	await first.close();

	site.trouble = null;
	const second = openHub({ home });
	onTestFinished(() => second.close());
	const local = localFiles(second, { machine: roomy });
	const ready = await until(async () => {
		const now = await local.one(id);
		return now.state === "ready" && now;
	});
	expect(site.asked.some((range) => /^bytes=[1-9]\d*-$/.test(range ?? ""))).toBe(true);
	expect(ready.got).toBe(ready.bytes);
	expect(existsSync(part)).toBe(false);
});

it("takes a file that is here already, and never deletes it", async () => {
	const { call, hub, local } = await setup();
	const path = join(hub.home, "My model Q5_K_M.gguf");
	writeFileSync(path, gguf(small("Mine")));
	const own = async (given: string) => {
		const answer = await call("/api/files/own", { json: { path: given } });
		return [answer.status, (await answer.json()) as LocalFile & { error: string }] as const;
	};
	const [status, mine] = await own(path);
	expect(status).toBe(200);
	expect(mine).toMatchObject({
		id: "My-model-Q5_K_M",
		quant: "Q5_K_M",
		state: "ready",
		label: "Mine Q5_K_M",
	});
	expect((await own(path))[1].id).toBe(mine.id);
	expect((await own("model.gguf"))[0]).toBe(400);
	expect((await own(hub.home))[1].error).toContain("folder");
	expect((await own("/nowhere/x.gguf"))[1].error).toContain("no file");
	writeFileSync(join(hub.home, "text.gguf"), "hello there, not a model");
	expect((await own(join(hub.home, "text.gguf")))[1].error).toBe("This isn't a GGUF file.");
	writeFileSync(join(hub.home, "clip.gguf"), gguf({ "general.architecture": "clip" }));
	expect((await own(join(hub.home, "clip.gguf")))[1].error).toContain("helper file");

	const change = (json: unknown) => call(`/api/files/${mine.id}`, { method: "PATCH", json });
	expect((await change({ context: 9000 })).status).toBe(400);
	expect((await change({ args: ["--log-file", "/etc/x"] })).status).toBe(400);
	expect((await change({ engine: "none" })).status).toBe(400);
	expect(await (await change({ context: 2048, args: ["-t 2"] })).json()).toMatchObject({
		context: 2048,
		args: ["--threads", "2"],
		fit: { context: 2048 },
	});
	expect(models(hub)[0]).toMatchObject({ context: 2048 });

	await local.remove(mine.id);
	expect(existsSync(path)).toBe(true);
});
