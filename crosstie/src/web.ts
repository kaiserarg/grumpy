import type { Edge, Node, Standing } from "./types.ts";

/** Files that change together: how many times more often than chance (lift), and in how many commits. */
export type Pair = { a: string; b: string; lift: number; times: number };

/** `commits` is the list of files each commit touched. */
export function changePairs(commits: string[][], { least = 3, lift = 1.5, perFile = 5 } = {}): Pair[] {
	const alone = new Map<string, number>();
	const together = new Map<string, Map<string, number>>();
	// A commit that touches everything (a format, a rename) says nothing about what belongs together. It still
	// counts as a commit.
	const telling = commits.filter((files) => files.length <= 30);
	for (const files of telling) {
		const sorted = [...new Set(files)].sort();
		for (const [i, a] of sorted.entries()) {
			alone.set(a, (alone.get(a) ?? 0) + 1);
			const row = together.get(a) ?? new Map<string, number>();
			together.set(a, row);
			for (let j = i + 1; j < sorted.length; j++) row.set(sorted[j]!, (row.get(sorted[j]!) ?? 0) + 1);
		}
	}
	const pairs: Pair[] = [];
	for (const [a, row] of together)
		for (const [b, times] of row) {
			if (times < least) continue;
			const over = (times * telling.length) / (alone.get(a)! * alone.get(b)!);
			if (over >= lift) pairs.push({ a, b, lift: over, times });
		}
	pairs.sort(
		(x, y) => y.times * Math.log(y.lift) - x.times * Math.log(x.lift) || (x.a + x.b < y.a + y.b ? -1 : 1),
	);
	const kept = new Map<string, number>();
	return pairs.filter(({ a, b }) => {
		if ((kept.get(a) ?? 0) >= perFile || (kept.get(b) ?? 0) >= perFile) return false;
		kept.set(a, (kept.get(a) ?? 0) + 1);
		kept.set(b, (kept.get(b) ?? 0) + 1);
		return true;
	});
}

export type Web = { nodes: Map<string, Node>; edges: Edge[] };

export const fileNode = (path: string) => `file:${path}`;
export const symbolNode = (path: string, symbol: string) => `symbol:${path}#${symbol}`;
export const taskNode = (task: string) => `task:${task}`;
export const commitNode = (sha: string) => `commit:${sha}`;

/** Pieces, and the code, commits and tasks they hang on. */
export function weave(standings: Standing[], pairs: Pair[]): Web {
	const nodes = new Map<string, Node>();
	const edges = new Map<string, Edge>();
	const node = (id: string, type: Node["type"], label: string) => {
		if (!nodes.has(id)) nodes.set(id, { id, type, label });
		return id;
	};
	const edge = (from: string, to: string, type: Edge["type"]) => {
		if (from !== to) edges.set(`${from}\0${to}\0${type}`, { from, to, type });
	};
	for (const { piece, state } of standings)
		nodes.set(piece.id, { id: piece.id, type: "piece", label: piece.claim, state });
	for (const { piece, state, cause } of standings) {
		for (const tie of piece.ties) {
			const file = node(fileNode(tie.path), "file", tie.path);
			if (tie.symbol) {
				const symbol = node(symbolNode(tie.path, tie.symbol), "symbol", tie.symbol);
				edge(symbol, file, "about");
				edge(piece.id, symbol, "about");
			} else edge(piece.id, file, "about");
		}
		for (const premise of piece.from) if (nodes.has(premise)) edge(piece.id, premise, "rests_on");
		for (const old of piece.replaces ?? []) if (nodes.has(old)) edge(piece.id, old, "replaces");
		// A slot replaces without naming what it replaces.
		if (state === "replaced")
			for (const newer of cause?.pieces ?? []) if (nodes.has(newer)) edge(newer, piece.id, "replaces");
		if (piece.at) edge(piece.id, node(commitNode(piece.at), "commit", piece.at.slice(0, 7)), "learned_on");
		if (piece.by.task) edge(piece.id, node(taskNode(piece.by.task), "task", piece.by.task), "worked_on");
	}
	for (const { a, b } of pairs) {
		// A file nobody knows anything about only matters next to one that somebody does.
		if (!nodes.has(fileNode(a)) && !nodes.has(fileNode(b))) continue;
		edge(node(fileNode(a), "file", a), node(fileNode(b), "file", b), "changes_with");
	}
	return { nodes, edges: [...edges.values()] };
}

const WEIGHT: Record<Edge["type"], number> = {
	about: 1,
	rests_on: 1,
	worked_on: 0.5,
	replaces: 0.3,
	learned_on: 0.2,
	changes_with: 0.2,
};

export type Ranker = {
	ids: string[];
	index: Map<string, number>;
	rank(seeds: Map<string, number>): Float64Array;
};

/** Personalized PageRank: how much of a walk that keeps coming back to the seeds is spent at each node. */
export function ranker(web: Web): Ranker {
	const ids = [...web.nodes.keys()];
	const index = new Map(ids.map((id, i) => [id, i]));
	const m = web.edges.length;
	const from = new Uint32Array(m);
	const to = new Uint32Array(m);
	const weight = new Float64Array(m);
	const out = new Float64Array(ids.length);
	for (const [i, edge] of web.edges.entries()) {
		from[i] = index.get(edge.from)!;
		to[i] = index.get(edge.to)!;
		weight[i] = WEIGHT[edge.type];
		// Ties are read both ways: from a file to what is known about it, and back.
		out[from[i]!]! += weight[i]!;
		out[to[i]!]! += weight[i]!;
	}
	return {
		ids,
		index,
		rank(seeds) {
			const start = new Float64Array(ids.length);
			let total = 0;
			for (const [id, w] of seeds) {
				const i = index.get(id);
				if (i === undefined || !(w > 0)) continue;
				start[i]! += w;
				total += w;
			}
			if (!total) return start;
			for (let i = 0; i < start.length; i++) start[i]! /= total;
			let now = start.slice();
			// Half of every step goes back to the seeds, so what counts is near them. 16 steps leave under 0.002%.
			for (let step = 0; step < 16; step++) {
				const next = new Float64Array(ids.length);
				let lost = 0;
				for (let i = 0; i < ids.length; i++) if (!out[i]) lost += now[i]!;
				for (let e = 0; e < m; e++) {
					const a = from[e]!;
					const b = to[e]!;
					next[b]! += (now[a]! * weight[e]!) / out[a]!;
					next[a]! += (now[b]! * weight[e]!) / out[b]!;
				}
				for (let i = 0; i < next.length; i++) next[i] = 0.5 * next[i]! + (0.5 + 0.5 * lost) * start[i]!;
				now = next;
			}
			return now;
		},
	};
}

/** The part of the web within `depth` steps of a node, nearest first, or the best connected part of all of it. */
export function around(web: Web, centre: string | undefined, depth: number, limit: number): Web {
	const near = new Map<string, string[]>();
	for (const id of web.nodes.keys()) near.set(id, []);
	for (const { from, to } of web.edges) {
		near.get(from)!.push(to);
		near.get(to)!.push(from);
	}
	const byDegree = (a: string, b: string) =>
		near.get(b)!.length - near.get(a)!.length || (a < b ? -1 : a > b ? 1 : 0);
	const keep = new Set<string>();
	if (centre === undefined) {
		// Pieces are the point. Then what they hang on, the busiest first.
		const rank = (id: string) => (web.nodes.get(id)!.type === "piece" ? 0 : 1);
		const order = [...near.keys()].sort((a, b) => rank(a) - rank(b) || byDegree(a, b));
		const pieces = order.filter((id) => rank(id) === 0).slice(0, Math.ceil(limit * 0.6));
		for (const id of pieces) keep.add(id);
		const beside = new Set(pieces.flatMap((id) => near.get(id)!).filter((id) => !keep.has(id)));
		for (const id of [...beside].sort(byDegree)) if (keep.size < limit) keep.add(id);
	} else if (web.nodes.has(centre)) {
		let ring = [centre];
		keep.add(centre);
		for (let step = 0; step < depth && keep.size < limit; step++) {
			const next = [...new Set(ring.flatMap((id) => near.get(id)!))]
				.filter((id) => !keep.has(id))
				.sort(byDegree);
			ring = next.slice(0, limit - keep.size);
			for (const id of ring) keep.add(id);
		}
	}
	return {
		nodes: new Map([...web.nodes].filter(([id]) => keep.has(id))),
		edges: web.edges.filter(({ from, to }) => keep.has(from) && keep.has(to)),
	};
}
