import { homedir } from "node:os";
import { join } from "node:path";
import type { WorkerName } from "../shared/board.ts";
import { workers } from "./agents/index.ts";
import type { Worker } from "./board/worker.ts";
import { Bus } from "./bus.ts";
import { Db } from "./db.ts";
import type { Adapter } from "./providers/adapter.ts";
import { anthropic } from "./providers/anthropic.ts";
import { openai } from "./providers/openai.ts";
import { Secrets } from "./secrets.ts";

/** What every part of the server is handed. One per process; tests make their own. */
export type Hub = {
	db: Db;
	bus: Bus;
	secrets: Secrets;
	/** Where the hub keeps things: database, engines, model files, worktrees. */
	home: string;
	adapters: Record<"anthropic" | "openai", Adapter>;
	/** Who can work on the board's tasks. */
	workers: Partial<Record<WorkerName, Worker>>;
	/** Replaceable in tests. */
	now: () => Date;
	/** From 0 to 1. The router tries alternatives by it; tests hold it at 0.5, which tries nothing. */
	random: () => number;
	/** Aborted when the hub shuts down. Long work (builds, agents, downloads) must stop on it. */
	closing: AbortSignal;
	close: () => Promise<void>;
	/** Run at close, last added first. */
	onClose: (work: () => unknown) => void;
};

export const homeFolder = () => process.env.ROUNDHOUSE_HOME ?? join(homedir(), ".roundhouse");

export function openHub(
	options: {
		home?: string;
		memory?: boolean;
		adapters?: Partial<Hub["adapters"]>;
		workers?: Hub["workers"];
		now?: () => Date;
		random?: () => number;
	} = {},
): Hub {
	const home = options.home ?? homeFolder();
	const db = new Db(options.memory ? ":memory:" : join(home, "roundhouse.db"));
	const controller = new AbortController();
	const closers: (() => unknown)[] = [];
	return {
		db,
		bus: new Bus(),
		secrets: new Secrets(options.memory ? null : join(home, "master.key")),
		home,
		adapters: { anthropic, openai, ...options.adapters },
		workers: options.workers ?? workers,
		now: options.now ?? (() => new Date()),
		random: options.random ?? Math.random,
		closing: controller.signal,
		onClose: (work) => closers.push(work),
		async close() {
			controller.abort();
			for (const work of closers.reverse()) await work();
			db.close();
		},
	};
}
