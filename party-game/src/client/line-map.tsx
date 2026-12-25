import { useRef, useState } from "react";
import type { PointerEvent } from "react";
import { settings } from "../game/settings.ts";
import type { MapLine } from "../game/types.ts";
import { snap } from "../sets/nyc-subway/map-rules.ts";
import type { Stop } from "../sets/nyc-subway/map-rules.ts";

const S = settings.maps;
const [LEAST, MOST] = S.stops;
const { width: W, height: H } = S.grid;
/** Placeholder greys. Each line also has a number, so color never carries the meaning alone. */
const inks = ["#111", "#c33", "#36c", "#283", "#b60"];

function Line({ line, open = false }: { line: MapLine; open?: boolean }) {
	const ink = inks[line.c];
	return (
		<g>
			<polyline
				points={line.p.map((p) => p.join(",")).join(" ")}
				fill="none"
				stroke={ink}
				strokeWidth={0.5}
				strokeLinejoin="round"
				strokeLinecap="round"
				opacity={open ? 0.8 : 1}
			/>
			{line.p.map(([x, y], i) => (
				<circle key={i} cx={x} cy={y} r={0.4} fill="#fff" stroke={ink} strokeWidth={0.2} />
			))}
			{line.p.length > 0 && (
				<g>
					<rect
						x={line.p[0][0] - 0.65}
						y={line.p[0][1] - 0.65}
						width={1.3}
						height={1.3}
						fill={ink}
					/>
					<text
						x={line.p[0][0]}
						y={line.p[0][1] + 0.35}
						fontSize={1}
						fill="#fff"
						textAnchor="middle"
					>
						{line.c + 1}
					</text>
				</g>
			)}
		</g>
	);
}

/** A finished map. */
export function LineMapView({
	lines,
	width = 480,
	label,
}: {
	lines: Array<MapLine>;
	width?: number;
	label: string;
}) {
	return (
		<svg
			className="poster"
			width={width}
			viewBox={`-1 -1 ${W + 1} ${H + 1}`}
			role="img"
			aria-label={label}
		>
			{lines.map((l) => (
				<Line key={l.c} line={l} />
			))}
		</svg>
	);
}

/** Click to add a stop. Stops snap to the grid, and every segment to 45 degrees. */
export function MapEditor({
	start,
	most,
	onChange,
	onDone,
}: {
	start: Array<MapLine>;
	/** How many lines this player gets. */
	most: number;
	onChange?: (lines: Array<MapLine>) => void;
	onDone?: (lines: Array<MapLine>) => void;
}) {
	const ref = useRef<SVGSVGElement>(null);
	/** Every line, a one-stop beginning included. */
	const [lines, setLines] = useState(start);
	const [past, setPast] = useState<Array<MapLine>[]>([]);
	const [color, setColor] = useState(0);
	const [pointer, setPointer] = useState<Stop | null>(null);

	const whole = (list: Array<MapLine>) => list.filter((l) => l.p.length >= LEAST);
	const current = lines.find((l) => l.c === color);
	const full = current ? current.p.length >= MOST : lines.length >= most;
	const change = (next: Array<MapLine>) => {
		setPast([...past, lines]);
		setLines(next);
		onChange?.(whole(next));
	};
	const at = (e: PointerEvent): Stop => {
		const box = ref.current!.getBoundingClientRect();
		return snap(current?.p.at(-1) ?? null, [
			((e.clientX - box.left) / box.width) * (W + 1) - 1,
			((e.clientY - box.top) / box.height) * (H + 1) - 1,
		]);
	};
	const from = current?.p.at(-1);
	return (
		<div className="pad">
			<svg
				ref={ref}
				className="poster map-pad"
				viewBox={`-1 -1 ${W + 1} ${H + 1}`}
				aria-label="Map drawing area"
				onPointerMove={(e) => setPointer(at(e))}
				onPointerLeave={() => setPointer(null)}
				onPointerDown={(e) => {
					if (full) {
						return;
					}
					const stop = at(e);
					change(
						current
							? lines.map((l) => (l === current ? { c: l.c, p: [...l.p, stop] } : l))
							: [...lines, { c: color, p: [stop] }],
					);
				}}
			>
				<defs>
					<pattern id="grid" x="-0.5" y="-0.5" width="1" height="1" patternUnits="userSpaceOnUse">
						<circle cx="0.5" cy="0.5" r="0.09" fill="#aaa" />
					</pattern>
				</defs>
				<rect x="-0.5" y="-0.5" width={W} height={H} fill="url(#grid)" />
				{lines.map((l) => (
					<Line key={l.c} line={l} open={l.c === color} />
				))}
				{pointer && !full && (
					<g opacity={0.5}>
						{from && (
							<line
								x1={from[0]}
								y1={from[1]}
								x2={pointer[0]}
								y2={pointer[1]}
								stroke={inks[color]}
								strokeWidth={0.4}
								strokeDasharray="0.6 0.6"
							/>
						)}
						<circle cx={pointer[0]} cy={pointer[1]} r={0.5} fill={inks[color]} />
					</g>
				)}
			</svg>
			<div className="tools">
				{Array.from({ length: S.lines }, (_, c) => {
					const line = lines.find((l) => l.c === c);
					return (
						<button
							key={c}
							type="button"
							aria-pressed={color === c}
							disabled={!line && lines.length >= most}
							onClick={() => setColor(c)}
						>
							<span className="ink" style={{ background: inks[c] }} /> Line {c + 1}
							{line && ` (${line.p.length} of ${MOST} stops)`}
						</button>
					);
				})}
				<button
					type="button"
					disabled={past.length === 0}
					onClick={() => {
						const before = past.at(-1)!;
						setPast(past.slice(0, -1));
						setLines(before);
						onChange?.(whole(before));
					}}
				>
					Undo
				</button>
				<button
					type="button"
					disabled={!current}
					onClick={() => change(lines.filter((l) => l.c !== color))}
				>
					Delete line {color + 1}
				</button>
				{most < S.lines && <p>You only get {most} lines.</p>}
				{onDone && (
					<button type="button" className="main" onClick={() => onDone(whole(lines))}>
						Done
					</button>
				)}
			</div>
		</div>
	);
}
