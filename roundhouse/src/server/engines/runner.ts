// Runs local models: one server per model, started when it is first needed and stopped after a while without use.
// Never two that don't fit into memory together: an idle one makes room, a busy one finishes its answer first.

import type { Format } from "../../shared/engine.ts";
import type { Machine, RunState } from "../../shared/local.ts";
import type { Hub } from "../hub.ts";
import { ProviderError } from "../providers/adapter.ts";
import { recovered } from "../router/rest.ts";
import { type Runnable as Build, buildFor, holdBuild } from "./builds.ts";
import { facts } from "./facts.ts";
import { budget, estimate, size } from "./fit.ts";
import type { Shape } from "./gguf.ts";
import { machine } from "./machine.ts";
import type { Want } from "./recipe.ts";
import { help, type LocalServer, reason, runFolder, startServer, sweep } from "./server.ts";

/** What the runner needs to know about a file. files.ts reads it from the database. */
export type Runnable = {
	id: string;
	label: string;
	path: string;
	bytes: number;
	shape: Shape;
	context: number;
	args: string[];
	engine: string | null;
	pinnedBuild: string | null;
	format: Format;
};

type One = {
	file: Runnable;
	build: string;
	server: LocalServer;
	need: number;
	state: "starting" | "on" | "stopping";
	/** Answers in progress. */
	uses: number;
	usedAt: number;
	since: string;
	/** We ended it, so its end isn't a crash. "replace": whoever waited for it gets the next one. */
	meant: null | "stop" | "replace";
};

/** `model`: what to call it in the request, when that isn't its id. */
export type Loan = { url: string; key: string; model?: string; release: () => void };

type Options = {
	/** Reads a file, or undefined when it isn't ready to run. */
	find: (id: string) => Runnable | undefined;
	machine?: () => Promise<Machine>;
	/** How long a model that failed rests before a request may try it again. */
	restMs?: number;
	tickMs?: number;
};

/** After how long without use a model leaves the memory. 0: never. */
export const idleMinutes = (hub: Hub) => hub.db.setting("local_idle_minutes", 15);

/** A second crash within this time marks the model as failed. */
const crashWindow = 10 * 60_000;

export class Runner {
	#hub: Hub;
	#options: Options;
	/** The server that new requests for a model go to. */
	#now = new Map<string, One>();
	/** Every process we have, with the ones that are finishing their last answers. */
	#all = new Set<One>();
	#starting = new Map<string, Promise<void>>();
	#failed = new Map<string, { why: string; at: number; build: string }>();
	#crashed = new Map<string, number>();
	#waiting = new Map<string, string>();
	/** Starts happen one after another, so two can't both take the last of the memory. */
	#turn: Promise<unknown> = Promise.resolve();
	#changed = new Set<() => void>();

	constructor(hub: Hub, options: Options) {
		this.#hub = hub;
		this.#options = options;
		const swept = sweep(runFolder(hub.home));
		this.#turn = swept.catch(() => {});
		const timer = setInterval(() => this.#rest(), options.tickMs ?? 15_000);
		timer.unref();
		const unlisten = hub.bus.listen((event) => {
			if (event.topic === "engines") void this.#follow();
		});
		hub.onClose(async () => {
			clearInterval(timer);
			unlisten();
			this.#tell();
			await this.#turn.catch(() => {});
			await Promise.all([...this.#all].map((one) => this.#end(one)));
		});
	}

	state(id: string): RunState {
		const one = this.#now.get(id) ?? [...this.#all].find((other) => other.file.id === id);
		const failed = this.#failed.get(id);
		const state = one?.state ?? (this.#starting.has(id) ? "starting" : failed ? "failed" : "off");
		return {
			state,
			why: state === "starting" ? (this.#waiting.get(id) ?? null) : state === "failed" ? failed!.why : null,
			uses: one?.uses ?? 0,
			build: one?.build ?? null,
			since: one?.since ?? null,
		};
	}

	log(id: string): string[] {
		return this.#now.get(id)?.server.log() ?? this.#logs.get(id) ?? [];
	}
	/** Of servers that are gone. */
	#logs = new Map<string, string[]>();

	/** What to tell someone who asks this model now and has to wait. Null when it is ready. */
	wait(id: string): string | null {
		if (this.#now.get(id)?.state === "on") return null;
		const file = this.#options.find(id);
		return file ? `Starting ${file.label} on this machine (${size(file.bytes)}). This takes a moment.` : null;
	}

	/** The model's server, for one answer. Starts it if needed. Call `release` when the answer is over. */
	async borrow(id: string, signal: AbortSignal): Promise<Loan> {
		for (;;) {
			signal.throwIfAborted();
			const one = this.#now.get(id);
			if (one?.state === "on") {
				one.uses++;
				this.#tell(id);
				let over = false;
				return {
					url: one.server.url,
					key: one.server.key,
					model: one.server.model,
					release: () => {
						if (over) return;
						over = true;
						one.uses--;
						one.usedAt = Date.now();
						if (one.state === "stopping" && !one.uses) void this.#end(one, "replace");
						this.#tell(id);
					},
				};
			}
			const failed = this.#failed.get(id);
			if (failed && !this.#starting.has(id)) {
				if (Date.now() - failed.at < (this.#options.restMs ?? 10 * 60_000)) {
					throw new ProviderError("unreachable", failed.why);
				}
			}
			await abortable(this.#start(id), signal);
		}
	}

	/** By a person: tries again even if it failed before. Settles when it is ready. */
	start(id: string): Promise<void> {
		this.#forgive(id);
		return this.#now.get(id)?.state === "on" ? Promise.resolve() : this.#start(id);
	}

	/** By a person: now, also in the middle of an answer. */
	async stop(id: string) {
		this.#failed.delete(id);
		await Promise.all([...this.#all].filter((one) => one.file.id === id).map((one) => this.#end(one)));
		this.#tell(id);
	}

	/** Its settings changed. Answers in progress finish on the old server; the next one gets a new one. */
	changed(id: string) {
		this.#forgive(id);
		const one = this.#now.get(id);
		if (one) this.#retire(one);
		this.#tell(id);
	}

	#forgive(id: string) {
		this.#failed.delete(id);
		this.#crashed.delete(id);
		recovered(this.#hub, { id: `engine/${id}`, provider: "engine" });
	}

	#start(id: string): Promise<void> {
		const before = this.#starting.get(id);
		if (before) return before;
		const ready = this.#load(id).finally(() => {
			this.#starting.delete(id);
			this.#waiting.delete(id);
			this.#tell(id);
		});
		ready.catch(() => {});
		this.#starting.set(id, ready);
		this.#tell(id);
		return ready;
	}

	/** Settles when the model can answer. The next in line may start as soon as this one has its memory. */
	async #load(id: string): Promise<void> {
		for (;;) {
			const turn = this.#turn.then(() => this.#launch(id));
			this.#turn = turn.catch(() => {});
			const one = await turn;
			try {
				await one.server.ready;
				if (one.state !== "starting") continue;
				one.state = "on";
				one.usedAt = Date.now();
				this.#failed.delete(id);
				return;
			} catch (error) {
				if (this.#hub.closing.aborted) throw new ProviderError("stopped", "The hub is closing.");
				if (one.meant === "replace") continue;
				if (one.meant) throw new ProviderError("stopped", `${one.file.label} was stopped.`);
				const { signal } = await one.server.exited;
				if (signal && this.#mayRetry(id)) continue;
				const why = error instanceof Error ? error.message : String(error);
				this.#failed.set(id, { why, at: Date.now(), build: one.build });
				throw new ProviderError("unreachable", why);
			}
		}
	}

	/** Once is bad luck. Twice in a short time is a fact to show. */
	#mayRetry(id: string): boolean {
		const last = this.#crashed.get(id);
		this.#crashed.set(id, Date.now());
		return last === undefined || Date.now() - last > crashWindow;
	}

	async #launch(id: string): Promise<One> {
		const file = this.#options.find(id);
		if (!file) throw new ProviderError("unreachable", "This model's file isn't on this machine any more.");
		const build = await buildFor(this.#hub, file.engine, file.pinnedBuild, file.format);
		if (!build) {
			throw new ProviderError(
				"unreachable",
				file.format === "gguf"
					? "There is no engine to run it yet. Build or download one under Engines on the Models page."
					: "None of the engines here runs this kind of model. Add one that does under Engines on the Models page.",
			);
		}
		const need = estimate(file.shape, file.bytes, file.context, file.args).total;
		await this.#makeRoom(file, need, build.recipe.spills);
		if (this.#hub.closing.aborted) throw new ProviderError("stopped", "The hub is closing.");
		const release = holdBuild(this.#hub, build.id);
		let server: LocalServer;
		try {
			server = await startServer({
				...(await startOf(build, file)),
				folder: runFolder(this.#hub.home),
				signal: this.#hub.closing,
			});
		} catch (error) {
			release();
			throw error;
		}
		const one: One = {
			file,
			build: build.id,
			server,
			need,
			state: "starting",
			uses: 0,
			usedAt: Date.now(),
			since: this.#hub.now().toISOString(),
			meant: null,
		};
		this.#now.set(id, one);
		this.#all.add(one);
		void server.exited.then((ended) => {
			release();
			this.#logs.set(id, server.log());
			this.#all.delete(one);
			if (this.#now.get(id) === one) this.#now.delete(id);
			// One that ends while it loads is #load's to handle.
			if (one.state === "on" && !this.#hub.closing.aborted) {
				if (this.#mayRetry(id)) void this.#start(id);
				else this.#failed.set(id, { why: reason(server.log(), ended), at: Date.now(), build: build.id });
			}
			this.#tell(id);
		});
		return one;
	}

	/** `spills`: the engine makes do with the memory that is free, once nothing else here takes any. */
	async #makeRoom(file: Runnable, whole: number, spills = false) {
		for (;;) {
			if (this.#hub.closing.aborted) throw new ProviderError("stopped", "The hub is closing.");
			const on = await (this.#options.machine ?? machine)();
			const { most, free } = budget(on);
			const held = [...this.#all].reduce((sum, one) => sum + one.need, 0);
			const need = spills ? Math.min(whole, most, free + held) : whole;
			if (need > most) {
				throw new ProviderError(
					"unreachable",
					`${file.label} needs about ${size(need)} of memory, and this machine can give it ${size(most)}. A shorter context or a smaller file needs less.`,
				);
			}
			const others = [...this.#all];
			const taken = others.reduce((sum, one) => sum + one.need, 0);
			// One that is still loading hasn't taken all of its memory yet, so the system still calls it free.
			const promised = others.reduce((sum, one) => sum + (one.state === "starting" ? one.need : 0), 0);
			if (need <= most - taken && need <= free - promised) return;

			const next = others
				.filter((one) => one.state === "on")
				.sort((a, b) => +!!a.uses - +!!b.uses || a.usedAt - b.usedAt)[0];
			if (others.every((one) => one.state === "on")) {
				if (!next || need > free + taken) {
					throw new ProviderError(
						"unreachable",
						`${file.label} needs about ${size(need)} of memory, and ${size(free)} is free now. Close other programs or give it a shorter context.`,
					);
				}
				if (next.uses) {
					this.#waiting.set(
						file.id,
						`Waiting for ${next.file.label} to finish its answer: there isn't memory for both.`,
					);
					this.#tell(file.id);
				}
				this.#retire(next);
			}
			await new Promise<void>((resolve) => {
				const done = () => {
					clearTimeout(timer);
					this.#changed.delete(done);
					resolve();
				};
				const timer = setTimeout(done, 2000);
				this.#changed.add(done);
			});
		}
	}

	/** No new answers here. It ends when the ones in progress are over. */
	#retire(one: One) {
		one.state = "stopping";
		if (this.#now.get(one.file.id) === one) this.#now.delete(one.file.id);
		if (!one.uses) void this.#end(one, "replace");
		this.#tell(one.file.id);
	}

	async #end(one: One, meant: One["meant"] = "stop") {
		one.meant ??= meant;
		one.state = "stopping";
		if (this.#now.get(one.file.id) === one) this.#now.delete(one.file.id);
		await one.server.stop();
	}

	/** Stops what nobody used for a while. */
	#rest() {
		const minutes = idleMinutes(this.#hub);
		if (!minutes) return;
		for (const one of this.#now.values()) {
			if (one.state === "on" && !one.uses && Date.now() - one.usedAt > minutes * 60_000) this.#retire(one);
		}
	}

	/** An engine got another build. Models that follow it move over. */
	async #follow() {
		for (const [id, failed] of [...this.#failed]) {
			const file = this.#options.find(id);
			const build = file && (await buildFor(this.#hub, file.engine, file.pinnedBuild, file.format));
			// What went wrong was the other build's fault, or may have been.
			if (!build || build.id === failed.build) continue;
			this.#forgive(id);
			this.#tell(id);
		}
		for (const one of [...this.#now.values()]) {
			const build = await buildFor(this.#hub, one.file.engine, one.file.pinnedBuild, one.file.format);
			if (!build || build.id === one.build || this.#now.get(one.file.id) !== one) continue;
			this.#crashed.delete(one.file.id);
			this.#retire(one);
			void this.#start(one.file.id);
		}
	}

	#tell(id?: string) {
		for (const done of [...this.#changed]) done();
		if (id !== undefined && !this.#hub.closing.aborted) this.#hub.bus.tell("files", id);
	}
}

/** How this build is started for this model. */
export async function startOf(
	build: Build,
	file: Pick<Runnable, "id" | "path" | "context" | "args">,
	more: string[] = [],
) {
	const { recipe, server, env, path } = build;
	const at = { server, model: file.path };
	if (!recipe.start) {
		const args = ["--ctx-size", String(file.context), "--alias", file.id, ...(await cache(file, build))];
		return { ...at, env: { ...settings(file), ...env }, args: [...args, ...more, ...file.args] };
	}
	const known = { path, model: file.path, context: file.context, alias: file.id, facts: await facts() };
	const { start } = recipe;
	return {
		...at,
		env,
		socket: recipe.socket,
		launch: (rest: Pick<Want, "port" | "key" | "keyFile" | "socket">) => start({ ...known, ...rest }),
	};
}

/** Settings the person didn't choose, that llama-server's own defaults don't suit a shared computer in. */
function settings(file: Pick<Runnable, "args">): Record<string, string> {
	const more: Record<string, string> = {};
	const has = (flag: string) => file.args.includes(flag);
	// Its own default splits the context between four answers at once.
	if (!has("--parallel")) more.LLAMA_ARG_N_PARALLEL = "1";
	else more.LLAMA_ARG_KV_UNIFIED = "1";
	return more;
}

/** The default keeps up to 8 GB of old prompts. An argument, because forks have it without the setting's variable. */
const cache = async (file: Pick<Runnable, "args">, build: { server: string; env: Record<string, string> }) =>
	!file.args.includes("--cache-ram") && (await help(build.server, build.env)).includes("--cache-ram")
		? ["--cache-ram", "256"]
		: [];

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
	return new Promise((resolve, reject) => {
		const stop = () => reject(new ProviderError("stopped", "Stopped."));
		signal.addEventListener("abort", stop, { once: true });
		work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
	});
}
