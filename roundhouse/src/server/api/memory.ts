import { existsSync } from "node:fs";
import { type Crosstie, open } from "crosstie";
import { Hono } from "hono";
import { validator } from "hono/validator";
import type { z } from "zod";
import {
	type ListedProject,
	type MemoryProject,
	NewPiece,
	type PieceDetail,
	type Proof,
	Refusal,
	type Stands,
	Withdrawal,
} from "../../shared/memory.ts";
import { run } from "../agents/sandbox.ts";
import { treePath } from "../board/worktrees.ts";
import type { Hub } from "../hub.ts";
import { isKnown, lineOf, memoryOf, person, projects } from "../memory/memories.ts";

/** Crosstie says in plain words why it refuses something, and a person can act on that. */
class Refused extends Error {
	readonly status: 400 | 404;
	constructor(message: string, status: 400 | 404 = 400) {
		super(message);
		this.status = status;
	}
}
const told = async <T>(work: Promise<T>): Promise<T> => {
	try {
		return await work;
	} catch (error) {
		throw new Refused(error instanceof Error ? error.message : String(error));
	}
};

const json = <T extends z.ZodType>(schema: T) =>
	validator("json", (value): z.output<T> => {
		const input = schema.safeParse(value);
		if (!input.success) throw new Refused(input.error.issues[0]!.message);
		return input.data;
	});
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
/** A commit that the page asks about, or nothing for the folder as it is. */
const commit = validator("query", (query): { at?: string } => {
	const at = one(query.at);
	if (at !== undefined && !/^[0-9a-f]{40,64}$/.test(at)) throw new Refused("That isn't a commit.");
	return at ? { at } : {};
});

const branch = validator("query", (query): { branch?: string } => {
	const name = one(query.branch);
	return name ? { branch: name } : {};
});
const target = validator("query", (query): { piece?: string; run?: string } => {
	const [piece, run] = [one(query.piece), one(query.run)];
	if (!piece && !run) throw new Refused("Say which piece or which run.");
	return piece ? { piece } : { run };
});

export const memoryRoutes = (hub: Hub) => {
	const project = (id: string): MemoryProject => {
		const found = projects(hub).find((one) => one.id === id);
		if (!found) throw new Refused("There is no such project.", 404);
		return found;
	};
	const memory = (id: string): Promise<Crosstie> => told(memoryOf(hub, project(id)));

	const routes = new Hono()
		.get("/", async (c) => {
			const list = projects(hub).map(async (one): Promise<ListedProject> => {
				const here = existsSync(one.path);
				return { ...one, here, known: here && (await isKnown(one.path)) };
			});
			return c.json(await Promise.all(list));
		})
		.get("/:project/line", branch, async (c) => {
			const { path } = project(c.req.param("project"));
			const line = await told(lineOf(path, c.req.valid("query").branch));
			if (!line) throw new Refused("That branch is gone.", 404);
			return c.json(line);
		})
		.get("/:project/pieces", async (c) => {
			const standing = await told((await memory(c.req.param("project"))).standing());
			return c.json(standing.map(({ piece }) => piece));
		})
		.get("/:project/stands", commit, async (c) => {
			const { at } = c.req.valid("query");
			const standing = await told((await memory(c.req.param("project"))).standing(at));
			const stands: Stands = {};
			for (const { piece, state, because, cause, confirmed } of standing) {
				stands[piece.id] = { state, because, pieces: cause?.pieces, confirmed: confirmed?.on };
			}
			return c.json(stands);
		})
		/** What the runs of one task learned, as it stands now. `task` is its number in the project. */
		.get("/:project/tasks/:task", async (c) => {
			const { project: id, task } = c.req.param();
			// Until it lands, what it learned is about its own copy of the code, not the person's.
			const copy = /^\d+$/.test(task) ? treePath(hub, project(id).id, task) : "";
			const there = copy && existsSync(copy) ? await open(copy).catch(() => null) : null;
			const standing = await told((there ?? (await memory(id))).standing()).finally(() => there?.close());
			const mine = standing.filter(({ piece }) => piece.by.task === task);
			return c.json(mine.map(({ piece, state, because }) => ({ piece, state, because })));
		})
		.get("/:project/pieces/:piece", commit, async (c) => {
			const crosstie = await memory(c.req.param("project"));
			const { at } = c.req.valid("query");
			const shown = await told(crosstie.show(c.req.param("piece"), at));
			if (!shown) throw new Refused("There is no such piece.", 404);
			const seen = new Set(shown.history.flatMap((event) => (event.t === "seen" ? event.run : [])));
			const detail: PieceDetail = {
				piece: shown.piece,
				code: await told(crosstie.code(shown.piece.id, at)),
				history: shown.history.filter(
					(event) => event.t !== "seen" && event.t !== "landed" && event.id !== shown.piece.id,
				) as PieceDetail["history"],
				seen: seen.size,
			};
			return c.json(detail);
		})
		.post("/:project/pieces", json(NewPiece), async (c) => {
			const crosstie = await memory(c.req.param("project"));
			const { why, proof, ...rest } = c.req.valid("json");
			const kept = await told(
				crosstie.remember({ ...rest, ...(why && { why }), ...(proof && { proof }), by: person }),
			);
			const conflicts = kept.status === "kept" ? kept.conflicts.map(({ piece }) => piece.id) : [];
			return c.json({ id: kept.piece.id, known: kept.status === "known", conflicts });
		})
		.post("/:project/pieces/:piece/confirm", async (c) => {
			const crosstie = await memory(c.req.param("project"));
			await told(crosstie.confirm(c.req.param("piece"), person, "person"));
			return c.json({ ok: true });
		})
		.post("/:project/pieces/:piece/refute", json(Refusal), async (c) => {
			const crosstie = await memory(c.req.param("project"));
			await told(crosstie.refute(c.req.param("piece"), c.req.valid("json").reason, person));
			return c.json({ ok: true });
		})
		/** The person saw the command and pressed the button, so it may also run where there is no sandbox. */
		.post("/:project/pieces/:piece/prove", async (c) => {
			const crosstie = await memory(c.req.param("project"));
			const [ran] = await told(
				crosstie.prove(
					async (command, cwd) => {
						const { code, output, ended } = await run(hub, { command, root: cwd, unsandboxed: true });
						return {
							code: code ?? -1,
							output: ended === "timeout" ? `${output}\nStopped after 2 minutes.` : output,
						};
					},
					[c.req.param("piece")],
				),
			);
			if (!ran) throw new Refused("There is no such piece.", 404);
			const proof: Proof = { result: ran.result, output: ran.output };
			return c.json(proof);
		})
		/** What a withdrawal would do. Changes nothing. */
		.get("/:project/falls", target, async (c) => {
			const crosstie = await memory(c.req.param("project"));
			const { piece, run: byRun } = c.req.valid("query");
			return c.json(await told(crosstie.withdrawing(piece ? { piece } : { run: byRun! })));
		})
		.post("/:project/withdraw", json(Withdrawal), async (c) => {
			const { reason, ...what } = c.req.valid("json");
			const crosstie = await memory(c.req.param("project"));
			return c.json({ gone: await told(crosstie.withdraw(what, reason, person)) });
		});
	routes.onError((error, c) => {
		if (error instanceof Refused) return c.json({ error: error.message }, error.status);
		throw error;
	});
	return routes;
};
