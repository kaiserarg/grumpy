// Where each piece stands in the picture. The code is at the left, what is known about it beside it, and what rests on
// that further right, so every reason is read from left to right. Where there is no room for columns a file is a
// heading, with its pieces under it. It depends on what was ever learned and not on the commit that is shown: moving
// along the history changes the marks and the words, never their places.
import type { Id, Piece } from "../../../shared/memory.ts";

/** The middle of its mark, and the room for its words. */
export type Spot = { id: Id; x: number; y: number; words: number; lines: number; lane: number };
export type Head = {
	key: string;
	/** "" is the top folder, null is for pieces that aren't about a file. */
	folder: string | null;
	name: string;
	x: number;
	y: number;
	width: number;
};
/** One piece resting on another. */
export type Tie = { from: Id; to: Id; path: string };
/** A piece and a file it is about. */
export type Root = { file: string; to: Id; path: string };
export type Plan = {
	/** More than the room there is, when reasons go deep. */
	width: number;
	height: number;
	/** Marks only: too many pieces to read them all. */
	dense: boolean;
	heads: Head[];
	files: Head[];
	/** In the order they are read. */
	spots: Map<Id, Spot>;
	ties: Tie[];
	roots: Root[];
	/** Where the columns start: the code, what is known about it, what rests on that. Empty without columns. */
	columns: number[];
	/** The pieces of each file, by its key. */
	members: Map<string, Id[]>;
};

/** More folders than this and they are joined under the folder above. */
const FOLDERS = 24;
/** What one lane can hold and still be read without getting lost. */
const READABLE = 40;
const LANE_GAP = 40;
const HEAD = 46;
const BLOCK_GAP = 24;
/** The names of the files, and the lines that leave them. */
export const FILES = 168;
/** Between two columns, where lines go up and down. */
const GUTTER = 48;
/** A claim is not squeezed into less than this, with the gutter before it. */
const COLUMN = 235;
/** More steps than this from the code are not drawn as columns. */
const DEEP = 12;
/** On a line of its own, words don't get longer than this, or the eye loses its way back. */
const WORDS = 540;
/** Between two rows, where the lines go that pass a column. */
const ROW_GAP = 18;
const TOP = 48;
const CELL = 24;
/** From the middle of a mark to its words. */
export const TO_WORDS = 18;
export const LINE = 20;
const LETTER = 6.3;

const cut = (folder: string, depth: number) => folder.split("/").slice(0, depth).join("/");

/** The folder that each file is shown in. */
export function foldersOf(paths: string[]): Map<string, string> {
	const own = new Map(paths.map((path) => [path, path.slice(0, Math.max(0, path.lastIndexOf("/")))]));
	let depth = Math.max(1, ...[...own.values()].map((folder) => folder.split("/").length));
	while (depth > 1 && new Set([...own.values()].map((folder) => cut(folder, depth))).size > FOLDERS) depth--;
	return new Map([...own].map(([path, folder]) => [path, cut(folder, depth)]));
}

type File = { path: string | null; folder: string | null; list: Piece[] };

const empty = (dense: boolean, width: number): Plan => ({
	width,
	height: 0,
	dense,
	heads: [],
	files: [],
	spots: new Map(),
	ties: [],
	roots: [],
	columns: [],
	members: new Map(),
});

export function layout(pieces: Piece[], width: number, everything = false): Plan {
	const ordered = [...pieces].sort((a, b) => (a.on === b.on ? (a.id < b.id ? -1 : 1) : a.on < b.on ? -1 : 1));
	if (ordered.length === 0) return empty(false, width);
	const byId = new Map(ordered.map((piece) => [piece.id, piece]));
	const files = filesOf(ordered, byId);
	const depths = depthsOf(ordered);
	const deep = 1 + ordered.reduce((most, { id }) => Math.max(most, depths.get(id)!), 0);
	const readable = everything || pieces.length <= READABLE * (width >= 1000 ? 2 : 1);
	// A deep one is better scrolled sideways than folded, but not on a phone, and not without end.
	const needs = FILES + deep * COLUMN;
	const across = needs <= width || (width >= 880 && deep <= DEEP);
	const plan = !readable
		? dense(files, width)
		: across
			? columns(files, depths, deep, Math.max(width, needs))
			: stack(files, width);
	for (const { path, list } of files)
		plan.members.set(
			keyOf(path),
			list.map(({ id }) => id),
		);
	const known = new Set(plan.ties.map(({ from, to }) => `${from} ${to}`));
	for (const { id, from } of ordered) {
		for (const premise of new Set(from)) {
			const [a, b] = [plan.spots.get(premise), plan.spots.get(id)];
			if (!a || !b || a === b || known.has(`${premise} ${id}`)) continue;
			plan.ties.push({ from: premise, to: id, path: plan.dense ? curve(a, b) : aside(a, b) });
		}
	}
	return plan;
}

/** The file or folder that a piece is shown with. Without a file of its own, it is that of the first piece it rests on. */
function homeOf(piece: Piece, byId: Map<Id, Piece>): string | null {
	const seen = new Set<Id>();
	for (let at: Piece | undefined = piece; at && !seen.has(at.id); ) {
		if (at.ties[0]) return at.ties[0].path;
		seen.add(at.id);
		at = at.from.map((id) => byId.get(id)).find((one) => one !== undefined);
	}
	return null;
}

function filesOf(ordered: Piece[], byId: Map<Id, Piece>): File[] {
	const lists = new Map<string | null, Piece[]>();
	for (const piece of ordered) {
		const path = homeOf(piece, byId);
		const list = lists.get(path);
		if (list) list.push(piece);
		else lists.set(path, [piece]);
	}
	const folders = foldersOf([...lists.keys()].filter((path) => path !== null));
	const name = (one: string | null) => one ?? "\uffff";
	return [...lists]
		.map(([path, list]) => ({ path, folder: path === null ? null : folders.get(path)!, list }))
		.sort(
			(a, b) =>
				name(a.folder).localeCompare(name(b.folder), "en") || name(a.path).localeCompare(name(b.path), "en"),
		);
}

/** How many pieces of the same file lie before a piece, one resting on the other. A circle counts as a start. */
function depthsOf(list: Piece[]): Map<Id, number> {
	const mine = new Map(list.map((piece) => [piece.id, piece]));
	const depths = new Map<Id, number>();
	const open = new Set<Id>();
	const depth = (id: Id): number => {
		const known = depths.get(id);
		if (known !== undefined) return known;
		if (open.has(id) || open.size > 1000) return -1;
		open.add(id);
		const under = mine.get(id)!.from.filter((from) => mine.has(from));
		const found = 1 + Math.max(-1, ...under.map(depth));
		open.delete(id);
		depths.set(id, found);
		return found;
	};
	for (const id of mine.keys()) depth(id);
	return depths;
}

/** No path is a space alone, so this can't be mistaken for a file. */
const keyOf = (path: string | null) => path ?? " ";
const named = ({ path, folder }: File) =>
	path === null ? "" : folder ? path.slice(folder.length + 1) : path;

/** The pieces of a file in rows: what rests on a piece is beside it, and what else rests on it in the rows below. */
function rowsOf(list: Piece[], depths: Map<Id, number>, beside: boolean) {
	const mine = new Set(list.map(({ id }) => id));
	const after = new Map<Id, Piece[]>();
	const starts: Piece[] = [];
	const parents = new Map<Id, Id>();
	for (const piece of list) {
		const own = depths.get(piece.id)!;
		let parent: Id | undefined;
		for (const id of piece.from) {
			if (!mine.has(id) || depths.get(id)! >= own) continue;
			if (!parent || depths.get(id)! > depths.get(parent)!) parent = id;
		}
		if (parent) {
			parents.set(piece.id, parent);
			const others = after.get(parent);
			if (others) others.push(piece);
			else after.set(parent, [piece]);
		} else starts.push(piece);
	}
	const rows: Piece[][] = [];
	// A stack and not a recursion, because a chain can be long.
	const todo = starts.map((piece) => ({ piece, joins: false })).reverse();
	for (let next = todo.pop(); next; next = todo.pop()) {
		const { piece, joins } = next;
		if (joins) rows.at(-1)!.push(piece);
		else rows.push([piece]);
		const follow = (after.get(piece.id) ?? []).map((one, i) => ({ piece: one, joins: beside && i === 0 }));
		todo.push(...follow.reverse());
	}
	return { rows, parents };
}

/** Room for the longest word about its state too, so that nothing moves when the state does. A narrow column wastes
 * more at the ends of its lines. */
const linesFor = (piece: Piece, words: number) =>
	Math.min(6, Math.ceil(((piece.claim.length + 11) * LETTER + (words < 300 ? 24 : 0)) / words));

/** The code at the left, and a column for each step away from it. */
function columns(files: File[], depths: Map<Id, number>, deep: number, width: number): Plan {
	const plan = empty(false, width);
	const step = Math.min(WORDS + GUTTER, (width - FILES) / deep);
	const xOf = (column: number) => FILES + column * step + GUTTER - 10;
	const columnOf = ({ id }: Piece) => depths.get(id)!;

	const rows: Piece[][] = [];
	const rowOf = new Map<Id, number>();
	const first = new Map<string, number>();
	for (const { path, list } of files) {
		first.set(keyOf(path), rows.length);
		for (const row of rowsOf(list, depths, true).rows) {
			for (const { id } of row) rowOf.set(id, rows.length);
			rows.push(row);
		}
	}

	// Every line leaves to the right, goes up or down in the gutter there, and comes in from the left.
	type Line = { source: string; row: number; column: number; to: Piece; file: boolean };
	const lines: Line[] = [];
	const leads = new Set<Id>();
	for (const piece of rows.flat()) {
		const found = new Set(piece.ties.map(({ path }) => path));
		if (found.size === 0 && piece.from.length === 0) found.add(keyOf(null));
		for (const file of found) {
			const row = first.get(file);
			if (row !== undefined) lines.push({ source: file, row, column: -1, to: piece, file: true });
		}
		for (const id of new Set(piece.from)) {
			const row = rowOf.get(id);
			if (row === undefined || depths.get(id)! >= columnOf(piece)) continue;
			leads.add(id);
			lines.push({ source: id, row, column: depths.get(id)!, to: piece, file: false });
		}
	}
	const straight = ({ row, column, to }: Line) =>
		row === rowOf.get(to.id) &&
		!rows[row]!.some((one) => columnOf(one) > column && columnOf(one) < columnOf(to));

	// Lines of one source share a way through the gutter. Those of different sources never lie on each other.
	type Way = { source: string; from: number; to: number; track: number };
	const gutters = Array.from({ length: deep }, () => [] as Way[]);
	for (const line of lines) {
		if (straight(line)) continue;
		const ways = gutters[line.column + 1]!;
		const [low, high] = [line.row, rowOf.get(line.to.id)!].sort((a, b) => a - b) as [number, number];
		const way = ways.find(({ source }) => source === line.source);
		if (way) {
			way.from = Math.min(way.from, low);
			way.to = Math.max(way.to, high);
		} else ways.push({ source: line.source, from: low, to: high, track: 0 });
	}
	for (const ways of gutters) {
		ways.sort((a, b) => a.from - b.from || b.to - a.to);
		const ends: number[] = [];
		for (const way of ways) {
			const free = ends.findIndex((end) => end < way.from);
			way.track = free < 0 ? ends.length : free;
			ends[way.track] = way.to;
		}
	}
	/** Where the lines of a source go up and down, from the marks outwards. */
	const turn = (source: string, column: number) => {
		const track = gutters[column]!.find((way) => way.source === source)?.track ?? 0;
		return xOf(column) - 16 - (track % 4) * 6;
	};

	let y = TOP;
	rows.forEach((row, i) => {
		const file = files.find(({ path }) => first.get(keyOf(path)) === i);
		if (file) {
			if (i > 0) y += BLOCK_GAP - ROW_GAP / 2;
			plan.files.push({
				key: keyOf(file.path),
				folder: file.folder,
				name: named(file),
				x: 0,
				y,
				width: FILES,
			});
		}
		let most = 1;
		row.forEach((piece, at) => {
			const x = xOf(columnOf(piece));
			// With nothing to the right, and no line passing there, words may go on into the next column.
			let end = columnOf(piece) + 1;
			const next = row[at + 1] ? columnOf(row[at + 1]!) : deep;
			while (
				!leads.has(piece.id) &&
				end < next &&
				!gutters[end]!.some(({ from, to }) => from <= i && i <= to)
			)
				end++;
			const edge = end === deep ? width : xOf(end) - GUTTER + 10;
			const words = Math.min(WORDS, edge - x - TO_WORDS);
			const lines = linesFor(piece, words);
			most = Math.max(most, lines);
			plan.spots.set(piece.id, { id: piece.id, x, y, words, lines, lane: 0 });
		});
		y += most * LINE + ROW_GAP;
	});
	plan.height = y - ROW_GAP + 12;
	plan.columns = [0, ...Array.from({ length: deep }, (_, i) => xOf(i))];

	const heights = new Map(plan.files.map((file) => [file.key, file.y]));
	for (const line of lines) {
		const [b, column] = [plan.spots.get(line.to.id)!, columnOf(line.to)];
		const a = line.file ? { x: 0, y: heights.get(line.source)! } : plan.spots.get(line.source)!;
		const out = turn(line.source, line.column + 1);
		const over = b.y - 10 - ROW_GAP / 2 + 1;
		const path = straight(line)
			? bend([a, b])
			: column === line.column + 1
				? bend([a, { x: out, y: a.y }, { x: out, y: b.y }, b])
				: bend([
						a,
						{ x: out, y: a.y },
						{ x: out, y: over },
						{ x: b.x - 16, y: over },
						{ x: b.x - 16, y: b.y },
						b,
					]);
		if (line.file) plan.roots.push({ file: line.source, to: line.to.id, path });
		else plan.ties.push({ from: line.source, to: line.to.id, path });
	}
	return plan;
}

/** Files as headings, one under the other, and what rests on a piece below it and a little to the right. */
function stack(files: File[], width: number): Plan {
	const plan = empty(false, width);
	let y = 0;
	for (const file of files) {
		if (y > 0) y += BLOCK_GAP;
		plan.heads.push({ key: keyOf(file.path), folder: file.folder, name: named(file), x: 0, y, width });
		y += HEAD;
		const depths = depthsOf(file.list);
		const deep = 1 + file.list.reduce((most, { id }) => Math.max(most, depths.get(id)!), 0);
		const step = Math.min(24, (width - COLUMN) / Math.max(1, deep - 1));
		const { rows, parents } = rowsOf(file.list, depths, false);
		for (const [piece] of rows) {
			const x = 10 + depths.get(piece!.id)! * step;
			const words = Math.min(WORDS + 100, width - x - TO_WORDS);
			const lines = linesFor(piece!, words);
			const spot = { id: piece!.id, x, y, words, lines, lane: 0 };
			plan.spots.set(piece!.id, spot);
			y += lines * LINE + 14;
			const from = parents.get(piece!.id);
			const above = from && plan.spots.get(from);
			if (above)
				plan.ties.push({ from, to: piece!.id, path: bend([above, { x: above.x, y: spot.y }, spot]) });
		}
		y -= 14;
	}
	plan.height = y + 12;
	return plan;
}

/** Marks only, file by file, in lanes that are read like the columns of a newspaper. */
function dense(files: File[], width: number): Plan {
	const lanes = Math.max(1, Math.min(4, Math.floor(width / 340)));
	const lane = (width - LANE_GAP * (lanes - 1)) / lanes;
	const names = Math.min(150, lane * 0.4);
	const fit = Math.floor((lane - names) / CELL);
	const high = (file: File) => Math.ceil(file.list.length / fit) * CELL + 6;
	const total = files.reduce(
		(sum, file, i) => sum + high(file) + (file.folder === files[i - 1]?.folder ? 0 : 50),
		0,
	);
	const plan = empty(true, width);
	let [at, y] = [0, 0];
	let last: string | null | undefined;
	for (const file of files) {
		if (y > 0 && y + high(file) / 2 > total / lanes && at < lanes - 1) {
			at++;
			y = 0;
			last = undefined;
		}
		const x = at * (lane + LANE_GAP);
		if (file.folder !== last) {
			if (y > 0) y += 16;
			plan.heads.push({ key: `${file.folder} ${at}`, folder: file.folder, name: "", x, y, width: lane });
			y += 34;
			last = file.folder;
		}
		plan.files.push({
			key: keyOf(file.path),
			folder: file.folder,
			name: named(file),
			x,
			y,
			width: names - 8,
		});
		const depths = depthsOf(file.list);
		const list = [...file.list].sort((a, b) => depths.get(a.id)! - depths.get(b.id)!);
		list.forEach((piece, i) => {
			const spot = { x: x + names + ((i % fit) + 0.5) * CELL, y: y + (Math.floor(i / fit) + 0.5) * CELL };
			plan.spots.set(piece.id, { id: piece.id, ...spot, words: 0, lines: 1, lane: x });
		});
		y += high(file);
		plan.height = Math.max(plan.height, y);
	}
	return plan;
}

type Point = { x: number; y: number };
/** A line along these points, with round corners. */
function bend(points: Point[]): string {
	const way = points.filter((point, i) => {
		const last = points[i - 1];
		return !last || Math.abs(point.x - last.x) + Math.abs(point.y - last.y) > 0.5;
	});
	const far = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
	const near = (from: Point, to: Point, by: number) => {
		const part = by / far(from, to);
		return `${from.x + (to.x - from.x) * part} ${from.y + (to.y - from.y) * part}`;
	};
	return way
		.map((point, i) => {
			const [last, next] = [way[i - 1], way[i + 1]];
			if (!last) return `M${point.x} ${point.y}`;
			if (!next) return `L${point.x} ${point.y}`;
			const r = Math.min(7, far(last, point) / 2, far(point, next) / 2);
			return `L${near(point, last, r)}Q${point.x} ${point.y} ${near(point, next, r)}`;
		})
		.join("");
}
/** To another file: over its own row, up or down in the margin, and in from above. There are no words there to cross,
 * and it can't be taken for the line of a piece that it passes. */
function aside(a: Spot, b: Spot) {
	const [margin, from, to] = [b.lane - 8, a.y - 15, b.y - 15];
	return bend([a, { x: a.x, y: from }, { x: margin, y: from }, { x: margin, y: to }, { x: b.x, y: to }, b]);
}
/** Between marks there is room for a bow. It passes over the marks of its own row. */
function curve(a: Spot, b: Spot) {
	if (a.y === b.y) return `M${a.x} ${a.y}Q${(a.x + b.x) / 2} ${a.y - 26} ${b.x} ${b.y}`;
	const middle = (a.y + b.y) / 2;
	return `M${a.x} ${a.y}C${a.x} ${middle} ${b.x} ${middle} ${b.x} ${b.y}`;
}
