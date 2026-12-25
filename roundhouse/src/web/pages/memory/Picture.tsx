import { cn } from "cn";
import {
	Fragment,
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
import { type Head, LINE, layout, type Spot, TO_WORDS } from "./layout.ts";
import { applies, kindWords, standOf, stateMeans, stateWords } from "./words.ts";
import "./picture.css";

/** What is known, beside the code it is about, and what rests on what. */
export function Picture(props: {
	pieces: Piece[];
	stands: Stands;
	/** The room it has. */
	width: number;
	/** What the commit on show did to a piece, in a word or two. */
	changed: Map<Id, string>;
	/** What a search found, or null without one. */
	found: Set<Id> | null;
	chosen: Id | undefined;
	choose: (id: Id) => void;
}) {
	const { stands, width, changed, found, chosen, choose } = props;
	const frame = useRef<HTMLDivElement>(null);
	/** One folder, with its claims, out of a picture that is too big for words. */
	const [only, setOnly] = useState<{ folder: string | null; ids: Set<Id> } | null>(null);
	const [over, setOver] = useState<Id | null>(null);
	const [focused, setFocused] = useState<Id | null>(null);

	const pieces = useMemo(
		() => (only ? props.pieces.filter((piece) => only.ids.has(piece.id)) : props.pieces),
		[props.pieces, only],
	);
	const plan = useMemo(() => layout(pieces, width, only !== null), [pieces, width, only]);
	const byId = useMemo(() => new Map(pieces.map((piece) => [piece.id, piece])), [pieces]);
	const traced = over ?? chosen;
	const near = useMemo(() => related(traced, plan.ties), [traced, plan]);
	const tracing = near.size > 0;
	const spots = [...plan.spots.values()];
	/** One stop for the Tab key. The arrow keys go on from there. */
	const entry = [focused, chosen].find((id) => id && plan.spots.has(id)) ?? spots[0]?.id;

	// The chosen piece must not end up behind the panel that tells about it, and what a search finds must be in sight.
	const show = chosen ?? spots.find(({ id }) => found?.has(id))?.id;
	useEffect(() => {
		if (!show) return;
		frame.current
			?.querySelector(`[data-id="${CSS.escape(show)}"]`)
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [show]);

	const move = (event: KeyboardEvent<HTMLElement>, id: Id) => {
		if (event.key === "Escape") {
			setOver(null);
			if (chosen) choose(chosen);
			return;
		}
		const to = step(event.key, id, plan.spots, plan.ties);
		if (!to) return;
		event.preventDefault();
		frame.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(to)}"]`)?.focus();
	};

	const look = (id: Id) => {
		const stand = standOf(stands, id);
		const word = changed.get(id) ?? (stand.state === "holds" ? "" : stateWords[stand.state]);
		return { ...stand, word };
	};
	const fileOf = useMemo(
		() => new Map([...plan.members].flatMap(([file, ids]) => ids.map((id) => [id, file] as const))),
		[plan],
	);
	const lines = [
		...plan.roots.map(({ file, to, path }) => {
			const { state, because } = standOf(stands, to);
			const about = byId.get(to)!.ties;
			return {
				key: `${file} ${to}`,
				path,
				// Which of its files changed is only known when it is the only one, or named.
				fell: state === "check" && (about.length === 1 || !!because?.includes(file)),
				past: !applies(state),
				here: known(state),
				lit: near.has(to),
			};
		}),
		...plan.ties.map(({ from, to, path }) => {
			const [below, above] = [standOf(stands, from), standOf(stands, to)];
			return {
				key: `${from} ${to}`,
				path,
				fell: above.state === "shaken" && (!applies(below.state) || !!above.pieces?.includes(from)),
				past: !applies(above.state) || !applies(below.state),
				// Among hundreds, only those within a file can be followed. The others show for the piece pointed at.
				here:
					known(above.state) && known(below.state) && (!plan.dense || fileOf.get(from) === fileOf.get(to)),
				lit: near.has(from) && near.has(to),
			};
		}),
	];
	const rank = (line: (typeof lines)[number]) =>
		(line.past ? 0 : 1) + (line.fell ? 2 : 0) + (line.lit ? 4 : 0);
	const pointed = over ? byId.get(over) : undefined;
	const spot = over ? plan.spots.get(over) : undefined;

	return (
		<div className="w-max min-w-full px-4 pb-6 md:px-5">
			{only && (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-3">
					<h2 className="font-semibold">{folderName(only.folder)}</h2>
					<Button small onPress={() => setOnly(null)}>
						Show the whole project
					</Button>
				</div>
			)}
			{plan.columns.length > 0 && (
				// They stay in sight, because they say what the picture is.
				<div className="sticky top-0 z-10 h-0" style={{ width: plan.width }}>
					<div className="relative -mx-2 h-9 bg-background font-medium text-muted-foreground text-xs leading-9">
						{plan.columns.slice(0, 3).map((x, i) => (
							<span key={x} className="absolute" style={{ left: x + (i ? 8 + TO_WORDS : 8) }}>
								{["The code", "What is known about it", "What rests on that"][i]}
							</span>
						))}
					</div>
				</div>
			)}
			<div
				className={cn("memory-picture", plan.columns.length === 0 && "mt-4")}
				data-slot="picture"
				data-dense={plan.dense || undefined}
				data-tracing={tracing || undefined}
				data-searching={(!tracing && found !== null) || undefined}
				ref={frame}
				role="group"
				aria-label="What is known. Arrow keys move from piece to piece."
				style={{ width: plan.width, height: plan.height }}
			>
				<svg className="lines" width={plan.width} height={plan.height} aria-hidden="true">
					{lines
						.filter(({ here, lit }) => here || lit)
						// The ones that matter most lie on top.
						.sort((a, b) => rank(a) - rank(b))
						.map(({ key, path, fell, past, lit }) => (
							<Fragment key={key}>
								{fell && <path className="under" d={path} />}
								<path className={cn(past && "past", fell && "fell", lit && "lit")} d={path} />
							</Fragment>
						))}
				</svg>
				{plan.heads.map((head) => (
					<div
						key={head.key}
						className="absolute h-7 border-b"
						style={{ left: head.x, top: head.y, width: head.width }}
					>
						{plan.dense ? (
							<button
								type="button"
								title="Read what is known here"
								className="block h-full w-full cursor-pointer truncate rounded-sm text-left font-semibold outline-none hover:underline hover:underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring"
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
						) : (
							<FileName file={{ ...head, x: 0, y: 0 }} />
						)}
					</div>
				))}
				{plan.files.map((file) => (
					<FileName key={file.key} file={file} short={plan.dense} />
				))}
				{spots.map(({ id, x, y, words, lines }) => {
					const { state, word } = look(id);
					const piece = byId.get(id)!;
					const marked = tracing ? near.has(id) : found?.has(id);
					return (
						<button
							type="button"
							key={id}
							data-slot="piece"
							data-id={id}
							data-state={state}
							data-changed={changed.has(id) || undefined}
							data-near={marked || undefined}
							className="piece"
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
								{/* So that no line shows through a pale mark. */}
								<circle className="ground" r={6} />
								{changed.has(id) && <circle className="ring" r={10.5} key={state} />}
								<g className="mark" key={`${state}!`}>
									{shapes[state]}
								</g>
							</svg>
							{!plan.dense && (
								<span className="room" style={{ width: words, left: 12 + TO_WORDS }}>
									<span className="words" style={{ WebkitLineClamp: lines, lineHeight: `${LINE}px` }}>
										<span>
											{word && <b>{word} </b>}
											{piece.claim}
										</span>
									</span>
								</span>
							)}
						</button>
					);
				})}
				{pointed && spot && over !== chosen && (
					<Note
						piece={pointed}
						state={look(pointed.id).state}
						because={look(pointed.id).because}
						spot={spot}
						width={plan.width}
						height={plan.height}
						always={plan.dense}
					/>
				)}
			</div>
		</div>
	);
}

/** Learned already, on the commit that is shown. */
const known = (state: State) => state !== "elsewhere" && state !== "withdrawn";
const folderName = (folder: string | null) =>
	folder === null ? "The whole project" : folder || "Top folder";

function FileName({ file, short }: { file: Head; short?: boolean }) {
	const { folder, name, x, y, width } = file;
	return (
		<span
			className="file"
			title={folder ? `${folder}/${name}` : name}
			// In columns `y` is the middle of the line. Among marks alone it is the top of the row.
			style={{ left: x, top: short ? y + 2 : Math.max(0, y - 10), width }}
		>
			<span>
				<bdi>
					{folder === null ? (
						"The whole project"
					) : (
						<>
							{folder && !short && <span className="text-muted-foreground">{folder}/</span>}
							{name}
						</>
					)}
				</bdi>
			</span>
		</span>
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

const triangle = "M0 -6.5 6.5 5H-6.5Z";
const dot = <circle r={2.5} />;
const shapes: Record<State, ReactNode> = {
	holds: <circle r={5.5} />,
	check: <path d={triangle} />,
	shaken: <path d={triangle} />,
	refuted: <rect x={-5} y={-5} width={10} height={10} rx={1} />,
	undone: <circle r={4.75} />,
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
	height: number;
	always: boolean;
}) {
	const { piece, state, spot, width, height } = props;
	const note = useRef<HTMLDivElement>(null);
	const [cut, setCut] = useState(false);
	useLayoutEffect(() => {
		const words = note.current?.parentElement?.querySelector(`[data-id="${CSS.escape(piece.id)}"] .words`);
		setCut(words ? words.scrollHeight > words.clientHeight + 2 : false);
	}, [piece.id]);
	const needed = props.always || cut || state !== "holds";
	const left = Math.min(Math.max(0, spot.x - 12), Math.max(0, width - 320));
	// Near the end of the picture it goes above, or the page would grow to make room for it.
	const place =
		spot.y > 200 && spot.y > height - 150
			? { bottom: height - spot.y + 18 }
			: { top: spot.y + (props.always ? 18 : spot.lines * LINE - 2) };
	return (
		<div
			data-slot="note"
			className="pointer-events-none absolute z-20 grid w-80 max-w-full gap-1 rounded-lg border bg-popover px-3 py-2.5 text-xs/relaxed shadow-md"
			ref={note}
			hidden={!needed}
			style={{ left, ...place, display: needed ? undefined : "none" }}
		>
			<Glyph state={state}>
				<span className="font-medium">{stateWords[state]}</span>{" "}
				<span className="text-muted-foreground">{kindWords[piece.kind]}</span>
			</Glyph>
			{(props.always || cut || !known(state)) && <p className="text-sm/snug">{piece.claim}</p>}
			{state !== "holds" && (
				<p className="wrap-anywhere text-muted-foreground">{props.because ?? stateMeans[state]}</p>
			)}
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

/** A mark of the picture, beside words. */
export function Glyph({
	state,
	children,
	className,
}: {
	state: State;
	children?: ReactNode;
	className?: string;
}) {
	return (
		<span data-state={state} className={cn("inline-flex min-w-0 items-start gap-1.5", className)}>
			<svg viewBox="-8 -8 16 16" className="h-[1lh] w-4 shrink-0" aria-hidden="true">
				<g className="mark">{shapes[state]}</g>
			</svg>
			<span className="min-w-0">{children ?? <span className="sr-only">{stateWords[state]}</span>}</span>
		</span>
	);
}
