import {
	type KeyboardEvent,
	type ReactNode,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { Id, Piece, Stands, State } from "../../../shared/memory.ts";
import { Button } from "../../ui/index.tsx";
import { LINE, layout, type Spot, TO_WORDS } from "./layout.ts";
import { applies, kindWords, standOf, stateMeans, stateWords } from "./words.ts";

/** What is known, beside the code it is about, and what rests on what. */
export function Picture(props: {
	pieces: Piece[];
	stands: Stands;
	/** What the commit on show did to a piece, in a word or two. */
	changed: Map<Id, string>;
	chosen: Id | undefined;
	choose: (id: Id) => void;
}) {
	const { stands, changed, chosen, choose } = props;
	const frame = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	/** One folder, with its claims, out of a picture that is too big for words. */
	const [only, setOnly] = useState<{ folder: string | null; ids: Set<Id> } | null>(null);
	const [over, setOver] = useState<Id | null>(null);
	const [focused, setFocused] = useState<Id | null>(null);
	useLayoutEffect(() => {
		const measure = () => setWidth(Math.floor(frame.current!.clientWidth));
		measure();
		const watch = new ResizeObserver(measure);
		watch.observe(frame.current!);
		return () => watch.disconnect();
	}, []);

	const pieces = useMemo(
		() => (only ? props.pieces.filter((piece) => only.ids.has(piece.id)) : props.pieces),
		[props.pieces, only],
	);
	const plan = useMemo(() => (width ? layout(pieces, width, only !== null) : null), [pieces, width, only]);
	const byId = useMemo(() => new Map(pieces.map((piece) => [piece.id, piece])), [pieces]);
	const near = useMemo(() => related(over ?? chosen, plan?.ties ?? []), [over, chosen, plan]);
	const spots = plan ? [...plan.spots.values()] : [];
	/** One stop for the Tab key. The arrow keys go on from there. */
	const entry = [focused, chosen].find((id) => id && plan?.spots.has(id)) ?? spots[0]?.id;

	// The chosen piece must not end up under what is told about it. Someone who chose it in the list stays there.
	useEffect(() => {
		if (!chosen || document.activeElement?.closest(".memory-table")) return;
		frame.current?.querySelector(`[data-id="${CSS.escape(chosen)}"]`)?.scrollIntoView({ block: "nearest" });
	}, [chosen]);

	const move = (event: KeyboardEvent<HTMLElement>, id: Id) => {
		if (event.key === "Escape") {
			setOver(null);
			if (chosen) choose(chosen);
			return;
		}
		const to = plan && step(event.key, id, plan.spots, plan.ties);
		if (!to) return;
		event.preventDefault();
		frame.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(to)}"]`)?.focus();
	};

	const folderName = (folder: string | null) =>
		folder === null ? "The whole project" : folder || "Top folder";
	const look = (id: Id) => {
		const stand = standOf(stands, id);
		const word = changed.get(id) ?? (stand.state === "holds" ? "" : stateWords[stand.state]);
		return { ...stand, word };
	};
	const pointed = over ? byId.get(over) : undefined;
	const spot = over ? plan?.spots.get(over) : undefined;

	return (
		<div className="memory-map">
			{only && (
				<div className="memory-only">
					<h2>{folderName(only.folder)}</h2>
					<Button small onPress={() => setOnly(null)}>
						Show the whole project
					</Button>
				</div>
			)}
			<div
				className={`memory-picture ${plan?.dense ? "dense-map" : ""} ${near.size > 1 ? "tracing" : ""}`}
				ref={frame}
				role="group"
				aria-label="What is known. Arrow keys move from piece to piece."
				style={{ height: plan?.height }}
			>
				{plan && (
					<>
						<svg className="ties" width={width} height={plan.height} aria-hidden="true">
							{plan.ties
								.map((tie) => ({ ...tie, lit: near.has(tie.from) && near.has(tie.to) }))
								.sort((a, b) => Number(a.lit) - Number(b.lit))
								.map((tie) => {
									const [below, above] = [standOf(stands, tie.from), standOf(stands, tie.to)];
									if (!tie.lit && (plan.dense || !applies(above.state))) return null;
									const fell =
										above.state === "shaken" && (!applies(below.state) || above.pieces?.includes(tie.from));
									return (
										<path
											key={`${tie.from} ${tie.to}`}
											className={`tie ${tie.near ? "" : "far"} ${fell ? "fell" : ""} ${tie.lit ? "lit" : ""}`}
											d={tie.path}
										/>
									);
								})}
						</svg>
						{plan.heads.map((head) => (
							<div
								key={head.key}
								className="memory-head"
								style={{ left: head.x, top: head.y, width: head.width }}
							>
								{plan.dense ? (
									<button
										type="button"
										title="Read what is known here"
										onClick={() =>
											setOnly({
												folder: head.folder,
												ids: new Set(
													plan.files
														.filter(({ folder }) => folder === head.folder)
														.flatMap(({ key }) => plan.members.get(key) ?? []),
												),
											})
										}
									>
										{folderName(head.folder)}
									</button>
								) : head.folder === null ? (
									<strong>The whole project</strong>
								) : (
									<>
										{head.folder && <span className="folder">{head.folder}/</span>}
										<strong>{head.name}</strong>
									</>
								)}
							</div>
						))}
						{plan.files.map((file) => (
							<span
								key={file.key}
								className="memory-file"
								title={file.name}
								style={{ left: file.x, top: file.y, width: file.width }}
							>
								{/* Cut at the start: files differ at the end. */}
								<bdi>{file.name}</bdi>
							</span>
						))}
						{spots.map(({ id, x, y, words, lines }) => {
							const { state, word } = look(id);
							const piece = byId.get(id)!;
							return (
								<button
									type="button"
									key={id}
									data-id={id}
									className={`light ${state} ${changed.has(id) ? "changed" : ""} ${near.has(id) ? "near" : ""}`}
									style={{ left: x - 12, top: y - 12 }}
									aria-label={`${word || stateWords[state]}: ${piece.claim}`}
									aria-pressed={id === chosen}
									tabIndex={id === entry ? 0 : -1}
									onClick={() => choose(id)}
									onKeyDown={(event) => move(event, id)}
									onFocus={(event) => {
										setFocused(id);
										if (event.currentTarget.matches(":focus-visible")) setOver(id);
									}}
									onBlur={() => setOver(null)}
									onPointerEnter={(event) => event.pointerType === "mouse" && setOver(id)}
									onPointerLeave={() => setOver(null)}
								>
									<svg viewBox="-12 -12 24 24" aria-hidden="true">
										{changed.has(id) && <circle className="ring" r={10.5} key={state} />}
										<g className="lens" key={`${state}!`}>
											{shapes[state]}
										</g>
									</svg>
									{!plan.dense && (
										<span className="room" style={{ width: words, left: 12 + TO_WORDS }}>
											<span className="words" style={{ WebkitLineClamp: lines, lineHeight: `${LINE}px` }}>
												{word && <b>{word} </b>}
												{piece.claim}
											</span>
										</span>
									)}
								</button>
							);
						})}
						{pointed && spot && (
							<Note
								piece={pointed}
								state={look(pointed.id).state}
								because={look(pointed.id).because}
								spot={spot}
								width={width}
								always={plan.dense}
							/>
						)}
					</>
				)}
			</div>
		</div>
	);
}

/** Where an arrow key leads: along a tie to the right or left, or to the nearest that way. */
function step(key: string, id: Id, spots: Map<Id, Spot>, ties: { from: Id; to: Id }[]): Id | undefined {
	const all = [...spots.values()];
	if (key === "Home") return all[0]?.id;
	if (key === "End") return all.at(-1)?.id;
	const way = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] }[key];
	if (!way) return;
	if (key === "ArrowRight") {
		const next = ties.find(({ from }) => from === id);
		if (next) return next.to;
	}
	if (key === "ArrowLeft") {
		const last = ties.find(({ to }) => to === id);
		if (last) return last.from;
	}
	const here = spots.get(id)!;
	let best: { id: Id; far: number } | undefined;
	for (const spot of all) {
		const [dx, dy] = [spot.x - here.x, spot.y - here.y];
		const ahead = dx * way[0]! + dy * way[1]!;
		const aside = Math.abs(way[0] ? dy : dx);
		if (ahead < 5) continue;
		const far = ahead + aside * 3;
		if (!best || far < best.far) best = { id: spot.id, far };
	}
	return best?.id;
}

const triangle = "M0 -7.5 7.5 6H-7.5Z";
const dot = <circle r={2.5} />;
const shapes: Record<State, ReactNode> = {
	holds: <circle r={7} />,
	check: <path d={triangle} />,
	shaken: <path d={triangle} />,
	refuted: <rect x={-6} y={-6} width={12} height={12} />,
	undone: <circle r={5.5} />,
	replaced: dot,
	elsewhere: dot,
	withdrawn: dot,
};

/** What the picture has no room for. Says nothing when all of it can be read already. */
function Note(props: {
	piece: Piece;
	state: State;
	because: string | undefined;
	spot: Spot;
	width: number;
	always: boolean;
}) {
	const { piece, state, spot, width } = props;
	const note = useRef<HTMLDivElement>(null);
	const [cut, setCut] = useState(false);
	useLayoutEffect(() => {
		const words = note.current?.parentElement?.querySelector(`[data-id="${CSS.escape(piece.id)}"] .words`);
		setCut(words ? words.scrollHeight > words.clientHeight + 2 : false);
	}, [piece.id]);
	const needed = props.always || cut || state !== "holds";
	const left = Math.min(Math.max(0, spot.x - 12), Math.max(0, width - 340));
	const top = spot.y + (props.always ? 18 : spot.lines * LINE - 4);
	return (
		<div className="memory-note" ref={note} hidden={!needed} style={{ left, top }}>
			<Glyph state={state}>
				{stateWords[state]} <span className="quiet">{kindWords[piece.kind]}</span>
			</Glyph>
			{(props.always || cut || !applies(state)) && <p>{piece.claim}</p>}
			{state !== "holds" && <p className="quiet">{props.because ?? stateMeans[state]}</p>}
		</div>
	);
}

/** Everything a piece rests on, and everything that rests on it. */
function related(id: Id | undefined, ties: { from: Id; to: Id }[]): Set<Id> {
	const found = new Set<Id>();
	if (!id) return found;
	for (const [near, far] of [
		["from", "to"],
		["to", "from"],
	] as const) {
		const walk = new Set([id]);
		for (const at of walk) for (const tie of ties) if (tie[near] === at) walk.add(tie[far]);
		for (const at of walk) found.add(at);
	}
	return found;
}

/** The marks of the picture, beside a word. */
export function Glyph({ state, children }: { state: State; children: ReactNode }) {
	return (
		<span className={`memory-glyph ${state}`}>
			<svg viewBox="-9 -9 18 18" aria-hidden="true">
				<g className="lens">{shapes[state]}</g>
			</svg>
			<span>{children}</span>
		</span>
	);
}
