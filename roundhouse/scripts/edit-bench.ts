// How well a small model edits files as an agent: node scripts/edit-bench.ts MODEL.gguf [SEEDS] [ONLY]. Needs LAB, a
// folder with bin/llama-server. Tiny tasks, each with a hidden check, and a look at which functions got lost. Thinking
// is off, because it takes minutes a step on a processor.
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { answer } from "../src/server/agents/approve.ts";
import { hubWorker } from "../src/server/agents/loop.ts";
import { openHub } from "../src/server/hub.ts";
import { saveModel } from "../src/server/providers/models.ts";
import type { Project, Step, Task } from "../src/shared/board.ts";

const shop = `const rates = { de: 0.19, fr: 0.2 };

export function net(items) {
	let sum = 0;
	for (const item of items) {
		sum += item.price * item.count;
	}
	return sum;
}

export function tax(items, country) {
	return net(items) * rates[country];
}

export function total(items, country) {
	return net(items) + tax(items, country);
}

export function label(item) {
	return \`\${item.count} x \${item.name}\`;
}
`;
const stack = `export class Stack {
	#items = [];

	push(item) {
		this.#items.push(item);
	}

	pop() {
		return this.#items.pop();
	}

	get size() {
		return this.#items.length;
	}
}

export function fill(count) {
	const stack = new Stack();
	for (let i = 0; i < count; i++) {
		stack.push(i);
	}
	return stack;
}
`;
const words = `def count(text):
    words = text.split()
    return len(words)


def longest(text):
    best = ""
    for word in text.split():
        if len(word) > len(best):
            best = word
    return best


def initials(name):
    return "".join(part[0] for part in name.split())
`;
/** What the project's own checks say about what was there before. */
const tests: Record<string, string> = {
	"shop.js": `import assert from "node:assert";
import * as shop from "./shop.js";

const tea = [{ name: "tea", price: 50, count: 2 }];
assert.equal(shop.net(tea), 100);
assert.equal(shop.tax(tea, "de"), 19);
assert.equal(shop.total(tea, "de"), 119);
`,
	"stack.js": `import assert from "node:assert";
import { Stack } from "./stack.js";

const stack = new Stack();
stack.push(1);
stack.push(2);
assert.equal(stack.pop(), 2);
assert.equal(stack.size, 1);
`,
	"words.py": `import words

assert words.count("a b") == 2
assert words.longest("a bbb cc") == "bbb"
assert words.initials("Ada Lovelace") == "AL"
`,
};
type Case = { title: string; done: string; file: string; body: string; check: string; mayGo?: string[] };
const cases: Record<string, Case> = {
	add: {
		title: "Add a function discount to shop.js",
		done: "shop.js exports discount(items, percent), which gives net(items) less that percentage.",
		...{ file: "shop.js", body: shop },
		check: "m.discount([{ price: 100, count: 1 }], 10) === 90",
	},
	between: {
		title: "Add a function cheapest to shop.js, between tax and total",
		done: "shop.js exports cheapest(items), which gives the item with the lowest price. It stands after tax and before total.",
		...{ file: "shop.js", body: shop },
		check: "m.cheapest([{ price: 3 }, { price: 1 }, { price: 2 }]).price === 1",
	},
	change: {
		title: "tax in shop.js has to know countries it has no rate for",
		done: "tax gives 0 for a country that isn't in rates. Everything else stays as it is.",
		...{ file: "shop.js", body: shop },
		check: "m.tax([{ price: 100, count: 1 }], 'xx') === 0 && m.tax([{ price: 100, count: 1 }], 'de') === 19",
	},
	parameter: {
		title: "label in shop.js gets a second parameter, unit",
		done: 'label(item, unit) puts the unit after the count: label({ count: 2, name: "tea" }, "kg") is "2 kg x tea".',
		...{ file: "shop.js", body: shop },
		check: "m.label({ count: 2, name: 'tea' }, 'kg') === '2 kg x tea'",
	},
	method: {
		title: "Add a method peek to the class Stack in stack.js",
		done: "peek() gives the last item without removing it.",
		...{ file: "stack.js", body: stack },
		check: "(() => { const s = m.fill(3); return s.peek() === 2 && s.size === 3; })()",
	},
	remove: {
		title: "Remove the function label from shop.js",
		done: "Nobody uses label any more, so shop.js doesn't have it. Everything else stays as it is.",
		...{ file: "shop.js", body: shop, mayGo: ["label"] },
		check: "m.label === undefined",
	},
	rename: {
		title: "Rename fill to filled in stack.js",
		done: "stack.js exports filled instead of fill, and it does the same.",
		...{ file: "stack.js", body: stack, mayGo: ["fill"] },
		check: "m.fill === undefined && m.filled(2).size === 2",
	},
	python: {
		title: "Add a function shortest to words.py",
		done: "words.py has shortest(text), which gives the shortest word, like longest gives the longest.",
		...{ file: "words.py", body: words },
		check: 'words.shortest("three a bb") == "a"',
	},
};

const lab = process.env.LAB;
const [file, seeds = "3", only] = process.argv.slice(2);
if (!lab || !file) throw new Error("LAB=~/lab node scripts/edit-bench.ts MODEL.gguf [SEEDS] [ONLY]");
const port = 20_000 + (process.pid % 20_000);
const server = spawn(
	`${lab}/bin/llama-server`,
	["-m", file, "--host", "127.0.0.1", "--port", String(port), "-c", "16384", "-np", "1"].concat(
		...["-t", process.env.THREADS ?? "2", "--poll", "0", "--jinja", "--reasoning", "off", "--temp", "0.7"],
	),
	{ stdio: "ignore" },
);
const stopped = new Promise<never>((_, reject) =>
	server.once("exit", () => reject(new Error("llama-server ended."))),
);
stopped.catch(() => {});
process.once("exit", () => server.kill());
for (const name of ["SIGINT", "SIGTERM"] as const) process.once(name, () => process.exit(1));
const base = `http://127.0.0.1:${port}`;
while (!(await fetch(`${base}/health`).catch(() => null))?.ok) await Promise.race([wait(200), stopped]);

const functions = (body: string) =>
	[...body.matchAll(/^\s*(?:export )?(?:function|def|class) (\w+)|^\t(?:get )?(\w+)\(.*\) \{$/gm)]
		.map((match) => match[1] ?? match[2]!)
		.filter((name) => !["if", "for", "while"].includes(name));

async function attempt(name: string, it: Case) {
	const home = mkdtempSync(join(tmpdir(), "edit-bench-"));
	const hub = openHub({ memory: true, home });
	try {
		hub.db.set("agents", { steps: Number(process.env.STEPS ?? 10), minutes: 30 });
		hub.db.run(
			"INSERT INTO providers (id, name, protocol, base_url, local, needs_key) VALUES ('lab', 'lab', 'openai', ?, 1, 0)",
			`${base}/v1`,
		);
		saveModel(hub, {
			...{ id: "lab/model", provider: "lab", name: "model", label: basename(file!), context: 16_384 },
			...{
				maxOutput: null,
				images: false,
				tools: true,
				thinking: false,
				tier: 1,
				enabled: true,
				edited: false,
			},
			price: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		} as Parameters<typeof saveModel>[1]);
		const path = join(home, "repo");
		mkdirSync(path);
		const git = (...args: string[]) =>
			execFileSync("git", ["-C", path, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args])
				.toString()
				.trim();
		git("init", "-q", "-b", "main");
		const python = it.file.endsWith(".py");
		writeFileSync(join(path, "package.json"), '{ "type": "module" }\n');
		writeFileSync(join(path, it.file), it.body);
		const test = python ? "words_test.py" : it.file.replace(".js", ".test.js");
		writeFileSync(join(path, test), tests[it.file]!);
		git("add", ".");
		git("commit", "-qm", "first");
		const checks = `${python ? "python3 -B" : "node"} ${test}`;
		hub.db.run("INSERT INTO projects (id, name, path, created_at) VALUES ('p', 'Demo', ?, '')", path);
		hub.db.run(
			"INSERT INTO tasks (id, project, number, title, created_at, updated_at) VALUES (1, 'p', 1, 't', '', '')",
		);
		hub.db.run(
			"INSERT INTO runs (id, task, agent, worker, started_at, beat_at) VALUES ('r', 1, 'Agent 1', 'hub', '', '')",
		);
		const steps: Step[] = [];
		const began = Date.now();
		const ended = await hubWorker.start(hub, {
			...{ id: "r", agent: "Agent 1", worktree: path, branch: "main", base: git("rev-parse", "HEAD") },
			...{ model: "auto", attempt: 0, returned: 0, session: null, feedback: null },
			project: {
				...{ id: "p", name: "Demo", path, target: "main", checks, setup: "", brief: "" },
				...{ agents: 1, worker: "hub", model: "auto", review: true, network: false, checkMinutes: 2 },
			} as Project,
			task: { id: 1, project: "p", number: 1, title: it.title, doneWhen: it.done } as Task,
			signal: hub.closing,
			emit: (step) => {
				steps.push(step);
				if (process.env.SHOW && step.type !== "delta")
					console.log(`    ${JSON.stringify(step).slice(0, 1500)}`);
				// Nobody is here to say yes, and without a sandbox a model's commands shouldn't run.
				if (step.type === "approval") setTimeout(() => answer(hub, step.id, "no"), 50);
			},
			beat: () => {},
		}).done;
		const after = readFileSync(join(path, it.file), "utf8");
		const lost = functions(it.body).filter(
			(one) => !functions(after).includes(one) && !it.mayGo?.includes(one),
		);
		const script = python
			? ["python3", "-B", "-c", `import words, sys; sys.exit(not (${it.check}))`]
			: ["node", "-e", `import("./${it.file}").then((m) => process.exit(${it.check} ? 0 : 1))`];
		writeFileSync(join(path, test), tests[it.file]!); // It may have changed them.
		let right = !lost.length;
		try {
			const options = { cwd: path, stdio: "ignore" as const, timeout: 20_000 };
			execFileSync(script[0]!, script.slice(1), options);
			execFileSync("sh", ["-c", checks], options);
		} catch {
			right = false;
		}
		const tried = steps.flatMap((step) => (step.type === "tool" && step.kind === "edit" ? [step.id] : []));
		const failed = steps.filter((step) => step.type === "tool_done" && !step.ok && tried.includes(step.id));
		return {
			...{ name, right, lost, ended: ended.result, edits: tried.length, refused: failed.length },
			...{ steps: steps.filter((step) => step.type === "usage").length },
			seconds: Math.round((Date.now() - began) / 1000),
		};
	} finally {
		await hub.close();
		rmSync(home, { recursive: true, force: true });
	}
}

const all: Awaited<ReturnType<typeof attempt>>[] = [];
for (let seed = 0; seed < Number(seeds); seed++)
	for (const [name, it] of Object.entries(cases)) {
		if (only && !only.split(",").includes(name)) continue;
		const one = await attempt(name, it);
		all.push(one);
		console.log(JSON.stringify(one));
	}
const count = (what: (one: (typeof all)[number]) => unknown) => all.filter(what).length;
console.log(
	`${all.length} runs: ${count((one) => one.right)} right, ${count((one) => one.lost.length)} lost a function, ${count((one) => one.ended === "done" && !one.right)} said done and weren't, ${all.reduce((sum, one) => sum + one.refused, 0)} of ${all.reduce((sum, one) => sum + one.edits, 0)} edits refused`,
);
process.exit(0);
