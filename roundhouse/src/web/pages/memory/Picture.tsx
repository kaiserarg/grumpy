import { CaretDown, CaretRight } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Id, Piece, Stands, State } from "../../../shared/memory.ts";
import { Lamp } from "../../ui/index.tsx";
import { layout, type Plan, type Spot } from "./layout.ts";
import { applies, lamps, plural, standOf, states, stateWords } from "./words.ts";

/** Above this, folders start closed unless something in them needs a look. */
const MANY = 260;
/** Above this, only the ties that matter now are drawn. */
const MANY_TIES = 90;

/** The files as the ground, what is known about them on top, and what rests on what. */
export function Picture(props: {
	pieces: Piece[];
	stands: Stands | undefined;
	changed: Set<Id>;
	chosen: Id | undefined;
	choose: (id: Id) => void;
}) {
	const { pieces, stands, changed, chosen, choose } = props;
	const frame = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const [toggled, setToggled] = useState<ReadonlyMap<string | null, boolean>>(new Map());
	const [over, setOver] = useState<Id | null>(null);
	useEffect(() => {
		const watch = new ResizeObserver(([entry]) => setWidth(Math.floor(entry!.contentRect.width)));
		watch.observe(frame.current!);
		return () => watch.disconnect();
	}, []);

	const closed = pieces.length > MANY;
	const plan = useMemo(
		() => (width ? layout(pieces, width, (folder) => toggled.get(folder) ?? !closed) : null),
		[pieces, width, toggled, closed],
	);
	const byId = useMemo(() => new Map(pieces.map((piece) => [piece.id, piece])), [pieces]);
	const tied = useMemo(() => {
		const list = pieces.flatMap((piece) => piece.from.map((from) => ({ from, to: piece.id })));
		return list.filter(({ from }) => byId.has(from));
	}, [pieces, byId]);
	const near = useMemo(() => related(over ?? chosen, tied), [over, chosen, tied]);
	const pointed = over ? byId.get(over) : undefined;

	return (
		<div className="memory-picture" ref={frame}>
			{plan && (
				<>
					{plan.blocks.map((block) => (
						<div
							key={`${block.folder} ${block.x} ${block.y}`}
							className="memory-folder"
							style={{
								left: block.x,
								top: block.y + (block.open && block.folder !== null ? 26 : 6),
								width: block.width,
							}}
						>
							<button
								type="button"
								aria-expanded={block.open}
								onClick={() => setToggled(new Map(toggled).set(block.folder, !block.open))}
							>
								{block.open ? <CaretDown size={12} aria-hidden /> : <CaretRight size={12} aria-hidden />}
								<span>{block.folder === null ? "The whole project" : block.folder || "Top folder"}</span>
							</button>
							{!block.open && <Counts ids={block.pieces} stands={stands} />}
						</div>
					))}
					<svg width={width} height={plan.height} aria-hidden="true">
						<Ground plan={plan} />
						{tied.map(({ from, to }) => {
							const [a, b] = [plan.spots.get(from), plan.spots.get(to)];
							if (!a || !b) return null;
							const [below, above] = [standOf(stands, from).state, standOf(stands, to)];
							if (!applies(above.state)) return null;
							const fell = above.state === "shaken" && above.pieces?.includes(from);
							const lit = near.has(from) && near.has(to);
							if (tied.length > MANY_TIES && !fell && !lit) return null;
							return (
								<path
									key={`${from} ${to}`}
									className={`tie ${lit ? "lit" : ""} ${fell || !applies(below) ? "fell" : ""}`}
									d={arc(a, b)}
								/>
							);
						})}
						{[...plan.spots.values()].map((spot) => (
							<Light
								key={spot.id}
								spot={spot}
								scale={plan.scale}
								state={standOf(stands, spot.id).state}
								changed={changed.has(spot.id)}
								chosen={spot.id === chosen}
								dim={near.size > 1 && !near.has(spot.id)}
								choose={choose}
								point={setOver}
							/>
						))}
					</svg>
					<div className="memory-space" style={{ height: plan.height }} />
					{pointed && over && (
						<Note
							piece={pointed}
							state={standOf(stands, over).state}
							spot={plan.spots.get(over)}
							width={width}
						/>
					)}
				</>
			)}
		</div>
	);
}

function Ground({ plan }: { plan: Plan }) {
	return plan.blocks.map((block) => (
		<g key={`${block.folder} ${block.x} ${block.y}`}>
			<line className="ground" x1={block.x} x2={block.x + block.width} y1={block.y} y2={block.y} />
			{block.bays.map((bay) => (
				<g key={bay.path}>
					{bay.x > block.x && (
						<line className="edge" x1={bay.x - 4} x2={bay.x - 4} y1={bay.y} y2={bay.y + 8} />
					)}
					<text x={bay.x} y={bay.y + 18}>
						{clip(bay.name, bay.width)}
						<title>{bay.path}</title>
					</text>
				</g>
			))}
		</g>
	));
}
/** Keeps the end of a name: that is where files differ. */
const clip = (name: string, width: number) => {
	const most = Math.floor((width - 6) / 6.2);
	return name.length <= most ? name : `…${name.slice(name.length - most + 1)}`;
};

function Light(props: {
	spot: Spot;
	scale: number;
	state: State;
	changed: boolean;
	chosen: boolean;
	dim: boolean;
	choose: (id: Id) => void;
	point: (id: Id | null) => void;
}) {
	const { spot, state } = props;
	return (
		// The table below has the same pieces as links, for the keyboard and for screen readers.
		// biome-ignore lint/a11y/noStaticElementInteractions: see above
		<g
			className={`light ${state} ${props.chosen ? "chosen" : ""} ${props.dim ? "dim" : ""}`}
			transform={`translate(${spot.x} ${spot.y}) scale(${props.scale})`}
			onClick={() => props.choose(spot.id)}
			onPointerEnter={(event) => event.pointerType === "mouse" && props.point(spot.id)}
			onPointerLeave={() => props.point(null)}
		>
			<rect className="reach" x={-10} y={-10} width={20} height={20} />
			{props.chosen && <rect className="frame" x={-9} y={-9} width={18} height={18} />}
			{props.changed && <circle className="ring" r={9} key={state} />}
			<g className="lens" key={`${state}!`}>
				{shapes[state]}
			</g>
		</g>
	);
}
const triangle = "M0 -6 6 5H-6Z";
const dot = <circle r={1.75} />;
const shapes: Record<State, React.ReactNode> = {
	holds: <circle r={5.5} />,
	check: <path d={triangle} />,
	shaken: <path d={triangle} />,
	refuted: <rect x={-5} y={-5} width={10} height={10} />,
	undone: <circle r={4} />,
	replaced: dot,
	elsewhere: dot,
	withdrawn: dot,
};

function Counts({ ids, stands }: { ids: Id[]; stands: Stands | undefined }) {
	const counts = states.map((state) => ({
		state,
		count: ids.filter((id) => standOf(stands, id).state === state).length,
	}));
	return (
		<span className="counts">
			{counts.map(
				({ state, count }) =>
					count > 0 &&
					(applies(state) || state === "refuted") && (
						<Glyph key={state} state={state}>
							{count}
							<span className="sr"> {plural[state]}</span>
						</Glyph>
					),
			)}
		</span>
	);
}

function Note({ piece, state, spot, width }: { piece: Piece; state: State; spot?: Spot; width: number }) {
	if (!spot) return null;
	const left = Math.min(Math.max(0, spot.x - 24), Math.max(0, width - 320));
	return (
		<div className="memory-note" style={{ left, top: spot.y + 24 }}>
			<Lamp state={lamps[state]}>{stateWords[state]}</Lamp>
			<p>{piece.claim}</p>
		</div>
	);
}

/** Everything a piece rests on, and everything that rests on it. */
function related(id: Id | undefined, tied: { from: Id; to: Id }[]): Set<Id> {
	const found = new Set<Id>();
	if (!id) return found;
	for (const [near, far] of [
		["from", "to"],
		["to", "from"],
	] as const) {
		const walk = new Set([id]);
		for (const at of walk) for (const tie of tied) if (tie[near] === at) walk.add(tie[far]);
		for (const at of walk) found.add(at);
	}
	return found;
}

/** Up from what holds, and over to what rests on it. */
function arc(a: Spot, b: Spot) {
	const middle = (a.y + b.y) / 2;
	return `M${a.x} ${a.y}C${a.x} ${middle} ${b.x} ${middle} ${b.x} ${b.y}`;
}

/** The marks of the picture, beside a word. */
export function Glyph({ state, children }: { state: State; children: React.ReactNode }) {
	return (
		<span className={`memory-glyph ${state}`}>
			<svg viewBox="-7 -7 14 14" aria-hidden="true">
				<g className="lens">{shapes[state]}</g>
			</svg>
			<span>{children}</span>
		</span>
	);
}
