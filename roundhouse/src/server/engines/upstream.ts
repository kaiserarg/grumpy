// Follows an engine's repository: what is the newest commit, and what is new since the build in use.
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { News } from "../../shared/engine.ts";
import type { Hub } from "../hub.ts";
import { type BuildRow, type EngineRow, engineFolder, engineRow } from "./builds.ts";
import { cleanEnv, Failed, run } from "./process.ts";

/** Which ways git may fetch. Tests add "file". */
export const transports = new Set(["https"]);

/** Git without prompts, stored passwords, hooks, or any transport but https. */
export function git(
	args: string[],
	options: { cwd?: string; signal: AbortSignal; line?: (text: string) => void; pidFile?: string },
) {
	const safe = [
		"protocol.allow=never",
		...[...transports].map((name) => `protocol.${name}.allow=always`),
		"credential.helper=",
		"core.hooksPath=/dev/null",
		"core.fsmonitor=false",
	].flatMap((setting) => ["-c", setting]);
	return run("git", [...safe, ...args], {
		// Never the folder the hub was started in: it may be a repository with settings of its own.
		cwd: tmpdir(),
		...options,
		env: cleanEnv({ GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "true", LC_ALL: "C" }),
	});
}

type Head = { sha: string; label: string; ref: string };

/** `#` stands for a number and `*` for any text without a slash. */
export function tagMatcher(pattern: string): RegExp {
	const source = pattern
		.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
		.replaceAll("#", "\\d+")
		.replaceAll("*", "[^/]*");
	return new RegExp(`^${source}$`);
}

/** Reads `git ls-remote` output. The newest tag is the one with the highest numbers: b1000 comes after b999. */
export function newest(output: string, follow: string): Head | null {
	const refs = new Map<string, string>();
	for (const line of output.split("\n")) {
		const [sha, ref] = line.split("\t");
		if (sha && ref && /^[0-9a-f]{40}$/.test(sha)) refs.set(ref, sha);
	}
	const [kind, ...rest] = follow.split(":");
	const name = rest.join(":");
	if (kind === "branch") {
		const sha = refs.get(`refs/heads/${name}`);
		return sha ? { sha, label: sha.slice(0, 9), ref: `refs/heads/${name}` } : null;
	}
	const matches = tagMatcher(name);
	const numeric = new Intl.Collator("en", { numeric: true });
	const tag = [...refs.keys()]
		.filter((ref) => ref.startsWith("refs/tags/") && !ref.endsWith("^{}"))
		.map((ref) => ref.slice("refs/tags/".length))
		.filter((one) => matches.test(one))
		.sort(numeric.compare)
		.at(-1);
	if (!tag) return null;
	const ref = `refs/tags/${tag}`;
	// An annotated tag is an object of its own; ^{} is the commit it points at.
	return { sha: refs.get(`${ref}^{}`) ?? refs.get(ref)!, label: tag, ref };
}

async function head(engine: Pick<EngineRow, "repo" | "follow">, signal: AbortSignal): Promise<Head> {
	const [kind, ...rest] = engine.follow.split(":");
	const name = rest.join(":");
	if (kind === "commit") return { sha: name, label: name.slice(0, 9), ref: name };
	const found = newest(
		await git(["ls-remote", engine.repo, kind === "branch" ? `refs/heads/${name}` : "refs/tags/*"], {
			signal,
		}),
		engine.follow,
	);
	if (!found) throw new Failed(`The repository has no ${kind} that matches ${name}.`);
	return found;
}

const inWords = (problem: string, repo: string) => {
	if (/could not resolve host|couldn't connect|connection|timed out|stopped/i.test(problem))
		return "Couldn't reach the repository. Check the internet connection, then try again.";
	if (/not found|could not read username|authentication|403|404/i.test(problem))
		return `There is no public repository at ${repo}.`;
	return problem.trim().slice(0, 300);
};

/** Commits only: no folders or files. All of llama.cpp's history is about 14 MB this way. */
async function readNews(
	hub: Hub,
	engine: EngineRow,
	upstream: Head,
	signal: AbortSignal,
): Promise<{ news: News; at: string | null }> {
	const repo = join(engineFolder(hub, engine.id), "commits.git");
	if (!existsSync(join(repo, "HEAD"))) {
		mkdirSync(repo, { recursive: true });
		await git(["init", "--quiet", "--bare", repo], { signal });
	}
	const inRepo = (args: string[]) => git(args, { cwd: repo, signal });
	const has = (sha: string) =>
		// Without the address a partial copy can't ask for what it doesn't have, so this stays local.
		inRepo(["cat-file", "-e", `${sha}^{commit}`]).then(
			() => true,
			() => false,
		);
	if (!(await has(upstream.sha)))
		await inRepo(["fetch", "--quiet", "--no-tags", "--filter=tree:0", engine.repo, upstream.ref]);
	const current = engine.current_build
		? hub.db.get<BuildRow>("SELECT * FROM builds WHERE id = ?", engine.current_build)
		: undefined;
	const known = current && (await has(current.sha));
	const range = known ? [`${current.sha}..${upstream.sha}`] : [upstream.sha];
	const log = await inRepo(["log", "-n", "30", "--format=%H%x09%cI%x09%s", ...range, "--"]);
	const subjects = log
		.split("\n")
		.filter(Boolean)
		.map((line) => {
			const [sha = "", at = "", ...subject] = line.split("\t");
			return { sha, at, subject: subject.join(" ").slice(0, 200) };
		});
	const at = (await inRepo(["log", "-1", "--format=%cI", upstream.sha, "--"])).trim() || null;
	const count = known ? Number(await inRepo(["rev-list", "--count", ...range, "--"])) : null;
	return { news: { count, subjects: known ? subjects : subjects.slice(0, 5) }, at };
}

const checking = new WeakMap<Hub, Map<string, Promise<void>>>();

/** Asks upstream what is new. Failing is written down, not thrown. Asking twice at once asks once. */
export function check(hub: Hub, id: string): Promise<void> {
	let running = checking.get(hub);
	if (!running) {
		const started = new Map<string, Promise<void>>();
		running = started;
		checking.set(hub, started);
		hub.onClose(() => Promise.all(started.values()));
	}
	const already = running.get(id);
	if (already) return already;
	const work = (async () => {
		const signal = AbortSignal.any([hub.closing, AbortSignal.timeout(180_000)]);
		const engine = engineRow(hub, id);
		try {
			const upstream = await head(engine, signal);
			const { news, at } = await readNews(hub, engine, upstream, signal);
			if (signal.aborted) return;
			hub.db.run(
				// Only if it still follows the same thing: a person may have changed it meanwhile.
				`UPDATE engines SET upstream_sha = ?, upstream_label = ?, upstream_at = ?, news = ?, checked_at = ?, check_error = NULL
				WHERE id = ? AND follow = ?`,
				upstream.sha,
				upstream.label,
				at,
				JSON.stringify(news),
				hub.now().toISOString(),
				id,
				engine.follow,
			);
		} catch (error) {
			if (hub.closing.aborted) return;
			const said = error instanceof Failed ? error.output || error.message : String(error);
			hub.db.run(
				"UPDATE engines SET checked_at = ?, check_error = ? WHERE id = ?",
				hub.now().toISOString(),
				inWords(said, engine.repo),
				id,
			);
		}
		hub.bus.tell("engines", id);
	})().finally(() => checking.get(hub)?.delete(id));
	running.set(id, work);
	return work;
}

/** The source of one commit, without history, in a new folder. */
export async function fetchSource(
	engine: EngineRow,
	build: Pick<BuildRow, "sha">,
	folder: string,
	options: { signal: AbortSignal; line: (text: string) => void },
) {
	rmSync(folder, { recursive: true, force: true });
	mkdirSync(folder, { recursive: true });
	await git(["init", "--quiet", folder], options);
	await git(["fetch", "--quiet", "--no-tags", "--depth", "1", engine.repo, build.sha], {
		...options,
		cwd: folder,
	});
	await git(["-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD"], {
		...options,
		cwd: folder,
	});
}
