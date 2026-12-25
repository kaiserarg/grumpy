// A new build has to earn its place: the same model, prompts and machine as the build in use, each twice.
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { basename } from "node:path";
import type { Format, Trial, TrialSide } from "../../shared/engine.ts";
import type { Hub } from "../hub.ts";
import { type BuildRow, engineRow, holdBuild, type Runnable, runnable } from "./builds.ts";
import { Failed } from "./process.ts";
import type { Recipe } from "./recipe.ts";
import { startOf } from "./runner.ts";
import { runFolder, startServer } from "./server.ts";

export const prompts: { ask: string; right: RegExp }[] = [
	{ ask: "What is 2 + 2? Answer with the number only.", right: /\b(4|four)\b/i },
	{ ask: "What is the capital of France? Answer with one word.", right: /\bparis\b/i },
	{
		ask: "Repeat this sentence exactly: The quick brown fox jumps over the lazy dog.",
		right: /quick brown fox jumps over the lazy dog/i,
	},
];
/** Something of a few hundred tokens to read, so that reading speed can be measured. */
const toRead = Array.from(
	{ length: 24 },
	(_, day) => `On day ${day + 1} the station master wrote down ${day * 7 + 3} trains, and slept well.`,
).join("\n");

/**
 * A difference this small says nothing, even when two runs happened to agree: with two runs each, a real build of
 * llama.cpp was once called slower by 5% on a shared machine, over a difference nobody would notice.
 */
const least = 0.1;
/** With more noise than this, the machine was busy and the numbers can't be trusted. */
const most = 0.25;

/** How long one answer, and one round with loading, may take. Replaceable in tests. */
export const patience = { answer: 180_000, round: 15 * 60_000 };

/** Too slow says nothing about a build when the machine is busy, so it is kept apart from not working. */
class TooSlow extends Failed {}

type Round = { answers: string[]; prompt: number; output: number };
const middle = (numbers: number[]) => numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)] ?? 0;
const mean = (numbers: number[]) => numbers.reduce((sum, one) => sum + one, 0) / numbers.length;
const percent = (part: number) => `${Math.round(Math.abs(part) * 100)}%`;
const speed = (value: number) => (value < 100 ? value.toFixed(1) : String(Math.round(value)));

/** One start of one build: three answers, then three measurements. */
async function round(build: Runnable, model: Model, folder: string, signal: AbortSignal): Promise<Round> {
	const late = AbortSignal.timeout(patience.round);
	const server = await startServer({
		// A full-length context can take more memory than the model.
		// Half the processor: when one thread waits for a busy core, all the others wait for it.
		...(await startOf(build, { id: "trial", path: model.path, context: 4096, args: [] }, [
			"--threads",
			String(Math.max(1, Math.floor(availableParallelism() / 2))),
		])),
		folder,
		signal: AbortSignal.any([signal, late]),
	});
	try {
		await server.ready;
		const ask = async (path: string, body: object) => {
			const response = await fetch(`${server.url}${path}`, {
				method: "POST",
				headers: { "content-type": "application/json", authorization: `Bearer ${server.key}` },
				body: JSON.stringify(body),
				signal: AbortSignal.any([signal, AbortSignal.timeout(patience.answer)]),
			});
			if (!response.ok) throw new Failed(`It answered ${response.status} to a simple request.`);
			return (await response.json()) as Record<string, unknown>;
		};
		const answers: string[] = [];
		for (const { ask: content } of prompts) {
			const body = (await ask("/v1/chat/completions", {
				model: server.model ?? "trial",
				messages: [{ role: "user", content }],
				temperature: 0,
				seed: 1,
				max_tokens: 64,
				chat_template_kwargs: { enable_thinking: false },
			})) as { choices?: { message?: { content?: string; reasoning_content?: string } }[] };
			const said = body.choices?.[0]?.message;
			answers.push((said?.content || said?.reasoning_content || "").trim().slice(0, 2000));
		}
		const samples: { prompt: number; output: number }[] = [];
		const started = performance.now();
		// Three, unless the machine is so slow that a person would wait for minutes.
		while (samples.length < 3 && performance.now() - started < 30_000) {
			if (build.recipe.start) {
				samples.push(await timed(ask, server.model ?? "trial", samples.length));
				continue;
			}
			const body = (await ask("/completion", {
				prompt: toRead,
				n_predict: 48,
				temperature: 0,
				ignore_eos: true,
				cache_prompt: false,
			})) as { timings?: { prompt_per_second?: number; predicted_per_second?: number } };
			samples.push({
				prompt: Number(body.timings?.prompt_per_second) || 0,
				output: Number(body.timings?.predicted_per_second) || 0,
			});
		}
		return {
			answers,
			prompt: middle(samples.map((one) => one.prompt)),
			output: middle(samples.map((one) => one.output)),
		};
	} catch (error) {
		if (signal.aborted || error instanceof Failed) throw error;
		if (late.aborted || (error as Error).name === "TimeoutError")
			throw new TooSlow("It took too long to answer.");
		throw new Failed(`It stopped answering: ${error instanceof Error ? error.message : error}`);
	} finally {
		await server.stop();
	}
}

type Ask = (path: string, body: object) => Promise<Record<string, unknown>>;
/** Speed by the clock, for engines that don't say it: one answer of a single token is reading, the rest is writing. */
async function timed(ask: Ask, model: string, run: number) {
	const once = async (part: string, most: number) => {
		const started = performance.now();
		const { usage } = (await ask("/v1/chat/completions", {
			model,
			// Another beginning each time, or the engine remembers what it read before.
			messages: [{ role: "user", content: `Part ${run}${part}.\n${toRead}\nWhat happened next?` }],
			temperature: 0,
			max_tokens: most,
		})) as { usage?: { prompt_tokens?: number; completion_tokens?: number } };
		return { seconds: (performance.now() - started) / 1000, usage };
	};
	const short = await once("a", 1);
	const long = await once("b", 48);
	const writing = long.seconds - short.seconds;
	const written = (Number(long.usage?.completion_tokens) || 0) - 1;
	return {
		prompt: (Number(short.usage?.prompt_tokens) || 0) / short.seconds,
		output: writing > 0 && written > 0 ? written / writing : 0,
	};
}

/** Free memory where the system says it plainly. macOS doesn't, so there we just try. */
function freeMemory(): number {
	try {
		const free = /MemAvailable:\s+(\d+) kB/.exec(readFileSync("/proc/meminfo", "utf8"))?.[1];
		return free ? Number(free) * 1024 : Number.POSITIVE_INFINITY;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

type Model = { path: string; bytes: number };
/** The smallest model that this engine runs: quick to load, and enough to see whether the engine works. */
function modelFor(hub: Hub, engine: string, recipe: Recipe): Model | null {
	const files = hub.db.all<Model & { format: Format }>(
		`SELECT path, bytes, coalesce(json_extract(meta, '$.format'), 'gguf') AS format FROM local_files
		WHERE state = 'ready' AND (engine = ?1 OR (engine IS NULL AND ?2)) AND file NOT LIKE '%mmproj%'
		ORDER BY engine IS NULL, bytes`,
		engine,
		// One that knows only some models would fail with any other, which says nothing about the build.
		recipe.picky ? 0 : 1,
	);
	return files.find((file) => recipe.formats.includes(file.format) && existsSync(file.path)) ?? null;
}

const isRight = (rounds: Round[], index: number) =>
	rounds.every((one) => prompts[index]!.right.test(one.answers[index] ?? ""));

function sideOf(build: string, rounds: Round[] | null): TrialSide {
	return {
		build,
		starts: rounds !== null,
		right: rounds ? prompts.filter((_, index) => isRight(rounds, index)).length : 0,
		prompt: rounds ? mean(rounds.map((one) => one.prompt)) : 0,
		output: rounds ? mean(rounds.map((one) => one.output)) : 0,
	};
}
const spread = ([one = 0, two = 0]: number[]) =>
	one + two > 0 ? Math.abs(one - two) / ((one + two) / 2) : 0;

/** The verdict on two builds that both ran. Pure, so its rules can be tested without a model. */
export function judge(next: TrialSide, current: TrialSide, noise: number): Pick<Trial, "verdict" | "words"> {
	const reads = current.prompt ? next.prompt / current.prompt - 1 : 0;
	const writes = current.output ? next.output / current.output - 1 : 0;
	const numbers = `It writes ${speed(next.output)} tokens a second against ${speed(current.output)}, and reads ${speed(next.prompt)} against ${speed(current.prompt)}.`;
	const right = `${next.right} of ${prompts.length} answers were right, against ${current.right}.`;
	const seen = `Two runs of the same build differed by up to ${percent(noise)}.`;
	const all = `${numbers} ${right} ${seen}`;
	if (next.right < current.right) return { verdict: "worse", words: `Worse: it gets answers wrong. ${all}` };
	if (!next.output) return { verdict: "noisy", words: `It works, but doesn't say how fast it is. ${right}` };
	if (noise > most)
		return {
			verdict: "noisy",
			words: `Can't tell: the machine was too busy to measure. ${all} Try again when it's quiet.`,
		};
	const within = Math.max(noise, least);
	const slower = [
		reads < -within && `reading by ${percent(reads)}`,
		writes < -within && `writing by ${percent(writes)}`,
	]
		.filter(Boolean)
		.join(" and ");
	if (slower) return { verdict: "worse", words: `Slower: ${slower}. ${all}` };
	const faster = [
		reads > within && `reading by ${percent(reads)}`,
		writes > within && `writing by ${percent(writes)}`,
	]
		.filter(Boolean)
		.join(" and ");
	if (faster) return { verdict: "better", words: `Faster: ${faster}. ${all}` };
	if (next.right > current.right)
		return { verdict: "better", words: `Better: more answers are right. ${all}` };
	return { verdict: "same", words: `As good as the one in use. ${all}` };
}

export async function tryBuild(
	hub: Hub,
	build: BuildRow,
	signal: AbortSignal,
	line: (text: string) => void,
): Promise<Trial> {
	const engine = engineRow(hub, build.engine);
	const at = runnable(hub, build)!;
	const model = modelFor(hub, engine.id, at.recipe);
	const base = {
		at: hub.now().toISOString(),
		model: model && basename(model.path),
		prompts: prompts.length,
		next: null,
		current: null,
		noise: null,
		answers: [],
	};
	const untried = (words: string): Trial => ({ ...base, verdict: "untried", words });
	if (!model)
		return untried(
			hub.db.get("SELECT 1 FROM local_files WHERE state = 'ready'")
				? "It starts. It wasn't tried with a model, because each one here is set to another engine or isn't for this one. Choose this one for a model, then try it again."
				: "It starts. It wasn't tried with a model, because there is none here yet.",
		);
	const needs = model.bytes * 1.2 + 5e8;
	if (!at.recipe.spills && freeMemory() < needs)
		return untried(
			`It starts. It wasn't tried with a model: that needs ${(needs / 1e9).toFixed(1)} GB of free memory. Stop a running model, then try it again.`,
		);

	const currentRow =
		engine.current_build && engine.current_build !== build.id
			? hub.db.get<BuildRow>("SELECT * FROM builds WHERE id = ? AND path IS NOT NULL", engine.current_build)
			: undefined;
	const sides = {
		next: { at, rounds: [] as Round[], problem: "", slow: false },
		current: currentRow
			? { at: runnable(hub, currentRow)!, rounds: [] as Round[], problem: "", slow: false }
			: null,
	};
	const release = [holdBuild(hub, build.id), ...(currentRow ? [holdBuild(hub, currentRow.id)] : [])];
	try {
		// In turns, so that a machine that gets slower or busier meets both the same way.
		for (const run of [1, 2]) {
			for (const name of ["next", "current"] as const) {
				const side = sides[name];
				if (!side || side.problem) continue;
				line(
					`Trying ${name === "next" ? "the new build" : "the build in use"} with ${base.model}, run ${run} of 2`,
				);
				try {
					const one = await round(side.at, model, runFolder(hub.home), signal);
					side.rounds.push(one);
					line(`  writes ${speed(one.output)} tokens a second, reads ${speed(one.prompt)}`);
				} catch (error) {
					if (signal.aborted) throw error;
					side.slow = error instanceof TooSlow;
					side.problem = error instanceof Error ? error.message : String(error);
					line(`  ${side.problem}`);
				}
			}
		}
	} finally {
		for (const done of release) done();
	}

	const both = (side: { rounds: Round[]; problem: string }) => (side.problem ? null : side.rounds);
	const nextRounds = both(sides.next);
	const currentRounds = sides.current && both(sides.current);
	const next = sideOf(build.id, nextRounds);
	const current = currentRow && sides.current ? sideOf(currentRow.id, currentRounds) : null;
	const noise = Math.max(
		0,
		...[nextRounds, currentRounds]
			.filter((rounds) => rounds !== null)
			.flatMap((rounds) => [
				spread(rounds.map((one) => one.prompt)),
				spread(rounds.map((one) => one.output)),
			]),
	);
	const result = {
		...base,
		next,
		current,
		noise,
		answers: prompts.map((prompt, index) => ({
			prompt: prompt.ask,
			next: sides.next.rounds[0]?.answers[index] ?? "",
			current: sides.current?.rounds[0]?.answers[index] ?? null,
			right: nextRounds !== null && isRight(nextRounds, index),
		})),
	};
	if (sides.next.slow || sides.current?.slow) {
		// Never a reason to switch: when only the one in use was slow, the machine was busy just then.
		const words =
			!sides.current?.slow && currentRounds
				? `Slower: it didn't finish with ${base.model} in time, and the one in use did.`
				: `Can't tell: ${base.model} took too long to answer. The machine may be busy. Try again when it's quiet.`;
		return { ...result, verdict: !sides.current?.slow && currentRounds ? "worse" : "noisy", words };
	}
	if (!nextRounds) {
		if (current && !currentRounds)
			return {
				...result,
				current: null,
				verdict: "broken",
				words: `Neither this build nor the one in use could run ${base.model}, so the model may be the problem. ${sides.next.problem}`,
			};
		return { ...result, verdict: "broken", words: `It can't run ${base.model}. ${sides.next.problem}` };
	}
	if (current && !currentRounds && sides.current?.rounds.length)
		return {
			...result,
			verdict: "noisy",
			words: `Can't tell: the build in use ran ${base.model} once and then failed. ${sides.current.problem} Try again.`,
		};
	if (!current || !currentRounds) {
		const why = current ? `The one in use can't run ${base.model}. ` : "";
		if (!next.right)
			return { ...result, verdict: "broken", words: `${why}It runs, but its answers make no sense.` };
		return {
			...result,
			// Working beats not working.
			verdict: current ? "better" : "alone",
			words: `${why}It works: ${next.right} of ${prompts.length} answers were right. It writes ${speed(next.output)} tokens a second and reads ${speed(next.prompt)}.`,
		};
	}
	return { ...result, ...judge(next, current, noise) };
}
