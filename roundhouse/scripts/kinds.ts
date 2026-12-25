// Learns what tells the kinds of work apart, from the examples in kinds/taught.txt: node scripts/kinds.ts
// Writes src/server/router/kinds.json, then says how many it gets right that it has not seen: each fifth of the
// taught ones after learning from the other four, and kinds/unseen.txt, which nothing was changed for.
// To improve it: move unseen.txt into taught.txt, change what you like, and write new unseen ones last.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { told } from "../src/server/router/kind.ts";
import { marks } from "../src/server/router/signs.ts";
import { type Example, examples } from "./kinds/read.ts";

/** How strongly weights are held near zero, so that a word seen twice doesn't decide much. */
const hold = 0.0035;
const steps = 200;
const pace = 0.1;

/** Multinomial logistic regression, by gradient descent with a step size of its own for each weight (Adagrad). */
function learn(data: Example[]): Map<string, number[]> {
	const seen = new Map<string, number>();
	const rows = data.map(({ kind, text }) => ({ at: told.indexOf(kind as "quick"), marks: marks(text) }));
	for (const row of rows) for (const mark of row.marks) seen.set(mark, (seen.get(mark) ?? 0) + 1);
	const weights = new Map<string, number[]>();
	for (const [mark, times] of seen)
		if (times > 1)
			weights.set(
				mark,
				told.map(() => 0),
			);
	const travelled = new Map([...weights.keys()].map((mark) => [mark, told.map(() => 1e-10)]));
	for (let step = 0; step < steps; step++) {
		const slope = new Map([...weights].map(([mark, row]) => [mark, row.map((weight) => weight * hold)]));
		for (const row of rows) {
			const chances = chancesOf(weights, row.marks);
			for (const mark of row.marks) {
				const mine = slope.get(mark);
				if (mine)
					for (const [at, chance] of chances.entries())
						mine[at]! += (chance - +(at === row.at)) / rows.length;
			}
		}
		for (const [mark, row] of weights)
			for (const at of row.keys()) {
				const down = slope.get(mark)![at]!;
				travelled.get(mark)![at]! += down * down;
				row[at]! -= (pace * down) / Math.sqrt(travelled.get(mark)![at]!);
			}
	}
	return weights;
}
function chancesOf(weights: Map<string, number[]>, found: string[]): number[] {
	const scores = told.map((_, at) => found.reduce((sum, mark) => sum + (weights.get(mark)?.[at] ?? 0), 0));
	const top = Math.max(...scores);
	const sizes = scores.map((score) => Math.exp(score - top));
	const all = sizes.reduce((sum, size) => sum + size, 0);
	return sizes.map((size) => size / all);
}
const right = (weights: Map<string, number[]>, data: Example[]) =>
	data.filter(({ kind, text }) => {
		const chances = chancesOf(weights, marks(text));
		return told[chances.indexOf(Math.max(...chances))] === kind;
	}).length;
const share = (good: number, all: number) => `${good} of ${all}, ${((100 * good) / all).toFixed(0)}%`;

const taught = examples("taught");
let good = 0;
for (let fold = 0; fold < 5; fold++) {
	const rest = learn(taught.filter((_, at) => at % 5 !== fold));
	good += right(
		rest,
		taught.filter((_, at) => at % 5 === fold),
	);
}
console.log(`Taught, each fifth by the other four: ${share(good, taught.length)}`);

const weights = learn(taught);
const kept = [...weights]
	.filter(([, row]) => row.some((weight) => Math.abs(weight) >= 0.1))
	.sort(([a], [b]) => (a < b ? -1 : 1))
	.map(([mark, row]) => `\t${JSON.stringify(mark)}: [${row.map((weight) => +weight.toFixed(2)).join(", ")}]`);
writeFileSync(join(import.meta.dirname, "../src/server/router/kinds.json"), `{\n${kept.join(",\n")}\n}\n`);
console.log(`${kept.length} marks written to kinds.json.`);

const unseen = examples("unseen");
if (unseen.length) console.log(`Unseen: ${share(right(weights, unseen), unseen.length)}`);
