// Where each piece stands in the picture. A file is a heading, what is known about it stands under it, and what rests
// on a piece follows on its line. It depends on what was ever learned and not on the commit that is shown: moving
// along the history changes the lamps and the words, never their places.
import type { Id, Piece } from "../../../shared/memory.ts";

/** The middle of its lamp, and the room for its words. */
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
/** A tie. `near`: it can be drawn as a line that turns no more than twice and passes no other piece. */
export type Tie = { from: Id; to: Id; near: boolean; path: string };
export type Plan = {
	height: number;
	/** Lamps only: too many pieces to read them all. */
	dense: boolean;
	heads: Head[];
	files: Head[];
	/** In the order they are read. */
	spots: Map<Id, Spot>;
	ties: Tie[];
	/** The pieces of each file, by its key. */
	members: Map<string, Id[]>;
};

/** More folders than this and they are joined under the folder above. */
const FOLDERS = 24;
/** What one lane can hold and still be read without getting lost. */
const READABLE = 40;
const LANE_GAP = 48;
const HEAD = 48;
const BLOCK_GAP = 26;
/** A claim is not squeezed into less than this. */
const COLUMN = 215;
const CELL = 24;
/** From the middle of a lamp to its words. */
export const TO_WORDS = 18;
export const LINE = 20;
const LETTER = 6.8;

const cut = (folder: string, depth: number) => folder.split("/").slice(0, depth).join("/");

/** The folder that each file is shown in. */
export function foldersOf(paths: string[]): Map<string, string> {
	const own = new Map(paths.map((path) => [path, path.slice(0, Math.max(0, path.lastIndexOf("/")))]));
	let depth = Math.max(1, ...[...own.values()].map((folder) => folder.split("/").length));
	while (depth > 1 && new Set([...own.values()].map((folder) => cut(folder, depth))).size > FOLDERS) depth--;
	return new Map([...own].map(([path, folder]) => [path, cut(folder, depth)]));
}

type File = { path: string | null; folder: string | null; list: Piece[] };

export function layout(pieces: Piece[], width: number, everything = false): Plan {
	const ordered = [...pieces].sort((a, b) => (a.on === b.on ? (a.id < b.id ? -1 : 1) : a.on < b.on ? -1 : 1));
	const byId = new Map(ordered.map((piece) => [piece.id, piece]));
	const files = filesOf(ordered, byId);
	const lanes = width >= 1000 ? 2 : 1;
	const plan =
		everything || pieces.length <= READABLE * lanes ? readable(files, width, lanes) : dense(files, width);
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
			plan.ties.push({ from: premise, to: id, near: false, path: plan.dense ? curve(a, b) : aside(a, b) });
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

/** Every claim in words. Files share the lanes; a long chain of reasons gets the whole width. */
function readable(files: File[], width: number, lanes: number): Plan {
	const lane = (width - LANE_GAP * (lanes - 1)) / lanes;
	const ends = Array.from({ length: lanes }, () => 0);
	const plan: Plan = {
		height: 0,
		dense: false,
		heads: [],
		files: [],
		spots: new Map(),
		ties: [],
		members: new Map(),
	};
	for (const file of files) {
		const depths = depthsOf(file.list);
		const deep = 1 + Math.max(...depths.values());
		const across = deep * COLUMN <= width;
		const whole = across && deep * COLUMN > lane;
		const at = whole ? 0 : ends.indexOf(Math.min(...ends));
		const top = whole ? Math.max(...ends) : ends[at]!;
		const [x, wide] = [at * (lane + LANE_GAP), whole ? width : lane];
		plan.heads.push({
			key: keyOf(file.path),
			folder: file.folder,
			name: named(file),
			x,
			y: top,
			width: wide,
		});
		const end = block(plan, file.list, depths, {
			x,
			y: top + HEAD,
			width: wide,
			deep,
			across,
			lane: at * (lane + LANE_GAP),
		});
		if (whole) ends.fill(end + BLOCK_GAP);
		else ends[at] = end + BLOCK_GAP;
	}
	plan.height = Math.max(0, Math.max(...ends) - BLOCK_GAP);
	return plan;
}

function block(
	plan: Plan,
	list: Piece[],
	depths: Map<Id, number>,
	room: { x: number; y: number; width: number; deep: number; across: boolean; lane: number },
): number {
	const { across, deep } = room;
	const step = across ? room.width / deep : Math.min(24, (room.width - COLUMN) / Math.max(1, deep - 1));
	const before = (piece: Piece) =>
		piece.from.filter((id) => (depths.get(id) ?? Number.POSITIVE_INFINITY) < depths.get(piece.id)!);
	const after = new Map<Id, Piece[]>();
	const starts: Piece[] = [];
	const leads = new Set<Id>();
	for (const piece of list) {
		for (const id of before(piece)) leads.add(id);
		const parent = before(piece).find((id) => depths.get(id) === depths.get(piece.id)! - 1);
		if (parent) after.set(parent, [...(after.get(parent) ?? []), piece]);
		else starts.push(piece);
	}

	const rows: Piece[][] = [];
	// What follows a piece stands beside it, or below it where there is no room beside it. A stack and not a
	// recursion, because a chain can be long.
	const todo = starts.map((piece) => ({ piece, beside: false })).reverse();
	for (let next = todo.pop(); next; next = todo.pop()) {
		const { piece, beside } = next;
		if (beside) rows.at(-1)!.push(piece);
		else rows.push([piece]);
		const follow = (after.get(piece.id) ?? []).map((one, i) => ({ piece: one, beside: across && i === 0 }));
		todo.push(...follow.reverse());
	}

	const right = room.x + room.width;
	const rowOf = new Map<Id, number>();
	let y = room.y;
	rows.forEach((row, i) => {
		const spots = row.map((piece): Spot => {
			const x = room.x + 10 + depths.get(piece.id)! * step;
			const edge = across && leads.has(piece.id) ? x + step - 38 : right;
			const words = Math.min(620, edge - x - TO_WORDS);
			// Room for the longest word about its state too, so that nothing moves when the state does.
			// A narrow column wastes more at the ends of its lines.
			const wide = (piece.claim.length + 11) * LETTER + (words < 300 ? 24 : 0);
			const lines = Math.min(6, Math.ceil(wide / words));
			return { id: piece.id, x, y, words, lines, lane: room.lane };
		});
		for (const spot of spots) {
			plan.spots.set(spot.id, spot);
			rowOf.set(spot.id, i);
		}
		y += Math.max(...spots.map(({ lines }) => lines)) * LINE + 14;
	});

	for (const piece of list) {
		for (const id of new Set(before(piece))) {
			const [a, b] = [plan.spots.get(id)!, plan.spots.get(piece.id)!];
			const [from, to] = [rowOf.get(id)!, rowOf.get(piece.id)!];
			const own = after.get(id)?.includes(piece);
			const between = rows.slice(Math.min(from, to) + 1, Math.max(from, to));
			const free = !between.flat().some((one) => depths.get(one.id)! >= depths.get(piece.id)!);
			const near = own || (across && free && depths.get(id) === depths.get(piece.id)! - 1);
			if (near) plan.ties.push({ from: id, to: piece.id, near, path: line(a, b, across ? b.x - 22 : a.x) });
		}
	}
	return y - 14;
}

/** Lamps only, file by file, in lanes that are read like the columns of a newspaper. */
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
	const plan: Plan = {
		height: 0,
		dense: true,
		heads: [],
		files: [],
		spots: new Map(),
		ties: [],
		members: new Map(),
	};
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

/** Along to `turn`, up or down there, and on. */
function line(a: Spot, b: Spot, turn: number) {
	if (a.y === b.y) return `M${a.x} ${a.y}H${b.x}`;
	const down = Math.sign(b.y - a.y);
	const r = Math.min(8, Math.abs(b.y - a.y) / 2);
	const start = turn > a.x ? `H${turn - r}Q${turn} ${a.y} ${turn} ${a.y + down * r}` : "";
	return `M${a.x} ${a.y}${start}V${b.y - down * r}Q${turn} ${b.y} ${turn + r} ${b.y}H${b.x}`;
}
/** To another file: over its own row, up or down in the margin of the lane, and in from above. There are no words
 * there to cross, and it can't be taken for the line of a piece that it passes. */
function aside(a: Spot, b: Spot) {
	const [margin, from, to] = [b.lane - 9, a.y - 16, b.y - 16];
	const down = Math.sign(to - from);
	const out = Math.sign(margin - a.x);
	const r = Math.min(8, Math.abs(to - from) / 2);
	const along = `H${margin - out * r}Q${margin} ${from} ${margin} ${from + down * r}V${to - down * r}Q${margin} ${to} ${margin + r} ${to}`;
	return `M${a.x} ${a.y}V${from}${down ? along : ""}H${b.x}V${b.y}`;
}
/** Between lamps there is room for a bow. It passes over the lamps of its own row. */
function curve(a: Spot, b: Spot) {
	if (a.y === b.y) return `M${a.x} ${a.y}Q${(a.x + b.x) / 2} ${a.y - 26} ${b.x} ${b.y}`;
	const middle = (a.y + b.y) / 2;
	return `M${a.x} ${a.y}C${a.x} ${middle} ${b.x} ${middle} ${b.x} ${b.y}`;
}
