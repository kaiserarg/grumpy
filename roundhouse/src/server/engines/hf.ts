// Hugging Face's public API: search, a repository's files, and a file's head. Its answers are untrusted.
import { z } from "zod";
import type { Repo } from "../../shared/local.ts";
import { BadFile, readShape, type Shape } from "./gguf.ts";

const base = () => (process.env.HF_ENDPOINT ?? "https://huggingface.co").replace(/\/+$/, "");

export class HubError extends Error {}

const repoName = /^[A-Za-z0-9][\w.-]{0,95}\/[A-Za-z0-9][\w.-]{0,95}$/;
export const isRepo = (repo: string) => repoName.test(repo) && !repo.includes("..");
/** A path inside a repository that is safe as a path here too. */
export const isFile = (file: string) =>
	file.length <= 400 &&
	/\.gguf$/i.test(file) &&
	file.split("/").every((part) => /^[\w+=,()@ -][\w.+=,()@ -]*$/.test(part));

const encode = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const fileUrl = (repo: string, revision: string, file: string) =>
	`${base()}/${repo}/resolve/${encodeURIComponent(revision)}/${encode(file)}`;

async function get(url: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
	const limit = AbortSignal.timeout(20_000);
	let answer: Response;
	try {
		answer = await fetch(url, { headers, signal: signal ? AbortSignal.any([signal, limit]) : limit });
	} catch {
		if (signal?.aborted) throw new HubError("Stopped.");
		throw new HubError("Hugging Face didn't answer. Is this machine online?");
	}
	if (answer.ok) return answer;
	void answer.body?.cancel();
	throw new HubError(refusal(answer.status));
}

export function refusal(status: number): string {
	if (status === 401 || status === 403) {
		return "Hugging Face wants a sign-in for this one. Download it in your browser, then add it as a file you have.";
	}
	if (status === 404) return "Hugging Face doesn't have this.";
	if (status === 429) return "Hugging Face says this machine asked too often. Try again in a few minutes.";
	return `Hugging Face answered with an error (${status}).`;
}

const Found = z.array(
	z.object({
		id: z.string(),
		downloads: z.number().catch(0),
		likes: z.number().catch(0),
		lastModified: z.string().nullable().catch(null),
		gated: z.union([z.boolean(), z.string()]).catch(false),
		gguf: z
			.object({
				architecture: z.string().nullable().catch(null),
				context_length: z.number().nullable().catch(null),
			})
			.nullable()
			.catch(null),
	}),
);

export async function search(text: string, signal?: AbortSignal): Promise<Repo[]> {
	const query = new URLSearchParams({ filter: "gguf", sort: "downloads", direction: "-1", limit: "30" });
	if (text) query.set("search", text);
	for (const field of ["gguf", "downloads", "likes", "gated", "lastModified"])
		query.append("expand[]", field);
	const found = Found.safeParse(await (await get(`${base()}/api/models?${query}`, signal)).json());
	if (!found.success) throw new HubError("Hugging Face's answer wasn't one we understand.");
	return found.data
		.filter((one) => isRepo(one.id))
		.map((one) => ({
			repo: one.id,
			downloads: one.downloads,
			likes: one.likes,
			updated: one.lastModified,
			architecture: one.gguf?.architecture ?? null,
			context: one.gguf?.context_length ?? null,
			gated: one.gated !== false,
		}));
}

export type RemotePart = { file: string; bytes: number; sha256: string };
export type RemoteFile = { file: string; quant: string | null; bytes: number; parts: RemotePart[] };
export type Listing = { revision: string; files: RemoteFile[] };

const Tree = z.array(
	z.object({
		type: z.string(),
		path: z.string(),
		size: z.number(),
		lfs: z.object({ oid: z.string(), size: z.number() }).optional(),
	}),
);

/** "Q4_K_M" from "Qwen3-8B-Q4_K_M.gguf" or "UD-Q4_K_XL/model-00001-of-00002.gguf". */
export function quantOf(file: string): string | null {
	const found =
		/(?:^|[-_./ ])((?:UD-)?(?:I?Q\d[A-Z0-9_]*|BF16|F16|F32|FP16|TQ\d_\d|MXFP4))(?=[-_./ ]|$)/i.exec(
			file.split("/").at(-1) ?? "",
		);
	return (
		(found ??
			/(?:^|[-_./ ])((?:UD-)?(?:I?Q\d[A-Z0-9_]*|BF16|F16))(?=[-_./ ]|$)/i.exec(file))?.[1]?.toUpperCase() ??
		null
	);
}

/** A repository's models, at one exact revision, so that a file can't change halfway through a download. */
export async function list(repo: string, signal?: AbortSignal): Promise<Listing> {
	const about = z
		.object({ sha: z.string().regex(/^[0-9a-f]{40}$/) })
		.safeParse(await (await get(`${base()}/api/models/${repo}?expand[]=sha`, signal)).json());
	if (!about.success) throw new HubError("Hugging Face's answer wasn't one we understand.");
	const revision = about.data.sha;
	const entries: z.infer<typeof Tree> = [];
	let next: string | null = `${base()}/api/models/${repo}/tree/${revision}?recursive=true`;
	for (let page = 0; next && page < 10; page++) {
		const answer: Response = await get(next, signal);
		const tree = Tree.safeParse(await answer.json());
		if (!tree.success) throw new HubError("Hugging Face's answer wasn't one we understand.");
		entries.push(...tree.data);
		const link: string | undefined = /<([^>]+)>;\s*rel="next"/.exec(answer.headers.get("link") ?? "")?.[1];
		next =
			link && new URL(link, base()).origin === new URL(base()).origin ? new URL(link, base()).href : null;
	}
	const whole = new Map<string, RemotePart>();
	for (const { type, path, size, lfs } of entries) {
		if (type !== "file" || !isFile(path) || !lfs || !/^[0-9a-f]{64}$/.test(lfs.oid)) continue;
		// Helpers of a model, not models: image projectors, importance data, drafts.
		if (/(^|[-_./])(mmproj|imatrix)/i.test(path)) continue;
		whole.set(path, { file: path, bytes: lfs.size ?? size, sha256: lfs.oid });
	}
	const files: RemoteFile[] = [];
	for (const part of whole.values()) {
		const names = partNames(part.file);
		if (names[0] !== part.file) continue;
		const parts = names.map((name) => whole.get(name));
		if (parts.some((one) => !one)) continue;
		const all = parts as RemotePart[];
		files.push({
			file: part.file,
			quant: quantOf(part.file),
			bytes: all.reduce((sum, one) => sum + one.bytes, 0),
			parts: all,
		});
	}
	files.sort((a, b) => a.bytes - b.bytes);
	return { revision, files };
}

/** Every part's name, for a model that comes in several files. */
export function partNames(file: string): string[] {
	const split = /^(.*-)(\d{5})-of-(\d{5})(\.gguf)$/i.exec(file);
	if (!split) return [file];
	const count = Math.min(Number(split[3]), 999);
	return Array.from(
		{ length: count },
		(_, i) => `${split[1]}${String(i + 1).padStart(5, "0")}-of-${split[3]}${split[4]}`,
	);
}

/** What a model is, from the first megabytes of its file. */
export async function remoteShape(
	repo: string,
	revision: string,
	file: string,
	signal?: AbortSignal,
): Promise<Shape> {
	const url = fileUrl(repo, revision, file);
	return readShape(
		async (offset, length) => {
			const answer = await get(url, signal, { range: `bytes=${offset}-${offset + length - 1}` });
			if (answer.status !== 206) {
				void answer.body?.cancel();
				throw new BadFile("Hugging Face didn't send the part we asked for.");
			}
			return Buffer.from(await answer.arrayBuffer());
		},
		null,
		4 << 20,
	);
}
