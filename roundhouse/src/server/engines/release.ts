// The project's own ready-made program, for a machine that has no compiler, or a person who won't wait.
import { createHash } from "node:crypto";
import { chmodSync, createWriteStream, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { EngineProblem, type EngineRow } from "./builds.ts";
import { cleanEnv, Failed, run } from "./process.ts";
import type { Recipe } from "./recipe.ts";
import { git, newest, tagMatcher } from "./upstream.ts";

/** Replaceable in tests. */
export const github = { api: "https://api.github.com", web: "https://github.com" };

const Releases = z.array(
	z.object({
		tag_name: z.string(),
		draft: z.boolean(),
		assets: z.array(
			z.object({
				name: z.string(),
				size: z.number().int().positive().max(4e9),
				digest: z.string().nullish(),
				browser_download_url: z.url(),
			}),
		),
	}),
);
export type Release = { tag: string; file: string; url: string; bytes: number; sha256: string };

const place = (repo: string) =>
	repo.startsWith(`${github.web}/`)
		? /^([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(repo.slice(github.web.length + 1))?.slice(1, 3)
		: undefined;

/** Whether this engine could have one: only GitHub says the checksum of what it serves. */
export const mayHaveRelease = (engine: Pick<EngineRow, "repo">, recipe: Recipe) =>
	place(engine.repo) !== undefined && recipe.releases().length > 0;

/** The newest release with a file for this machine and a checksum. `tag` asks for that one. */
export async function findRelease(
	engine: EngineRow,
	recipe: Recipe,
	signal: AbortSignal,
	tag?: string,
): Promise<Release> {
	const [owner, repo] = place(engine.repo) ?? [];
	if (!owner || !repo) throw new EngineProblem("Only repositories on GitHub have releases that can be used.");
	let releases: z.infer<typeof Releases>;
	try {
		const response = await fetch(`${github.api}/repos/${owner}/${repo}/releases?per_page=30`, {
			headers: { accept: "application/vnd.github+json", "user-agent": "roundhouse" },
			signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
		});
		if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
		releases = Releases.parse(await response.json());
	} catch (error) {
		const why = error instanceof z.ZodError ? "GitHub's answer made no sense" : (error as Error).message;
		throw new EngineProblem(`Couldn't read the project's releases (${why}). Try again in a minute.`);
	}
	const wanted = tag
		? (name: string) => name === tag
		: engine.follow.startsWith("tag:")
			? (name: string) => tagMatcher(engine.follow.slice(4)).test(name)
			: () => true;
	for (const release of releases) {
		if (release.draft || !wanted(release.tag_name)) continue;
		for (const ending of recipe.releases()) {
			const asset = release.assets.find((one) => one.name.endsWith(ending) && recipe.release.test(one.name));
			const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest ?? "")?.[1];
			if (asset && sha256)
				return {
					tag: release.tag_name,
					file: asset.name,
					url: asset.browser_download_url,
					bytes: asset.size,
					sha256,
				};
		}
	}
	throw new EngineProblem("The project has no ready-made release with a checksum for this kind of machine.");
}

/** Which commit a release was made from. */
export async function releaseCommit(engine: EngineRow, tag: string, signal: AbortSignal) {
	const output = await git(["ls-remote", engine.repo, `refs/tags/${tag}`, `refs/tags/${tag}^{}`], { signal });
	const found = /^[\w./-]+$/.test(tag) ? newest(output, `tag:${tag}`) : null;
	if (!found) throw new Failed(`The repository has no tag ${tag}.`);
	return found.sha;
}

/** Downloads, compares the checksum, and only then unpacks into `folder`. Returns the file too, where that was kept. */
export async function unpackRelease(
	release: Release,
	recipe: Recipe,
	folder: string,
	options: { signal: AbortSignal; line: (text: string) => void; progress: (part: number) => void },
) {
	rmSync(folder, { recursive: true, force: true });
	const bin = join(folder, "bin");
	mkdirSync(bin, { recursive: true });
	const file = join(folder, "release.download");
	options.line(`Downloading ${release.file} (${Math.round(release.bytes / 1e6)} MB)`);
	const response = await fetch(release.url, {
		headers: { "user-agent": "roundhouse" },
		signal: options.signal,
	});
	if (!response.ok || !response.body) throw new Failed(`The download answered ${response.status}.`);
	const hash = createHash("sha256");
	let got = 0;
	await pipeline(
		Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]),
		async function* (chunks: AsyncIterable<Buffer>) {
			for await (const chunk of chunks) {
				got += chunk.length;
				if (got > release.bytes) throw new Failed("The download is larger than the project says it is.");
				hash.update(chunk);
				options.progress(got / release.bytes);
				yield chunk;
			}
		},
		createWriteStream(file),
		{ signal: options.signal },
	);
	const sum = hash.digest("hex");
	if (sum !== release.sha256)
		throw new Failed("The download doesn't match the checksum on GitHub, so it was thrown away. Try again.");
	options.line(`Checksum is right: ${sum}`);
	if (recipe.releaseIs === "file") {
		// Its name says what it is to the program that installs it, so it stays, and it can't lead anywhere else.
		if (!/^\w[\w.+-]*$/.test(release.file))
			throw new Failed("The release's file has a name that isn't safe.");
		const kept = join(bin, release.file);
		renameSync(file, kept);
		return { bin, file: kept };
	}
	if (recipe.releaseIs === "program") {
		renameSync(file, join(bin, recipe.server));
		chmodSync(join(bin, recipe.server), 0o755);
		return { bin, file };
	}
	await run("tar", ["-xzf", file, "-C", bin, "--strip-components=1"], {
		signal: options.signal,
		line: options.line,
		env: cleanEnv(),
	});
	rmSync(file);
	let server: string;
	try {
		server = realpathSync(join(bin, recipe.server));
	} catch {
		throw new Failed(`There is no ${recipe.server} in the release.`);
	}
	if (!server.startsWith(realpathSync(bin) + sep)) throw new Failed("The release points outside its folder.");
	return { bin, file };
}
