// Reads a unified diff into lines with their numbers, for both ways of showing it.
export type Line = {
	kind: "same" | "add" | "cut";
	text: string;
	/** Line numbers before and after. */
	old: number | null;
	now: number | null;
	/** The part that differs from its counterpart, as [from, to) in `text`. */
	differs?: [number, number];
};
export type Hunk = { title: string; lines: Line[] };
export type Pair = [Line | null, Line | null];

export function hunks(patch: string): Hunk[] {
	const all: Hunk[] = [];
	let old = 0;
	let now = 0;
	const lines = patch.split("\n");
	if (lines.at(-1) === "") lines.pop();
	for (const line of lines) {
		const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(line);
		if (head) {
			old = Number(head[1]);
			now = Number(head[2]);
			all.push({ title: head[3]!, lines: [] });
			continue;
		}
		const hunk = all.at(-1);
		// Before the first hunk there are only file headers. "\ No newline at end of file" isn't a line.
		if (!hunk || line.startsWith("\\")) continue;
		const text = line.slice(1);
		if (line.startsWith("+")) hunk.lines.push({ kind: "add", text, old: null, now: now++ });
		else if (line.startsWith("-")) hunk.lines.push({ kind: "cut", text, old: old++, now: null });
		else hunk.lines.push({ kind: "same", text, old: old++, now: now++ });
	}
	for (const hunk of all) mark(hunk.lines);
	return all;
}

/** Where as many lines went as came, each is the new form of the other: point at what changed in it. */
function mark(lines: Line[]) {
	for (const [cuts, adds] of blocks(lines)) {
		if (cuts.length !== adds.length) continue;
		for (const [index, cut] of cuts.entries()) {
			const add = adds[index]!;
			const most = Math.min(cut.text.length, add.text.length);
			let start = 0;
			while (start < most && cut.text[start] === add.text[start]) start++;
			let end = 0;
			while (end < most - start && cut.text.at(-1 - end) === add.text.at(-1 - end)) end++;
			// Lines with next to nothing in common are plain replacements.
			if ((start + end) * 3 < Math.max(cut.text.length, add.text.length)) continue;
			// Whole words: that "const" and "let" end alike is no news.
			while (start > 0 && word(cut.text, add.text, start)) start--;
			while (end > 0 && word(cut.text, add.text, -end)) end--;
			cut.differs = [start, cut.text.length - end];
			add.differs = [start, add.text.length - end];
		}
	}
}

/** Whether a word goes on across this place in either text. Counted from the end when negative. */
const word = (one: string, other: string, at: number) =>
	[one, other].some((text) => {
		const place = at < 0 ? text.length + at : at;
		return /^\w\w$/.test(text.slice(Math.max(0, place - 1), place + 1));
	});

/** Lines cut and the lines added right after them. */
function blocks(lines: Line[]): [Line[], Line[]][] {
	const found: [Line[], Line[]][] = [];
	for (let i = 0; i < lines.length; ) {
		const cuts: Line[] = [];
		const adds: Line[] = [];
		while (lines[i]?.kind === "cut") cuts.push(lines[i++]!);
		while (lines[i]?.kind === "add") adds.push(lines[i++]!);
		if (cuts.length || adds.length) found.push([cuts, adds]);
		else i++;
	}
	return found;
}

/** The same lines for two columns: before on the left, after on the right. */
export function pairs(lines: Line[]): Pair[] {
	const out: Pair[] = [];
	for (let i = 0; i < lines.length; ) {
		const line = lines[i]!;
		if (line.kind === "same") {
			out.push([line, line]);
			i++;
			continue;
		}
		const cuts: Line[] = [];
		const adds: Line[] = [];
		while (lines[i]?.kind === "cut") cuts.push(lines[i++]!);
		while (lines[i]?.kind === "add") adds.push(lines[i++]!);
		for (let n = 0; n < Math.max(cuts.length, adds.length); n++) out.push([cuts[n] ?? null, adds[n] ?? null]);
	}
	return out;
}
