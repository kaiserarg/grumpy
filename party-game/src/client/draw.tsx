import { useEffect, useRef, useState } from "react";
import { settings } from "../game/settings.ts";
import type { Stroke } from "../game/types.ts";

const { width, height } = settings.pets.canvas;
/** Placeholder inks. The set's art will pick the real ones. */
export const inks = ["#111", "#c33", "#36c"];

function paint(ctx: CanvasRenderingContext2D, strokes: Array<Stroke>, color?: string): void {
	ctx.lineCap = ctx.lineJoin = "round";
	for (const s of strokes) {
		ctx.strokeStyle = color ?? inks[s.c];
		ctx.lineWidth = settings.pets.brushes[s.b]!;
		ctx.beginPath();
		ctx.moveTo(s.p[0], s.p[1]);
		if (s.p.length === 2) {
			ctx.lineTo(s.p[0], s.p[1]);
		}
		for (let i = 2; i < s.p.length; i += 2) {
			ctx.lineTo(s.p[i], s.p[i + 1]);
		}
		ctx.stroke();
	}
}

/** A finished poster. `marks` light up when the vandal is revealed. */
export function Poster({
	strokes,
	marks = [],
	size = 300,
	label,
}: {
	strokes: Array<Stroke>;
	marks?: Array<Stroke>;
	size?: number;
	label: string;
}) {
	const ref = useRef<HTMLCanvasElement>(null);
	useEffect(() => {
		const ctx = ref.current!.getContext("2d")!;
		ctx.clearRect(0, 0, width, height);
		paint(ctx, strokes);
		paint(ctx, marks, "#e0a000");
	}, [strokes, marks]);
	return (
		<canvas
			ref={ref}
			className="poster"
			width={width}
			height={height}
			style={{ width: size }}
			role="img"
			aria-label={label}
		/>
	);
}

const area = (strokes: Array<Stroke>): number =>
	strokes.reduce((sum, s) => {
		const w = settings.pets.brushes[s.b];
		let a = w * w;
		for (let i = 2; i < s.p.length; i += 2) {
			a += w * Math.hypot(s.p[i] - s.p[i - 2], s.p[i + 1] - s.p[i - 1]);
		}
		return sum + a;
	}, 0);

/** Draws strokes on top of `under`. Calls `onChange` after every stroke. */
export function DrawingPad({
	start,
	under = [],
	colors,
	ink,
	onChange,
	onDone,
}: {
	start: Array<Stroke>;
	under?: Array<Stroke>;
	colors: number;
	/** Ink limit in poster units, or null for no limit. */
	ink: number | null;
	onChange: (s: Array<Stroke>) => void;
	onDone: (s: Array<Stroke>) => void;
}) {
	const ref = useRef<HTMLCanvasElement>(null);
	const [strokes, setStrokes] = useState(start);
	const [color, setColor] = useState(0);
	const [brush, setBrush] = useState(0);
	const live = useRef<Stroke | null>(null);
	const left = ink === null ? 1 : Math.max(0, 1 - area(strokes) / ink);

	const redraw = (extra: Array<Stroke> = []) => {
		const ctx = ref.current!.getContext("2d")!;
		ctx.clearRect(0, 0, width, height);
		paint(ctx, [...under, ...strokes, ...extra]);
	};
	useEffect(redraw);

	const at = (e: React.PointerEvent): [number, number] => {
		const box = ref.current!.getBoundingClientRect();
		const clamp = (n: number, max: number) => Math.round(Math.max(0, Math.min(max, n)));
		return [
			clamp(((e.clientX - box.left) / box.width) * width, width),
			clamp(((e.clientY - box.top) / box.height) * height, height),
		];
	};
	const change = (next: Array<Stroke>) => {
		setStrokes(next);
		onChange(next);
	};
	const end = () => {
		const s = live.current;
		live.current = null;
		if (s) {
			change([...strokes, s]);
		}
	};
	return (
		<div className="pad">
			<canvas
				ref={ref}
				className="poster"
				width={width}
				height={height}
				style={{ width: 440, touchAction: "none" }}
				aria-label="Drawing area"
				onPointerDown={(e) => {
					if (left <= 0) {
						return;
					}
					e.currentTarget.setPointerCapture(e.pointerId);
					live.current = { c: Math.min(color, colors - 1), b: brush, p: at(e) };
					redraw([live.current]);
				}}
				onPointerMove={(e) => {
					const s = live.current;
					if (!s) {
						return;
					}
					const [x, y] = at(e);
					if (Math.hypot(x - s.p.at(-2)!, y - s.p.at(-1)!) < 5) {
						return;
					}
					const next = { ...s, p: [...s.p, x, y] };
					if (ink !== null && area([...strokes, next]) > ink) {
						return end();
					}
					live.current = next;
					redraw([next]);
				}}
				onPointerUp={end}
				onPointerCancel={end}
			/>
			<div className="tools">
				{inks.slice(0, colors).map((c, i) => (
					<button key={c} type="button" aria-pressed={color === i} onClick={() => setColor(i)}>
						<span className="ink" style={{ background: c }} /> Color {i + 1}
					</button>
				))}
				{["Thin", "Thick"].map((n, i) => (
					<button key={n} type="button" aria-pressed={brush === i} onClick={() => setBrush(i)}>
						{n}
					</button>
				))}
				<button
					type="button"
					disabled={strokes.length === 0}
					onClick={() => change(strokes.slice(0, -1))}
				>
					Undo
				</button>
				{ink !== null && (
					<label>
						Ink left <meter value={left} />
					</label>
				)}
				<button type="button" className="main" onClick={() => onDone(strokes)}>
					Done
				</button>
			</div>
		</div>
	);
}
