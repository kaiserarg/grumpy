export type Line = {
	type: "same" | "removed" | "added";
	/** With its line break, if it has one. */
	text: string;
	/** Line numbers from 1, in the file before and after. */
	before?: number;
	after?: number;
	/** The part that differs from the line it was paired with, as [from, to). */
	changed?: [number, number];
};

/** Beyond this many differences the middle is shown as all removed and all added: longer, still exact. */
const MOST_EDITS = 1000;

const split = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** What changes, line by line. Joining the lines that aren't added gives `before`, and so on. */
export function diffLines(before: string, after: string): Line[] {
	const a = split(before);
	const b = split(after);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let end = 0;
	while (
		end < a.length - start &&
		end < b.length - start &&
		a[a.length - 1 - end] === b[b.length - 1 - end]
	) {
		end++;
	}
	const types = [
		...Array<Line["type"]>(start).fill("same"),
		...middle(a.slice(start, a.length - end), b.slice(start, b.length - end)),
		...Array<Line["type"]>(end).fill("same"),
	];
	let i = 0;
	let j = 0;
	const lines = types.map((type): Line => {
		if (type === "removed") return { type, text: a[i] as string, before: ++i };
		if (type === "added") return { type, text: b[j] as string, after: ++j };
		return { type, text: a[i] as string, before: ++i, after: ++j };
	});
	markChanges(lines);
	return lines;
}

/** Myers' shortest edit, with removed lines before the added ones. */
function middle(a: string[], b: string[]): Line["type"][] {
	const all = (): Line["type"][] => [
		...a.map(() => "removed" as const),
		...b.map(() => "added" as const),
	];
	if (!a.length || !b.length) return all();
	const most = Math.min(a.length + b.length, MOST_EDITS);
	const offset = most + 1;
	const furthest = new Int32Array(2 * most + 3);
	const trace: Int32Array[] = [];
	for (let d = 0; d <= most; d++) {
		trace.push(furthest.slice(offset - d - 1, offset + d + 2));
		for (let k = -d; k <= d; k += 2) {
			const down =
				k === -d ||
				(k !== d && (furthest[offset + k - 1] as number) < (furthest[offset + k + 1] as number));
			let x = down
				? (furthest[offset + k + 1] as number)
				: (furthest[offset + k - 1] as number) + 1;
			while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
			furthest[offset + k] = x;
			if (x >= a.length && x - k >= b.length) return sorted(walkBack(trace, a.length, b.length));
		}
	}
	return all();
}

function walkBack(trace: Int32Array[], x: number, y: number) {
	const types: Line["type"][] = [];
	for (let d = trace.length - 1; d > 0; d--) {
		// This copy starts at diagonal -d - 1.
		const at = (k: number) => (trace[d] as Int32Array)[k + d + 1] as number;
		const k = x - y;
		const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
		const fromX = down ? at(k + 1) : at(k - 1);
		const fromY = fromX - (down ? k + 1 : k - 1);
		while (x > fromX && y > fromY) {
			types.push("same");
			x--;
			y--;
		}
		types.push(down ? "added" : "removed");
		x = fromX;
		y = fromY;
	}
	while (x-- > 0) types.push("same");
	return types.reverse();
}

/** Within each run of changes, removed lines first. */
function sorted(types: Line["type"][]) {
	const result: Line["type"][] = [];
	let added = 0;
	const flush = () => {
		while (added) {
			result.push("added");
			added--;
		}
	};
	for (const type of types) {
		if (type === "added") added++;
		else {
			if (type === "same") flush();
			result.push(type);
		}
	}
	flush();
	return result;
}

/** Where as many lines were removed as added, marks what differs within each pair. */
function markChanges(lines: Line[]) {
	for (let i = 0; i < lines.length; ) {
		const from = i;
		while (lines[i]?.type === "removed") i++;
		const removed = i - from;
		while (lines[i]?.type === "added") i++;
		if (removed && i - from === 2 * removed) {
			for (let n = from; n < from + removed; n++) {
				pair(lines[n] as Line, lines[n + removed] as Line);
			}
		}
		if (i === from) i++;
	}
}

function pair(a: Line, b: Line) {
	const shorter = Math.min(a.text.length, b.text.length);
	let start = 0;
	while (start < shorter && a.text[start] === b.text[start]) start++;
	let end = 0;
	while (end < shorter - start && a.text.at(-1 - end) === b.text.at(-1 - end)) end++;
	// Never cut a character in half.
	if (isHalf(a.text, start) || isHalf(b.text, start)) start--;
	if (isHalf(a.text, a.text.length - end) || isHalf(b.text, b.text.length - end)) end--;
	// Lines with little in common read better without marks.
	if (start + end < shorter / 3) return;
	a.changed = [start, a.text.length - end];
	b.changed = [start, b.text.length - end];
}

const isHalf = (text: string, at: number) => {
	const code = text.charCodeAt(at);
	return at > 0 && code >= 0xdc00 && code <= 0xdfff;
};

export type Block = { hidden: false; lines: Line[] } | { hidden: true; lines: Line[] };

/** Folds long stretches where nothing changes, leaving `around` lines beside each change. */
export function fold(lines: Line[], around = 3): Block[] {
	const near = new Uint8Array(lines.length);
	lines.forEach((line, index) => {
		if (line.type === "same") return;
		near.fill(1, Math.max(0, index - around), index + around + 1);
	});
	const blocks: Block[] = [];
	for (let i = 0; i < lines.length; ) {
		const from = i;
		while (i < lines.length && near[i] === near[from]) i++;
		const run = lines.slice(from, i);
		// Folding two lines would save nothing.
		const hidden = !near[from] && run.length > 3;
		const last = blocks.at(-1);
		if (!hidden && last && !last.hidden) last.lines.push(...run);
		else blocks.push({ hidden, lines: run });
	}
	return blocks;
}
