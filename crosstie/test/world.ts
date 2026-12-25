import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import { idOf } from "../src/events.ts";
import { Git } from "../src/git.ts";
import { openStanding, type Standings, type TieReader } from "../src/standing.ts";
import type { Event, Standing, Tie } from "../src/types.ts";
import { by, repo, sh } from "./repo.ts";

/** A symbol is a line that starts with its name, so the tests here say what they are about. */
function textOf(file: string, symbol?: string): string | null {
	if (symbol === undefined) return file;
	return file.split("\n").find((line) => line.startsWith(`${symbol} `)) ?? null;
}
function lineTies(git: Git): TieReader {
	const has = async (tie: Tie, blob: string) => {
		const found = await git.read(blob);
		return found !== null && textOf(found.data.toString(), tie.symbol) === tie.hash;
	};
	return {
		has,
		check: (items, at) =>
			Promise.all(
				items.map(async ({ tie }) => {
					if (at) {
						const found = await git.info(`${at}:${tie.path}`);
						if (!found) return { state: "gone" as const };
						return { state: (await has(tie, found.oid)) ? ("same" as const) : ("changed" as const) };
					}
					try {
						const file = readFileSync(join(git.root, tie.path), "utf8");
						return {
							state: textOf(file, tie.symbol) === tie.hash ? ("same" as const) : ("changed" as const),
						};
					} catch {
						return { state: "gone" as const };
					}
				}),
			),
	};
}

type More = { ties?: string[]; from?: string[]; replaces?: string[]; slot?: string; value?: string };

/** A repository, and what agents learned in it. */
export class World {
	root: string;
	events: Event[] = [];
	#open: { git: Git; standings: Standings } | undefined;
	#clock = Date.now() - 1_000_000;

	constructor(files: Record<string, string> = { "app.txt": "port 8787\nhost local\n" }) {
		this.root = repo(files);
	}
	git = (...args: string[]) => sh(this.root, ...args);
	head = () => this.git("rev-parse", "HEAD");
	write(path: string, text: string) {
		mkdirSync(dirname(join(this.root, path)), { recursive: true });
		writeFileSync(join(this.root, path), text);
	}
	commit(message: string, files: Record<string, string> = {}) {
		for (const [path, text] of Object.entries(files)) this.write(path, text);
		this.git("add", "-A");
		this.git("commit", "-q", "--allow-empty", "-m", message);
		return this.head();
	}

	add(event: object): string {
		this.#clock += 1000;
		const full = { on: new Date(this.#clock).toISOString(), by, ...event };
		const id = idOf(full);
		this.events.push({ ...full, id } as Event);
		return id;
	}
	ties(names: string[]): Tie[] {
		return names.map((name) => {
			const [path, symbol] = name.split("#") as [string, string?];
			const hash = textOf(readFileSync(join(this.root, path), "utf8"), symbol);
			if (hash === null) throw new Error(`No ${name}`);
			return { path, ...(symbol && { symbol }), hash };
		});
	}
	at() {
		try {
			return this.head();
		} catch {
			return "";
		}
	}
	learn(claim: string, { ties = [], from = [], ...more }: More = {}, extra: object = {}) {
		const piece = { t: "piece", kind: "fact", claim, ties: this.ties(ties), from, at: this.at() };
		return this.add({ ...piece, ...more, ...extra });
	}
	confirm(piece: string, ties: string[] = [], extra: object = {}) {
		return this.add({ t: "confirm", piece, ties: this.ties(ties), at: this.at(), how: "read", ...extra });
	}
	refute(piece: string, extra: object = {}) {
		return this.add({ t: "refute", piece, reason: "I tried it", at: this.at(), ...extra });
	}

	async open(root = this.root) {
		const git = await Git.open(root);
		const standings = openStanding(git, lineTies(git));
		onTestFinished(() => {
			standings.close();
			git.close();
		});
		return { git, standings };
	}
	async standing(at?: string): Promise<Standing[]> {
		this.#open ??= await this.open();
		return this.#open.standings.at(this.events, at);
	}
	async one(id: string, at?: string) {
		return (await this.standing(at)).find((s) => s.piece.id === id)!;
	}
	async state(id: string, at?: string) {
		return (await this.one(id, at)).state;
	}
}
