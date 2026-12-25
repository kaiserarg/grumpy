import { createHash } from "node:crypto";
import {
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Look } from "./recall.ts";
import type { Id, State } from "./types.ts";

const KEEP = 30 * 24 * 3600_000;

/**
 * What each run knew when it last looked, in a small file per run. The log can't tell: which state a piece had
 * then also depends on uncommitted work. It is only a memory aid, and can be deleted.
 */
export class Looks {
	#dir: string;
	#swept = false;
	constructor(common: string) {
		this.#dir = join(common, "crosstie", "looks");
	}
	// A run's name comes from the caller, so it doesn't become a path.
	#file(run: string) {
		return join(this.#dir, `${createHash("sha256").update(run).digest("hex").slice(0, 32)}.json`);
	}

	read(run: string): Look | null {
		try {
			const kept = JSON.parse(readFileSync(this.#file(run), "utf8")) as {
				states: Partial<Record<State, Id[]>>;
				shown: Id[];
			};
			const states = new Map<Id, State>();
			for (const [state, ids] of Object.entries(kept.states))
				for (const id of ids) states.set(id, state as State);
			return { states, shown: new Set(kept.shown) };
		} catch {
			return null;
		}
	}

	write(run: string, look: Look) {
		const states: Partial<Record<State, Id[]>> = {};
		for (const [id, state] of look.states) {
			states[state] ??= [];
			states[state].push(id);
		}
		mkdirSync(this.#dir, { recursive: true });
		const file = this.#file(run);
		const next = `${file}.${process.pid}`;
		writeFileSync(next, JSON.stringify({ states, shown: [...look.shown] }));
		renameSync(next, file);
		this.#sweep();
	}

	#sweep() {
		if (this.#swept) return;
		this.#swept = true;
		for (const name of readdirSync(this.#dir)) {
			const file = join(this.#dir, name);
			try {
				if (Date.now() - statSync(file).mtimeMs > KEEP) unlinkSync(file);
			} catch {
				// Another process swept it first.
			}
		}
	}
}
