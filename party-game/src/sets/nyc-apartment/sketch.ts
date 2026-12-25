import { settings } from "../../game/settings.ts";
import type { Env, Stroke } from "../../game/types.ts";
import { range, shuffle } from "../../game/util.ts";

/**
 * How the bot draws a pet. Each feature is a few lines in a 200 by 200 square,
 * in the order the features are stored: base, ears, tail, markings, face, wearing.
 */
type Line = Array<[number, number]>;

const { width, height } = settings.pets.canvas;
const SCALE = 3.6;
const LEFT = (width - 200 * SCALE) / 2;
const TOP = (height - 200 * SCALE) / 2;

function arc(cx: number, cy: number, rx: number, ry: number, from = 0, to = 360): Line {
	const steps = Math.max(6, Math.round(Math.abs(to - from) / 15));
	return Array.from({ length: steps + 1 }, (_, i) => {
		const a = ((from + ((to - from) * i) / steps) * Math.PI) / 180;
		return [cx + rx * Math.cos(a), cy + ry * Math.sin(a)];
	});
}
/** A back and forth fill. */
const hatch = (cx: number, cy: number, rx: number, ry: number): Line =>
	Array.from({ length: 9 }, (_, i) => {
		const y = -0.9 + i * 0.225;
		return [cx + (i % 2 ? 1 : -1) * rx * Math.sqrt(1 - y * y), cy + ry * y];
	});

const bodies = [
	[44, 34],
	[62, 22],
	[46, 30],
	[26, 20],
	[66, 44],
];

function ear(x: number, kind: number): Line {
	switch (kind) {
		case 1:
			return [
				[x - 11, 42],
				[x - 6, 18],
				[x, 32],
				[x + 5, 20],
				[x + 11, 42],
			];
		case 2:
			return [
				[x - 11, 42],
				[x, 28],
				[x + 14, 42],
				[x + 2, 38],
			];
		case 4:
			return [
				[x - 16, 46],
				[x, 0],
				[x + 16, 46],
			];
		default:
			return [
				[x - 10, 42],
				[x, 18],
				[x + 10, 42],
			];
	}
}

const tailCurve: Line = [
	[150, 140],
	[172, 128],
	[184, 104],
	[188, 76],
	[186, 50],
];

function tail(option: number): Array<Line> {
	switch (option) {
		case 1:
			return [arc(156, 134, 9, 7)];
		case 2:
			return [[[150, 145], [170, 140], [175, 120], ...arc(178, 96, 14, 15, 90, -150)]];
		case 3:
			return [
				tailCurve,
				...tailCurve.slice(1).map(([x, y]): Line => [
					[x - 9, y - 3],
					[x + 9, y + 3],
				]),
			];
		case 4:
			return [
				tailCurve,
				[
					[150, 146],
					[176, 150],
					[194, 134],
					[197, 100],
				],
			];
		default:
			return [tailCurve];
	}
}

/** The lines for one feature of a pet. "Nothing at all" has none. */
export function featureLines(pet: Array<number>, feature: number): Array<Line> {
	const option = pet[feature];
	const [rx, ry] = bodies[pet[0]];
	switch (feature) {
		case 0: {
			const body = arc(100, 140, rx, ry);
			// Scruffy fur sticks out.
			const fur = body.map(([x, y], i): [number, number] =>
				option === 2 && i % 2 ? [100 + (x - 100) * 1.22, 140 + (y - 140) * 1.22] : [x, y],
			);
			return [fur];
		}
		case 1:
			return option === 3
				? [ear(78, 0)]
				: option === 1
					? [ear(78, 0), ear(122, 1)]
					: [ear(78, option), ear(122, option)];
		case 2:
			// Tails are drawn for a middling body, then moved to touch this one.
			return tail(option).map((line) => line.map(([x, y]) => [x + rx - 50, y]));
		case 3:
			switch (option) {
				case 0:
					return [-0.5, 0, 0.5].map((k): Line => [
						[100 + rx * k, 140 - ry * 0.7],
						[100 + rx * k, 140 + ry * 0.7],
					]);
				case 1:
					return [arc(100, 140, 13, 13), hatch(100, 140, 12, 12)];
				case 2:
					return [76, 124].map((x) => hatch(x, 178, 8, 10));
				case 3:
					return [
						[
							[100, 156],
							[84, 138],
							[88, 128],
							[96, 128],
							[100, 136],
							[104, 128],
							[112, 128],
							[116, 138],
							[100, 156],
						],
					];
				default:
					return [
						[
							[100, 140 - ry],
							[100, 140 + ry],
						],
						hatch(100 + rx / 2, 140, rx / 2, ry * 0.85),
					];
			}
		case 4: {
			const apart = option === 1 ? 5 : 14;
			const eyes = [100 - apart, 100 + apart].map((x): Line =>
				option === 4
					? [
							[x - 8, 66],
							[x + 8, 68],
						]
					: arc(x, 64, 3, 3),
			);
			const mouth: Line =
				option === 3
					? [
							[86, 86],
							[92, 78],
							[96, 86],
							[104, 86],
							[108, 78],
							[114, 86],
						]
					: arc(100, 82, 8, 5, 150, 30);
			const extra: Array<Line> =
				option === 0
					? [
							[
								[74, 53],
								[98, 49],
							],
						]
					: option === 2
						? [[...arc(90, 80, 10, 6, 180, 360), ...arc(110, 80, 10, 6, 180, 360)]]
						: option === 4
							? [
									[
										[80, 74],
										[92, 75],
									],
									[
										[108, 75],
										[120, 74],
									],
								]
							: [];
			return [...eyes, mouth, ...extra];
		}
		default:
			switch (option) {
				case 0:
					return [
						[
							[100, 106],
							[82, 97],
							[82, 116],
							[118, 97],
							[118, 116],
							[100, 106],
						],
					];
				case 1:
					return [
						[
							[80, 36],
							[120, 36],
						],
						[
							[90, 36],
							[90, 14],
							[110, 14],
							[110, 36],
						],
					];
				case 2:
					return [
						[
							[118, 166],
							[118, 192],
							[142, 192],
							[140, 182],
							[130, 180],
							[130, 166],
							[118, 166],
						],
					];
				case 3:
					return [
						arc(86, 64, 11, 11),
						arc(114, 64, 11, 11),
						[
							[97, 64],
							[103, 64],
						],
					];
				default:
					return [];
			}
	}
}

interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}
function boxOf(points: Line): Box {
	const xs = points.map(([x]) => x);
	const ys = points.map(([, y]) => y);
	const [x, y] = [Math.min(...xs), Math.min(...ys)];
	return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Turns lines into strokes with an unsteady hand. */
function draw(
	env: Env,
	lines: Array<Line>,
	color: number,
	place: (x: number, y: number) => [number, number],
): Array<Stroke> {
	const clamp = (n: number, max: number) => Math.round(Math.max(0, Math.min(max, n)));
	return lines.map((line) => {
		const [dx, dy] = [range(env, -9, 9), range(env, -9, 9)];
		return {
			c: color,
			b: 0,
			p: line.flatMap(([px, py]) => {
				const [x, y] = place(px, py);
				return [
					clamp(x + dx + range(env, -7, 7), width),
					clamp(y + dy + range(env, -7, 7), height),
				];
			}),
		};
	});
}

/** Outlines in one color, markings and clothes in the others when there are any. */
const colorOf = (feature: number, colors: number): number =>
	Math.min(colors - 1, feature === 3 ? 1 : feature === 5 ? 2 : 0);
const features = [0, 1, 2, 3, 4, 5];
const head: Line = arc(100, 68, 34, 34);
const onPoster = (x: number, y: number): [number, number] => [LEFT + x * SCALE, TOP + y * SCALE];

export function sketch(env: Env, pet: Array<number>, colors: number): Array<Stroke> {
	return [
		...draw(env, [head], 0, onPoster),
		...features.flatMap((f) => draw(env, featureLines(pet, f), colorOf(f, colors), onPoster)),
	];
}

/** Adds one feature that belongs to the decoy, sized to fit what's already drawn. */
export function addFeature(
	env: Env,
	job: { drawing: Array<Stroke>; real: Array<number>; decoy: Array<number> },
	colors: number,
): Array<Stroke> {
	const feature = shuffle(env, features).find(
		(f) => job.real[f] !== job.decoy[f] && featureLines(job.decoy, f).length > 0,
	);
	if (feature === undefined) {
		return [];
	}
	const drawn = job.drawing.flatMap((s): Line =>
		Array.from({ length: s.p.length / 2 }, (_, i) => [s.p[i * 2], s.p[i * 2 + 1]]),
	);
	const to = drawn.length > 0 ? boxOf(drawn) : null;
	const from = boxOf([head, ...features.flatMap((f) => featureLines(job.real, f))].flat());
	// Someone who only drew a dot gets the usual size.
	const place =
		to && to.w > 150 && to.h > 150
			? (x: number, y: number): [number, number] => [
					to.x + ((x - from.x) / from.w) * to.w,
					to.y + ((y - from.y) / from.h) * to.h,
				]
			: onPoster;
	return draw(env, featureLines(job.decoy, feature), colorOf(feature, colors), place);
}
