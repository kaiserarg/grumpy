// Use over time as stacked columns, with the same numbers as a table.
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import type { Measure, Range, UsageOverTime } from "../../shared/usage.ts";
import { count, money, short } from "../lib/words.ts";

const isMoney = (measure: Measure) => measure === "paid" || measure === "covered";
export const amount = (measure: Measure, n: number) => (isMoney(measure) ? money(n) : count(n));
const onAxis = (measure: Measure, n: number) =>
	isMoney(measure)
		? n >= 1000
			? `$${short(n)}`
			: n >= 10 || n === 0
				? `$${+n.toFixed(2)}`
				: `$${n.toFixed(n < 0.1 && n * 100 !== Math.round(n * 100) ? 4 : 2)}`
		: short(n);

const format = (at: string, options: Intl.DateTimeFormatOptions, zone: string) =>
	new Date(at).toLocaleString("en-US", { timeZone: zone, hourCycle: "h23", ...options });
/** Short under a column, whole in the readout and the table. */
function columnName(range: Range, at: string, zone: string, whole = false) {
	const day = `${format(at, { day: "numeric" }, zone)} ${format(at, { month: "short" }, zone)}`;
	if (range === "day")
		return `${whole ? `${day}, ` : ""}${format(at, { hour: "2-digit", minute: "2-digit" }, zone)}`;
	if (range === "year")
		return format(at, whole ? { month: "long", year: "numeric" } : { month: "short" }, zone);
	return whole || range === "week" ? `${format(at, { weekday: "short" }, zone)} ${day}` : day;
}

/** 0 and up to four round steps that reach `top`. Things that are counted don't come in halves. */
function ticks(top: number, whole: boolean): number[] {
	const raw = top / 4;
	const size = 10 ** Math.floor(Math.log10(raw));
	let step = [1, 2, 2.5, 5, 10].map((n) => n * size).find((n) => n >= raw)!;
	if (whole) step = Math.max(1, Math.ceil(step));
	return Array.from({ length: Math.ceil(top / step - 1e-9) + 1 }, (_, i) => i * step);
}

/** A group keeps its color while the page is open, whatever else comes and goes. */
const colors = new Map<string, number>();
function colorsOf(by: string, groups: UsageOverTime["groups"]): string[] {
	const named = groups.map((group) => (group.key === null ? null : `${by}:${group.key}`));
	const taken = new Set<number>();
	const slots = named.map((name) => {
		const slot = name === null ? undefined : colors.get(name);
		if (slot === undefined || taken.has(slot)) return undefined;
		taken.add(slot);
		return slot;
	});
	return named.map((name, i) => {
		if (name === null) return "var(--series-rest)";
		const slot = slots[i] ?? [1, 2, 3, 4].find((free) => !taken.has(free));
		if (slot === undefined) return "var(--series-rest)";
		taken.add(slot);
		colors.set(name, slot);
		return `var(--series-${slot})`;
	});
}

export function UsageChart(props: {
	data: UsageOverTime;
	range: Range;
	by: string;
	measure: Measure;
	zone: string;
	table: boolean;
}) {
	const { data, range, by, measure, zone } = props;
	const box = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [at, setAt] = useState<number | null>(null);
	useLayoutEffect(() => {
		const watch = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
		watch.observe(box.current!);
		return () => watch.disconnect();
	}, []);

	const starts = data.edges.slice(0, -1);
	const palette = colorsOf(by, data.groups);
	const sums = starts.map((_, i) => data.groups.reduce((sum, group) => sum + group.values[i]!, 0));
	const steps = ticks(Math.max(...sums), !isMoney(measure));
	const height = 260;
	const area = { left: 52, right: 4, top: 10, bottom: 26 };
	const slot = Math.max(0, width - area.left - area.right) / starts.length;
	const thick = Math.min(24, Math.max(3, slot * 0.68));
	const y = (n: number) => height - area.bottom - (n / steps.at(-1)!) * (height - area.top - area.bottom);
	const every = Math.max(1, Math.ceil((range === "week" ? 78 : 48) / slot));
	const move = (event: KeyboardEvent) => {
		const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
		if (event.key === "Escape") return setAt(null);
		if (!step) return;
		event.preventDefault();
		setAt((now) => Math.min(starts.length - 1, Math.max(0, (now ?? starts.length) + step)));
	};
	const readout = at !== null && starts[at] !== undefined && (
		<>
			<strong>{columnName(range, starts[at], zone, true)}</strong>
			<span className="all">{amount(measure, sums[at]!)}</span>
			{data.groups.map(
				(group, i) =>
					group.values[at]! > 0 && (
						<span key={group.key} className="line">
							<i style={{ background: palette[i] }} />
							<b>{amount(measure, group.values[at]!)}</b> {group.name}
						</span>
					),
			)}
		</>
	);
	return (
		<figure className="usage-chart">
			<ul className="usage-legend" aria-label="Colors">
				{data.groups.map((group, i) => (
					<li key={group.key}>
						<i style={{ background: palette[i] }} />
						{group.name} <span className="quiet dense">{amount(measure, group.total)}</span>
					</li>
				))}
			</ul>
			<div className="plot" ref={box} hidden={props.table}>
				<svg
					role="img"
					aria-label="Use over time. The arrow keys read one column at a time."
					// biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read it
					tabIndex={0}
					width={width}
					height={height}
					onKeyDown={move}
					onBlur={() => setAt(null)}
					onPointerLeave={() => setAt(null)}
					onPointerMove={(event) => {
						const x = event.clientX - event.currentTarget.getBoundingClientRect().left - area.left;
						setAt(x < 0 ? null : Math.min(starts.length - 1, Math.floor(x / slot)));
					}}
				>
					{steps.map((step) => (
						<g key={step}>
							<line
								x1={area.left}
								x2={width - area.right}
								y1={y(step)}
								y2={y(step)}
								className={step ? "" : "base"}
							/>
							<text x={area.left - 8} y={y(step)} dy="0.32em" textAnchor="end">
								{onAxis(measure, step)}
							</text>
						</g>
					))}
					{at !== null && (
						<rect
							className="here"
							x={area.left + at * slot}
							y={area.top}
							width={slot}
							height={height - area.top - area.bottom}
						/>
					)}
					{starts.map((start, i) => {
						const x = area.left + i * slot + (slot - thick) / 2;
						let below = 0;
						return (
							<g key={start}>
								{data.groups.map((group, k) => {
									const value = group.values[i]!;
									if (!value) return null;
									const bottom = y(below);
									below += value;
									const tall = bottom - y(below);
									// The gap between two parts is taken from the upper one, never so much that it vanishes.
									const gap = bottom < height - area.bottom ? Math.min(2, tall / 2) : 0;
									return (
										<rect
											key={group.key}
											x={x}
											y={y(below)}
											width={thick}
											height={Math.max(0.5, tall - gap)}
											style={{ fill: palette[k] }}
										/>
									);
								})}
								{(starts.length - 1 - i) % every === 0 && (
									<text
										x={i === starts.length - 1 ? width : x + thick / 2}
										y={height - 7}
										textAnchor={i === starts.length - 1 ? "end" : "middle"}
									>
										{columnName(range, start, zone)}
									</text>
								)}
							</g>
						);
					})}
				</svg>
				{readout && (
					<div
						className="readout"
						style={
							at! > starts.length / 2
								? { right: width - area.left - at! * slot + 6 }
								: { left: area.left + (at! + 1) * slot + 6 }
						}
					>
						{readout}
					</div>
				)}
				<p className="sr" aria-live="polite">
					{readout}
				</p>
			</div>
			{props.table && (
				// biome-ignore lint/a11y/noNoninteractiveTabindex: on a phone it scrolls sideways, and the keyboard has to as well
				<section className="table-wrap" aria-label="Use over time, as a table" tabIndex={0}>
					<table className="table">
						<thead>
							<tr>
								<th scope="col">{{ day: "Hour", week: "Day", month: "Day", year: "Month" }[range]}</th>
								{data.groups.map((group) => (
									<th scope="col" className="num" key={group.key}>
										{group.name}
									</th>
								))}
								<th scope="col" className="num">
									Together
								</th>
							</tr>
						</thead>
						<tbody>
							{starts
								.map((start, i) => (
									<tr key={start}>
										<th scope="row">{columnName(range, start, zone, true)}</th>
										{data.groups.map((group) => (
											<td className="num" key={group.key}>
												{group.values[i] ? amount(measure, group.values[i]) : ""}
											</td>
										))}
										<td className="num">
											<strong>{amount(measure, sums[i]!)}</strong>
										</td>
									</tr>
								))
								.reverse()}
						</tbody>
					</table>
				</section>
			)}
		</figure>
	);
}
