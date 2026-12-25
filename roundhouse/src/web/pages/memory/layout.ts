// Where each piece stands in the picture. Files are the ground, side by side. A piece about a file stands on it, and
// a piece that rests on others stands above them. It depends on what was ever learned and not on the commit that is
// shown: moving along the history changes the lamps and never their places.
import type { Id, Piece } from "../../../shared/memory.ts";

export type Spot = { id: Id; x: number; y: number };
export type Bay = { path: string; name: string; x: number; width: number; y: number };
/** The part of a folder that is on one street. */
export type Block = {
	/** "" is the top folder, null is for pieces that aren't about a file. */
	folder: string | null;
	x: number;
	width: number;
	/** The ground under it. */
	y: number;
	open: boolean;
	bays: Bay[];
	pieces: Id[];
};
export type Plan = { blocks: Block[]; height: number; spots: Map<Id, Spot>; scale: number };

/** More folders than this and they are joined under the folder above. */
const FOLDERS = 24;
/** Room under the ground for the names of files and folders. */
const NAMES = 62;
const GAP = 28;
const LETTER = 6.4;

const cut = (folder: string, depth: number) => folder.split("/").slice(0, depth).join("/");

/** The folder that each file is shown in. */
export function foldersOf(paths: string[]): Map<string, string> {
	const own = new Map(paths.map((path) => [path, path.slice(0, Math.max(0, path.lastIndexOf("/")))]));
	let depth = Math.max(1, ...[...own.values()].map((folder) => folder.split("/").length));
	while (depth > 1 && new Set([...own.values()].map((folder) => cut(folder, depth))).size > FOLDERS) depth--;
	return new Map([...own].map(([path, folder]) => [path, cut(folder, depth)]));
}

/** How many pieces lie under a piece, one on the other. A circle counts as the ground. */
function levelsOf(pieces: Map<Id, Piece>): Map<Id, number> {
	const levels = new Map<Id, number>();
	const open = new Set<Id>();
	const level = (id: Id): number => {
		const known = levels.get(id);
		if (known !== undefined) return known;
		if (open.has(id) || open.size > 1000) return 0;
		open.add(id);
		const under = pieces.get(id)!.from.filter((from) => pieces.has(from));
		const found = under.length === 0 ? 0 : 1 + Math.max(...under.map(level));
		open.delete(id);
		levels.set(id, found);
		return found;
	};
	for (const id of pieces.keys()) level(id);
	return levels;
}

type Tower = { path: string; name: string; floors: Piece[][]; columns: number };

export function layout(pieces: Piece[], width: number, isOpen: (folder: string | null) => boolean): Plan {
	const ordered = [...pieces].sort((a, b) => (a.on === b.on ? (a.id < b.id ? -1 : 1) : a.on < b.on ? -1 : 1));
	const byId = new Map(ordered.map((piece) => [piece.id, piece]));
	const levels = levelsOf(byId);
	const scale = pieces.length <= 60 ? 1.45 : pieces.length <= 160 ? 1.2 : 1;
	const [step, floor] = [Math.round(21 * scale), Math.round(28 * scale)];

	/** A piece without a file stands where the first piece it rests on stands. */
	const homes = new Map<Id, string | null>();
	const home = (piece: Piece): string | null => {
		const seen = new Set<Id>();
		for (let at: Piece | undefined = piece; at && !seen.has(at.id); ) {
			if (at.ties[0]) return at.ties[0].path;
			seen.add(at.id);
			at = at.from.map((id) => byId.get(id)).find((one) => one !== undefined);
		}
		return null;
	};
	for (const piece of ordered) homes.set(piece.id, home(piece));
	const folderOf = foldersOf([...new Set([...homes.values()].filter((path) => path !== null))]);

	const folders = new Map<string | null, Map<string | null, Piece[]>>();
	for (const piece of ordered) {
		const path = homes.get(piece.id)!;
		const folder = path === null ? null : folderOf.get(path)!;
		const files = folders.get(folder) ?? new Map<string | null, Piece[]>();
		folders.set(folder, files);
		files.set(path, [...(files.get(path) ?? []), piece]);
	}

	const spots = new Map<Id, Spot>();
	const blocks: Block[] = [];
	type Placed = { block: Block; tower: Tower | null; x: number; width: number };
	let street: Placed[] = [];
	let [x, top] = [0, 0];

	const endStreet = () => {
		if (street.length === 0) return;
		// Spread over the whole width, unless that would leave a few files far apart.
		const spare = width - (x - GAP);
		const more = Math.min(spare / street.length, 70);
		let moved = 0;
		const high = Math.max(1, ...street.map(({ tower }) => tower?.floors.length ?? 1));
		const ground = top + high * floor + 8;
		for (const { block, tower, x: at, width: wide } of street) {
			const [left, room] = [at + moved, wide + more];
			moved += more;
			if (block.bays.length === 0 && block.width === 0) block.x = left;
			block.width = left + room - block.x;
			block.y = ground;
			if (!tower) continue;
			block.bays.push({ path: tower.path, name: tower.name, x: left, width: room, y: ground });
			tower.floors.forEach((list, level) => {
				const most = left + room - step / 2;
				const near = (piece: Piece) => {
					const under = piece.from
						.flatMap((id) => spots.get(id) ?? [])
						.filter((s) => s.x >= left && s.x <= most);
					return under.length === 0 ? left : under.reduce((sum, spot) => sum + spot.x, 0) / under.length;
				};
				const wish = list.map((piece) => ({ piece, x: level === 0 ? left : near(piece) }));
				wish.sort((a, b) => a.x - b.x);
				let last = left - step / 2 + 2;
				const xs = wish.map((one, i) => {
					last = Math.min(Math.max(one.x, last + step), most - (wish.length - 1 - i) * step);
					return last;
				});
				wish.forEach(({ piece }, i) => {
					spots.set(piece.id, { id: piece.id, x: xs[i]!, y: ground - floor * (level + 0.5) - 1 });
				});
			});
		}
		top = ground + NAMES;
		street = [];
		x = 0;
	};

	const names = [...folders.keys()].sort((a, b) =>
		a === null ? 1 : b === null ? -1 : a.localeCompare(b, "en"),
	);
	for (const folder of names) {
		const files = [...folders.get(folder)!].sort(([a], [b]) => (a ?? "").localeCompare(b ?? "", "en"));
		const open = isOpen(folder);
		const title = folder === null ? "The whole project" : folder || "Top folder";
		const towers = open ? files.map(([path, list]) => towerOf(path, folder, list, levels)) : [null];
		const sizes = towers.map((tower) => {
			const label = tower ? tower.name.length * LETTER + 10 : 150;
			const least = towers.length === 1 ? title.length * 7.4 + 24 : 0;
			return Math.min(width, Math.max(Math.min(label, 200), least, (tower?.columns ?? 0) * step + 6));
		});
		const whole = sizes.reduce((sum, size) => sum + size + 8, 0);
		if (x + whole > width && whole <= width && x > width * 0.6) endStreet();
		let block: Block | null = null;
		towers.forEach((tower, i) => {
			const size = sizes[i]!;
			if (x + size > width + 1) {
				endStreet();
				block = null;
			}
			if (!block) {
				const all = files.flatMap(([, list]) => list.map((piece) => piece.id));
				block = { folder, x, width: 0, y: 0, open, bays: [], pieces: all };
				blocks.push(block);
			}
			street.push({ block, tower, x, width: size });
			x += size + 8;
		});
		x += GAP - 8;
	}
	endStreet();
	return { blocks, height: top, spots, scale };
}

/** On the ground side by side, and more than one high when there are many. What rests on something goes above. */
function towerOf(path: string | null, folder: string | null, list: Piece[], levels: Map<Id, number>): Tower {
	const ground = list.filter((piece) => levels.get(piece.id) === 0);
	const high = ground.length <= 6 ? 1 : ground.length <= 24 ? 3 : 5;
	const columns = Math.ceil(ground.length / high);
	const floors: Piece[][] = [];
	for (let i = 0; i < ground.length; i += columns) floors.push(ground.slice(i, i + columns));
	const rest = list.filter((piece) => levels.get(piece.id)! > 0);
	for (const level of [...new Set(rest.map((piece) => levels.get(piece.id)!))].sort((a, b) => a - b)) {
		const same = rest.filter((piece) => levels.get(piece.id) === level);
		// As high as what it rests on needs, also when that stands on another file.
		while (floors.length < level) floors.push([]);
		for (let i = 0; i < same.length; i += 8) floors.push(same.slice(i, i + 8));
	}
	return {
		path: path ?? "",
		name: path === null ? "" : folder ? path.slice(folder.length + 1) : path,
		floors,
		columns: Math.max(...floors.map((one) => one.length)),
	};
}
