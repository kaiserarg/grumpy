// The model files on this machine: found on Hugging Face and downloaded, or already here. Each one that is ready is
// a model of the provider "engine", which runner.ts runs.
import { createHash, type Hash } from "node:crypto";
import { createReadStream, existsSync, rmSync, statSync } from "node:fs";
import { mkdir, open, realpath, rename, rm, stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import type { Format } from "../../shared/engine.ts";
import type { FileChange, Fit, LocalFile, Machine, Repo, RepoFile } from "../../shared/local.ts";
import type { Hub } from "../hub.ts";
import { saveModel } from "../providers/models.ts";
import { checkArgs } from "./args.ts";
import { recipes } from "./catalogue.ts";
import { fit, goodContext, size } from "./fit.ts";
import { nameOf, readModel } from "./folder.ts";
import { BadFile, readShapeOf, type Shape } from "./gguf.ts";
import * as hf from "./hf.ts";
import { machine } from "./machine.ts";
import { idleMinutes, type Runnable, Runner } from "./runner.ts";

export const provider = "engine";

type Row = {
	id: string;
	repo: string | null;
	file: string;
	path: string;
	bytes: number;
	state: LocalFile["state"];
	got: number;
	error: string | null;
	engine: string | null;
	pinned_build: string | null;
	args: string;
	context: number | null;
	meta: string | null;
};
type Meta = {
	quant: string | null;
	/** Left out: GGUF. */
	format?: Format;
	shape?: Shape;
	/** The context the hub picked for this machine, when a person didn't. */
	context?: number;
	revision?: string;
	parts?: hf.RemotePart[];
};

/** Something a person can act on, with the status to answer with. */
export class FileProblem extends Error {
	status: 400 | 404 | 409;
	constructor(message: string, status: 400 | 404 | 409 = 400) {
		super(message);
		this.status = status;
	}
}

/** Free space to leave on the disk. */
const spare = 1024 ** 3;
/** Files that go with a model but can't chat. */
const helpers = /^(clip|mmproj|.*bert.*|t5encoder|wavtokenizer.*|imatrix)$/i;

export class Files {
	readonly runner: Runner;
	#hub: Hub;
	#machine: () => Promise<Machine>;
	#downloads = new Map<string, { stop: AbortController; done: Promise<void> }>();
	#seen = new Map<string, { at: number; listing: hf.Listing; shapes: Map<string, Shape | null> }>();

	constructor(
		hub: Hub,
		options: { machine?: () => Promise<Machine>; restMs?: number; tickMs?: number } = {},
	) {
		this.#hub = hub;
		this.#machine = options.machine ?? machine;
		this.runner = new Runner(hub, { ...options, find: (id) => this.#runnable(id) });
		for (const { id } of hub.db.all<Row>("SELECT * FROM local_files WHERE state = 'downloading'")) {
			this.#begin(id);
		}
		hub.onClose(async () => {
			await Promise.all([...this.#downloads.values()].map(({ done }) => done));
		});
	}

	#row(id: string): Row {
		const row = this.#hub.db.get<Row>("SELECT * FROM local_files WHERE id = ?", id);
		if (!row) throw new FileProblem("There is no such file.", 404);
		return row;
	}

	#runnable(id: string): Runnable | undefined {
		const row = this.#hub.db.get<Row>("SELECT * FROM local_files WHERE id = ? AND state = 'ready'", id);
		const { shape, context, format = "gguf" } = meta(row);
		if (!row || !shape || !existsSync(row.path)) return;
		const model = this.#hub.db.get<{ label: string }>(
			"SELECT label FROM models WHERE id = ?",
			`${provider}/${id}`,
		);
		return {
			id,
			label: model?.label ?? id,
			path: row.path,
			bytes: row.bytes,
			shape,
			context: row.context ?? context ?? 4096,
			args: JSON.parse(row.args) as string[],
			engine: row.engine,
			pinnedBuild: row.pinned_build,
			format,
		};
	}

	async all(): Promise<{ machine: Machine; files: LocalFile[]; idleMinutes: number }> {
		const on = await this.#machine();
		const labels = new Map(
			this.#hub.db
				.all<{ id: string; label: string }>("SELECT id, label FROM models WHERE provider = ?", provider)
				.map((row) => [row.id, row.label]),
		);
		const files = this.#hub.db
			.all<Row>("SELECT * FROM local_files ORDER BY created_at DESC")
			.map((row) => this.#show(row, on, labels.get(`${provider}/${row.id}`)));
		return { machine: on, files, idleMinutes: idleMinutes(this.#hub) };
	}

	async one(id: string): Promise<LocalFile> {
		const { files } = await this.all();
		const found = files.find((file) => file.id === id);
		if (!found) throw new FileProblem("There is no such file.", 404);
		return found;
	}

	#show(row: Row, on: Machine, label?: string): LocalFile {
		const { quant, shape, context, format = "gguf" } = meta(row);
		const args = JSON.parse(row.args) as string[];
		const gone = row.state === "ready" && !existsSync(row.path);
		let fits: Fit | null = null;
		if (shape)
			fits = fit(
				shape,
				row.bytes,
				row.context ?? context ?? goodContext(shape, row.bytes, on, args),
				on,
				args,
			);
		return {
			id: row.id,
			label: label ?? title(row.file, shape, quant),
			repo: row.repo,
			file: row.file,
			path: row.path,
			bytes: row.bytes,
			got: row.got,
			state: gone ? "failed" : row.state,
			error: gone ? `The file isn't at ${row.path} any more.` : row.error,
			quant,
			format,
			architecture: shape?.architecture ?? null,
			maxContext: shape?.context || null,
			context: row.context,
			engine: row.engine,
			pinnedBuild: row.pinned_build,
			args,
			fit: fits,
			run: this.runner.state(row.id),
		};
	}

	search(text: string, signal?: AbortSignal): Promise<Repo[]> {
		return hf.search(text, signal);
	}

	/** A repository's models, each with whether it fits this machine, from the first megabytes of one file. */
	async repo(repo: string, signal?: AbortSignal): Promise<RepoFile[]> {
		if (!hf.isRepo(repo)) throw new FileProblem("That isn't a repository's name. It looks like owner/name.");
		const { listing, shapes } = await this.#listing(repo, signal);
		// The same model in several sizes has one shape. A few repositories hold several models.
		const kinds = new Map<string, string>();
		for (const { file } of listing.files) if (!kinds.has(family(file))) kinds.set(family(file), file);
		await Promise.all(
			[...kinds].slice(0, 6).map(async ([kind, file]) => {
				if (shapes.has(kind)) return;
				const shape = await hf.remoteShape(repo, listing.revision, file, signal).catch((error) => {
					if (error instanceof BadFile) return null;
					return undefined;
				});
				if (shape !== undefined) shapes.set(kind, shape);
			}),
		);
		const on = await this.#machine();
		const have = new Map(
			this.#hub.db
				.all<Row>("SELECT * FROM local_files WHERE repo = ?", repo)
				.map((row) => [row.file, row.id]),
		);
		return listing.files.map(({ file, quant, bytes, parts }) => {
			const shape = shapes.get(family(file));
			return {
				file,
				quant,
				bytes,
				parts: parts.length,
				fit: shape ? fit(shape, bytes, goodContext(shape, bytes, on), on) : null,
				have: have.get(file) ?? null,
			};
		});
	}

	async #listing(repo: string, signal?: AbortSignal) {
		const seen = this.#seen.get(repo);
		if (seen && Date.now() - seen.at < 10 * 60_000) return seen;
		const fresh = { at: Date.now(), listing: await hf.list(repo, signal), shapes: new Map() };
		this.#seen.set(repo, fresh);
		if (this.#seen.size > 50) this.#seen.delete(this.#seen.keys().next().value!);
		return fresh;
	}

	/** Starts a download and returns the file's id. It goes on when the hub starts again. */
	async download(repo: string, file: string): Promise<string> {
		if (!hf.isRepo(repo)) throw new FileProblem("That isn't a repository's name. It looks like owner/name.");
		if (!hf.isFile(file)) throw new FileProblem("That isn't the name of a GGUF file.");
		const { listing } = await this.#listing(repo);
		const wanted = listing.files.find((one) => one.file === file);
		if (!wanted) throw new FileProblem("This repository has no such model file.", 404);
		const before = this.#hub.db.get<Row>("SELECT * FROM local_files WHERE repo = ? AND file = ?", repo, file);
		if (before) throw new FileProblem("This file is on the list already.", 409);
		const root = resolve(this.#hub.home, "models");
		const path = resolve(root, repo, file);
		if (!path.startsWith(root + sep)) throw new FileProblem("That isn't the name of a GGUF file.");
		await roomFor(root, wanted.bytes);
		const id = this.#add({
			repo,
			file,
			path,
			bytes: wanted.bytes,
			state: "downloading",
			meta: { quant: wanted.quant, revision: listing.revision, parts: wanted.parts },
		});
		this.#begin(id);
		return id;
	}

	/** Goes on with a download that failed, from where it was. */
	async retry(id: string) {
		const row = this.#row(id);
		if (row.state !== "failed" || !meta(row).parts) throw new FileProblem("Nothing to try again here.", 409);
		await roomFor(resolve(this.#hub.home, "models"), row.bytes - row.got);
		this.#hub.db.run("UPDATE local_files SET state = 'downloading', error = NULL WHERE id = ?", id);
		this.#begin(id);
	}

	/** A file that is on this machine already. It stays where it is, and removing it here never deletes it. */
	async own(given: string): Promise<string> {
		const written = given.trim().replace(/^~(?=\/|$)/, homedir());
		if (!isAbsolute(written)) throw new FileProblem("Give the whole path, starting with /.");
		const path = await realpath(written).catch(() => {
			throw new FileProblem(`There is no file at ${written}.`);
		});
		const same = this.#hub.db.get<Row>("SELECT * FROM local_files WHERE path = ?", path);
		if (same) return same.id;
		const kind = await stat(path);
		const { shape, bytes, format } =
			kind.isFile() && !/\.(basalt|json)$/i.test(path)
				? { bytes: await wholeSize(path), shape: await this.#shape(path), format: "gguf" as const }
				: await readModel(path).catch((error) => {
						if (error instanceof BadFile) throw new FileProblem(error.message);
						throw new FileProblem("This can't be read. Check that you may open it.");
					});
		const on = await this.#machine();
		const quant = hf.quantOf(path.split(/[\\/]/).slice(-2).join("/"));
		const id = this.#add({
			repo: null,
			file: nameOf(path),
			path,
			bytes,
			state: "ready",
			meta: { quant, shape, format },
		});
		this.#model(id, on);
		return id;
	}

	async #shape(path: string): Promise<Shape> {
		let shape: Shape;
		try {
			shape = await readShapeOf(path);
		} catch (error) {
			if (error instanceof BadFile) throw new FileProblem(error.message);
			throw new FileProblem("This file can't be read. Check that you may open it.");
		}
		if (helpers.test(shape.architecture) || !shape.layers) {
			throw new FileProblem(`This is a helper file (${shape.architecture}), not a model that can chat.`);
		}
		return shape;
	}

	#add(row: Pick<Row, "repo" | "file" | "path" | "bytes" | "state"> & { meta: Meta }): string {
		const stem = basename(row.file)
			.replace(/\.(gguf|basalt|json)$/i, "")
			.replace(/-\d{5}-of-\d{5}$/, "")
			.replace(/[^\w.-]+/g, "-")
			.replace(/^[^A-Za-z0-9]+/, "")
			.slice(0, 80);
		const name = stem || "model";
		let id = name;
		for (let n = 2; this.#hub.db.get("SELECT 1 FROM local_files WHERE id = ?", id); n++) id = `${name}-${n}`;
		this.#hub.db.run(
			`INSERT INTO local_files (id, repo, file, path, bytes, got, state, meta, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id,
			row.repo,
			row.file,
			row.path,
			row.bytes,
			row.state === "ready" ? row.bytes : 0,
			row.state,
			JSON.stringify(row.meta),
			this.#hub.now().toISOString(),
		);
		this.#hub.bus.tell("files", id);
		return id;
	}

	/** Makes or updates the model that people and the router see. saveModel keeps what a person corrected. */
	#model(id: string, on: Machine) {
		const row = this.#row(id);
		const known = meta(row);
		const { shape, quant } = known;
		if (!shape) return;
		const args = JSON.parse(row.args) as string[];
		const picked = goodContext(shape, row.bytes, on, args);
		this.#hub.db.run(
			"UPDATE local_files SET meta = ? WHERE id = ?",
			JSON.stringify({ ...known, context: picked } satisfies Meta),
			id,
		);
		this.#hub.db.run(
			`INSERT INTO providers (id, name, protocol, base_url, local, needs_key, health)
			VALUES (?, 'This machine', 'openai', 'http://127.0.0.1:0', 1, 0, 'ok') ON CONFLICT DO NOTHING`,
			provider,
		);
		saveModel(this.#hub, {
			id: `${provider}/${id}`,
			provider,
			name: id,
			label: title(row.file, shape, quant),
			context: row.context ?? picked,
			maxOutput: null,
			images: false,
			tools: shape.tools,
			thinking: shape.thinking,
			price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			tier: row.bytes < 8e9 ? 1 : row.bytes < 60e9 ? 2 : 3,
			enabled: true,
			edited: false,
		});
		this.#hub.bus.tell("models", `${provider}/${id}`);
	}

	async change(id: string, to: FileChange) {
		const on = await this.#machine();
		const row = this.#row(id);
		const { shape, format = "gguf" } = meta(row);
		const { db } = this.#hub;
		const engine = to.engine === undefined ? row.engine : to.engine;
		// A pinned build belongs to the engine that was chosen with it.
		const kept = to.engine === undefined || to.engine === row.engine ? row.pinned_build : null;
		const build = to.pinnedBuild === undefined ? kept : to.pinnedBuild;
		if (engine && !db.get("SELECT 1 FROM engines WHERE id = ?", engine)) {
			throw new FileProblem("There is no such engine.");
		}
		if (build) {
			const found = db.get<{ engine: string }>("SELECT engine FROM builds WHERE id = ?", build);
			if (!found || (engine && found.engine !== engine))
				throw new FileProblem("This engine has no such build.");
		}
		const runs = db.get<{ recipe: string; name: string }>(
			"SELECT recipe, name FROM engines WHERE id = coalesce(?, (SELECT engine FROM builds WHERE id = ?))",
			engine,
			build,
		);
		const recipe = runs && recipes.get(runs.recipe);
		if (recipe && !recipe.formats.includes(format))
			throw new FileProblem(
				`${runs.name} doesn't run this kind of model. It runs ${recipe.formats.map((one) => formatWords[one]).join(" and ")}.`,
			);
		let args = JSON.parse(row.args) as string[];
		if (to.args) {
			if (to.args.length && (recipe?.start || format !== "gguf"))
				throw new FileProblem("Only llama.cpp and its forks take settings like these.");
			const checked = checkArgs(to.args);
			if ("error" in checked) throw new FileProblem(checked.error);
			args = checked.args;
		}
		const context = to.context === undefined ? row.context : to.context;
		if (context && shape?.context && context > shape.context) {
			throw new FileProblem(`This model was made for ${shape.context.toLocaleString("en")} tokens at most.`);
		}
		db.run(
			"UPDATE local_files SET engine = ?, pinned_build = ?, context = ?, args = ? WHERE id = ?",
			engine,
			build,
			context,
			JSON.stringify(args),
			id,
		);
		this.#model(id, on);
		this.runner.changed(id);
	}

	/** Also how a download is cancelled. */
	async remove(id: string) {
		const row = this.#row(id);
		const download = this.#downloads.get(id);
		download?.stop.abort();
		await download?.done;
		await this.runner.stop(id);
		const root = resolve(this.#hub.home, "models") + sep;
		if (row.repo && row.path.startsWith(root)) {
			const folder = dirname(row.path);
			for (const name of hf.partNames(basename(row.path))) {
				rmSync(join(folder, name), { force: true });
				rmSync(join(folder, `${name}.part`), { force: true });
			}
		}
		this.#hub.db.run("DELETE FROM local_files WHERE id = ?", id);
		this.#hub.db.run("DELETE FROM models WHERE id = ?", `${provider}/${id}`);
		this.#hub.bus.tell("files", id);
		this.#hub.bus.tell("models", `${provider}/${id}`);
	}

	#begin(id: string) {
		const stop = new AbortController();
		const signal = AbortSignal.any([stop.signal, this.#hub.closing]);
		const done = this.#fetch(id, signal)
			.catch((error: NodeJS.ErrnoException) => {
				// Stopped: a cancel removes the row, and at closing it stays "downloading", to go on next time.
				if (signal.aborted) return;
				const known = error instanceof FileProblem || error instanceof hf.HubError;
				const words = known
					? error.message
					: error.code === "ENOSPC"
						? "The disk is full."
						: `It couldn't be saved (${error.code ?? error.message}).`;
				this.#hub.db.run("UPDATE local_files SET state = 'failed', error = ? WHERE id = ?", words, id);
				this.#hub.bus.tell("files", id);
			})
			.finally(() => this.#downloads.delete(id));
		this.#downloads.set(id, { stop, done });
	}

	async #fetch(id: string, signal: AbortSignal) {
		const row = this.#row(id);
		const { parts = [], revision = "main", quant } = meta(row);
		const folder = dirname(row.path);
		await mkdir(folder, { recursive: true });
		let before = 0;
		let told = 0;
		let saved = 0;
		const progress = (here: number) => {
			const now = Date.now();
			if (now - told < 400) return;
			told = now;
			const got = before + here;
			this.#hub.bus.tell("files", id, { got, bytes: row.bytes });
			if (now - saved > 3000) {
				saved = now;
				this.#hub.db.run("UPDATE local_files SET got = ? WHERE id = ?", got, id);
			}
		};
		for (const part of parts) {
			const path = join(folder, basename(part.file));
			const there = await stat(path).catch(() => null);
			// A part only gets its real name after its checksum was right.
			if (there?.size !== part.bytes) {
				await fetchPart(hf.fileUrl(row.repo!, revision, part.file), part, path, signal, progress);
			}
			before += part.bytes;
		}
		const shape = await this.#shape(row.path);
		const on = await this.#machine();
		signal.throwIfAborted();
		this.#hub.db.tx(() => {
			this.#hub.db.run(
				"UPDATE local_files SET state = 'ready', got = bytes, error = NULL, meta = ? WHERE id = ?",
				JSON.stringify({ quant, revision, parts, shape } satisfies Meta),
				id,
			);
			this.#model(id, on);
		});
		this.#hub.bus.tell("files", id);
	}
}

const formatWords: Record<Format, string> = {
	gguf: "GGUF files",
	safetensors: "folders of safetensors",
	mlx: "MLX folders",
	basalt: ".basalt files",
	strata: "models that Strata has set up",
};

/** The size of a GGUF model with all its parts, given the first. */
async function wholeSize(path: string): Promise<number> {
	const names = hf.partNames(basename(path));
	if (names[0] !== basename(path))
		throw new FileProblem(`This model comes in ${names.length} parts. Give the first one, ${names[0]}.`);
	let bytes = 0;
	for (const name of names) {
		const part = await stat(join(dirname(path), name)).catch(() => null);
		if (!part) throw new FileProblem(`This model comes in ${names.length} parts, and ${name} is missing.`);
		bytes += part.size;
	}
	return bytes;
}

const meta = (row: Row | undefined): Meta => (row?.meta ? (JSON.parse(row.meta) as Meta) : { quant: null });

const family = (file: string) => {
	const quant = hf.quantOf(file);
	const stem = basename(file).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, "");
	return quant ? stem.replace(new RegExp(quant, "i"), "") : stem;
};

function title(file: string, shape: Shape | undefined, quant: string | null) {
	const stem = basename(file).replace(/(-\d{5}-of-\d{5})?\.gguf$/i, "");
	const name = shape?.name ?? stem;
	return quant && !name.toUpperCase().includes(quant) ? `${name} ${quant}` : name;
}

async function roomFor(folder: string, bytes: number) {
	await mkdir(folder, { recursive: true });
	const disk = await statfs(folder);
	const free = disk.bavail * disk.bsize;
	if (free < bytes + spare) {
		throw new FileProblem(
			`This needs ${size(bytes)} on the disk, and ${size(free)} is free. The hub leaves ${size(spare)} for everything else.`,
			409,
		);
	}
}

/** One file, from where it was left, checked against the checksum that Hugging Face gives. */
async function fetchPart(
	url: string,
	part: hf.RemotePart,
	path: string,
	signal: AbortSignal,
	progress: (got: number) => void,
) {
	const partial = `${path}.part`;
	const file = await open(partial, existsSync(partial) ? "r+" : "w+", 0o600);
	try {
		let got = Math.min(statSync(partial).size, part.bytes);
		let hash = createHash("sha256");
		if (got) await feed(hash, partial, got, signal);
		const again = () => {
			got = 0;
			hash = createHash("sha256");
		};
		let failures = 0;
		while (got < part.bytes) {
			signal.throwIfAborted();
			const quiet = new AbortController();
			let timer = setTimeout(() => quiet.abort(), 60_000);
			try {
				const answer = await fetch(url, {
					headers: got ? { range: `bytes=${got}-` } : {},
					signal: AbortSignal.any([signal, quiet.signal]),
				});
				if (!answer.ok && answer.status !== 416) {
					void answer.body?.cancel();
					if (answer.status < 500 && answer.status !== 429) throw new hf.HubError(hf.refusal(answer.status));
					throw new Error(hf.refusal(answer.status));
				}
				const from = /^bytes (\d+)-/.exec(answer.headers.get("content-range") ?? "")?.[1];
				if (answer.status !== 206 || Number(from) !== got) again();
				if (answer.status === 416 || (answer.status === 206 && Number(from) !== got)) {
					void answer.body?.cancel();
					throw new Error("Hugging Face sent another part than the one asked for.");
				}
				for await (const chunk of answer.body!) {
					clearTimeout(timer);
					timer = setTimeout(() => quiet.abort(), 60_000);
					if (got + chunk.length > part.bytes) {
						throw new hf.HubError("Hugging Face sent more than it said the file has.");
					}
					let written = 0;
					while (written < chunk.length) {
						written += (await file.write(chunk, written, chunk.length - written, got + written)).bytesWritten;
					}
					hash.update(chunk);
					got += chunk.length;
					failures = 0;
					progress(got);
				}
				if (got < part.bytes) throw new Error("The connection ended early.");
			} catch (error) {
				if (
					signal.aborted ||
					error instanceof hf.HubError ||
					(error as NodeJS.ErrnoException).code === "ENOSPC"
				) {
					throw error;
				}
				if (++failures > 6) {
					throw new hf.HubError(
						"The connection to Hugging Face keeps breaking. Try again to go on from here.",
					);
				}
				await wait(Math.min(30_000, 250 * 2 ** failures), undefined, { signal });
			} finally {
				clearTimeout(timer);
			}
		}
		await file.truncate(part.bytes);
		if (hash.digest("hex") !== part.sha256) {
			await rm(partial, { force: true });
			throw new hf.HubError(
				"The file arrived damaged: its checksum is wrong. Try again to download it from the start.",
			);
		}
		await file.sync();
	} finally {
		await file.close();
	}
	await rename(partial, path);
}

async function feed(hash: Hash, path: string, length: number, signal: AbortSignal) {
	for await (const chunk of createReadStream(path, { end: length - 1, highWaterMark: 1 << 20, signal })) {
		hash.update(chunk as Buffer);
	}
}
