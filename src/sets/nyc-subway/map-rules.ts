import { settings } from "../../game/settings.ts";
import type { MapLine } from "../../game/types.ts";
import { isInt } from "../../game/util.ts";

const S = settings.maps;
const [LEAST, MOST] = S.stops;

/** What the room and the map editor both check. */

export type Stop = [number, number];

export const onGrid = (x: unknown, y: unknown): boolean =>
	isInt(x, 0, S.grid.width - 1) && isInt(y, 0, S.grid.height - 1);

/** Level, upright or at 45 degrees. */
export const isStraight = ([x0, y0]: Stop, [x1, y1]: Stop): boolean => {
	const [dx, dy] = [Math.abs(x1 - x0), Math.abs(y1 - y0)];
	return dx + dy > 0 && (dx === 0 || dy === 0 || dx === dy);
};

/** The closest stop to `to` that `from` can reach in a straight segment. */
export function snap(from: Stop | null, to: Stop): Stop {
	const at = (x: number, y: number): Stop => [
		Math.max(0, Math.min(S.grid.width - 1, Math.round(x))),
		Math.max(0, Math.min(S.grid.height - 1, Math.round(y))),
	];
	if (!from) {
		return at(...to);
	}
	const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
	let nearest: Stop | null = null;
	let closest = Infinity;
	for (const [ux, uy] of [
		[1, 0],
		[0, 1],
		[1, 1],
		[1, -1],
	]) {
		const along = Math.round((dx * ux + dy * uy) / (ux * ux + uy * uy));
		// One step either way too, for when rounding lands back on `from`.
		for (const n of [along, along + 1, along - 1]) {
			const stop: Stop = [from[0] + n * ux, from[1] + n * uy];
			const far = Math.hypot(stop[0] - to[0], stop[1] - to[1]);
			if (n !== 0 && onGrid(...stop) && far < closest) {
				[nearest, closest] = [stop, far];
			}
		}
	}
	// In a corner the pointer can be off the grid. Any legal stop will do.
	return nearest ?? [from[0] + (from[0] > 0 ? -1 : 1), from[1]];
}

/** Checks a map from a browser. Returns null if anything is off. */
export function readMap(value: unknown, most: number): Array<MapLine> | null {
	if (!Array.isArray(value) || value.length > most) {
		return null;
	}
	const out: Array<MapLine> = [];
	for (const raw of value as Array<unknown>) {
		if (typeof raw !== "object" || raw === null) {
			return null;
		}
		const { c, p } = raw as Record<string, unknown>;
		if (!isInt(c, 0, S.lines - 1) || out.some((l) => l.c === c)) {
			return null;
		}
		if (!Array.isArray(p) || p.length < LEAST || p.length > MOST) {
			return null;
		}
		const stops: Array<Stop> = [];
		for (const s of p as Array<unknown>) {
			if (!Array.isArray(s) || s.length !== 2 || !onGrid(s[0], s[1])) {
				return null;
			}
			const stop = [s[0], s[1]] as Stop;
			const last = stops.at(-1);
			if (last && !isStraight(last, stop)) {
				return null;
			}
			stops.push(stop);
		}
		out.push({ c, p: stops });
	}
	return out;
}

const bare = (text: string): string =>
	text
		.toLowerCase()
		.replaceAll(/[^\p{L}\p{N}\s]+/gu, "")
		.split(/\s+/)
		.filter((w) => w !== "" && w !== "a" && w !== "the")
		.join(" ");

/** Letters to add, drop or swap to turn one text into the other. */
function distance(a: string, b: string): number {
	let row = Array.from({ length: b.length + 1 }, (_, i) => i);
	for (let i = 1; i <= a.length; i++) {
		const next = [i];
		for (let j = 1; j <= b.length; j++) {
			next.push(
				Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)),
			);
		}
		row = next;
	}
	return row[b.length];
}

/** The same title as far as a player could tell. */
export const tooClose = (a: string, b: string): boolean => distance(bare(a), bare(b)) <= S.tooClose;

/** Every title looks the same on screen, so none gives itself away. */
export const titleStyle = (text: string): string =>
	text
		.trim()
		.replace(/[.\s]+$/u, "")
		.toUpperCase();
