// A small engine in a real git repository: its "build" writes a program that speaks llama-server's routes.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { recipes } from "../../src/server/engines/catalogue.ts";
import type { Recipe } from "../../src/server/engines/recipe.ts";
import { transports } from "../../src/server/engines/upstream.ts";
import type { Hub } from "../../src/server/hub.ts";
import { token } from "../../src/server/secrets.ts";

export type Behavior = {
	/** Tokens per second it claims. */
	speed?: number;
	/** What goes wrong. */
	fault?: "no-start" | "nonsense" | "build-fails" | "build-hangs" | "loud" | "no-version" | "hangs";
};

export const fakeServer = (behavior: Behavior) => `#!${process.execPath}
const behavior = ${JSON.stringify(behavior)};
if (process.argv.includes("--version")) {
	if (behavior.fault === "no-version") { console.error("GLIBC_9.99 not found"); process.exit(1); }
	console.log("version: 1"); process.exit(0);
}
if (behavior.fault === "no-start") { console.error("error: unknown model architecture"); process.exit(1); }
const after = (name) => process.argv[process.argv.indexOf(name) + 1];
const sane = (text) => text.includes("2 + 2") ? "4" : text.includes("France") ? "Paris"
	: text.split("exactly: ")[1] ?? "ok";
require("node:http").createServer(async (request, response) => {
	let body = "";
	for await (const chunk of request) body += chunk;
	const send = (value) => { response.setHeader("content-type", "application/json"); response.end(JSON.stringify(value)); };
	if (request.url === "/health") return send({ status: "ok" });
	if (behavior.fault === "hangs") return;
	if (request.url === "/v1/chat/completions") {
		const text = JSON.parse(body).messages.at(-1).content;
		return send({ choices: [{ message: { role: "assistant", content: behavior.fault === "nonsense" ? "%%%%" : sane(text) } }] });
	}
	if (request.url === "/completion")
		return send({ content: "x", timings: { prompt_per_second: (behavior.speed ?? 100) * 5, predicted_per_second: behavior.speed ?? 100 } });
	response.statusCode = 404; send({});
}).listen(Number(after("--port")), "127.0.0.1");
process.on("SIGTERM", () => process.exit(0));
`;

const script = (behavior: Behavior) => `#!/bin/sh
set -e
echo "[ 10%] starting"
${behavior.fault === "build-fails" ? 'echo "engine.cpp:7: error: no such thing" >&2; exit 2' : ""}
${behavior.fault === "build-hangs" ? 'sleep 300 & echo "child $!"; wait' : ""}
${behavior.fault === "loud" ? "yes 'a line of build output that goes on and on and on' | head -n 90000" : ""}
mkdir -p "$1/out"
cp "$1/server.cjs" "$1/out/fake-server"
chmod +x "$1/out/fake-server"
echo "[100%] done"
`;

/** Adds the recipe "fake", and a repository to follow. `commit` adds a commit, with a tag when it gets one. */
export function fakeUpstream() {
	const folder = mkdtempSync(join(tmpdir(), "upstream-"));
	const git = (...args: string[]) =>
		execFileSync(
			"git",
			["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args],
			{ cwd: folder, encoding: "utf8" },
		).trim();
	git("init", "-q", "-b", "main");
	const recipe: Recipe = {
		id: "fake",
		name: "Fake",
		repo: `file://${folder}`,
		follow: "tag:b#",
		about: "For tests.",
		make: "source",
		formats: ["gguf"],
		license: "MIT",
		site: "https://example.com",
		needs: "Nothing.",
		notYet: null,
		forks: true,
		tried: false,
		suits: () => ({ ok: true, note: null }),
		release: /^llama-/,
		server: "fake-server",
		programs: ["fake-server"],
		roomBytes: () => 1,
		version: ["--version"],
		built: "out",
		machine: async () => ({
			backend: "cpu",
			backendWords: "processor only",
			tools: [],
			canBuild: true,
			canRelease: false,
			releaseWords: null,
		}),
		steps: ({ source }) => [{ words: "Build", command: "sh", args: [join(source, "build.sh"), source] }],
		releases: () => ["-bin-test.tar.gz"],
	};
	recipes.set("fake", recipe);
	transports.add("file");
	onTestFinished(() => {
		recipes.delete("fake");
		transports.delete("file");
		rmSync(folder, { recursive: true, force: true });
	});
	let count = 0;
	const commit = (subject: string, behavior: Behavior = {}, tag: string | null = `b${count + 1}`) => {
		count++;
		writeFileSync(join(folder, "server.cjs"), `${fakeServer(behavior)}// ${count}\n`);
		writeFileSync(join(folder, "build.sh"), script(behavior));
		git("add", "-A");
		git("commit", "-q", "-m", subject);
		if (tag) git("tag", tag);
		return git("rev-parse", "HEAD");
	};
	return { folder, repo: recipe.repo, recipe, git, commit };
}

/** A model file that is there, so that trials have something to run. */
export function fakeModel(hub: Hub, name = "small.gguf") {
	const path = join(hub.home, "models", name);
	mkdirSync(join(hub.home, "models"), { recursive: true });
	writeFileSync(path, "GGUF");
	hub.db.run(
		"INSERT INTO local_files (id, file, path, bytes, state, created_at) VALUES (?, ?, ?, 4, 'ready', ?)",
		token(),
		name,
		path,
		hub.now().toISOString(),
	);
	return path;
}
