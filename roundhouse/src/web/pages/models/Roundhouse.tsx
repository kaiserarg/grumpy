// The roundhouse from above: one stall per model that is on, and the turntable pointing at the one used last.
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import {
	type KeyboardEvent,
	type PointerEvent,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import type { Engine } from "../../../shared/engine.ts";
import type { LocalFile } from "../../../shared/local.ts";
import type { Model, ModelWork, Provider } from "../../../shared/model.ts";
import { useEvents } from "../../lib/data.ts";
import { ago, short } from "../../lib/words.ts";
import { Button, IconButton, Lamp, type State } from "../../ui/index.tsx";
import { act, can, doesWords, longWords, patchModel, priceWords, speedWords, stateOf } from "./data.ts";
import { runs, runsOn } from "./runsOn.ts";

type Stall = { model: Model; provider: Provider; file?: LocalFile };
type Place = Stall & {
	/** Middle of the stall and its two walls, as angles. 0 points right, down is positive. */
	angle: number;
	from: number;
	to: number;
	side: "home" | "cloud";
};

/** A model of our own engine has a server of its own, which says more than its provider. */
const lamp = ({ provider, file }: Stall): [State, string] =>
	provider.enabled && file ? runs(file) : stateOf(provider);

const row = 25; // height of a name
const most = 22; // on one side; the lists below have the rest

/** Names need even steps down the page, so stalls are even in height, not in angle. They stay within 58 degrees. */
function lay(stalls: Stall[], side: Place["side"], radius: number): Place[] {
	const step = Math.min(44, (radius * 1.7) / Math.max(1, stalls.length));
	const top = (-step * stalls.length) / 2;
	const at = (index: number) => {
		const angle = Math.asin(Math.max(-0.999, Math.min(0.999, (top + step * index) / radius)));
		return side === "cloud" ? angle : Math.PI - angle;
	};
	return stalls.map((stall, index) => ({
		...stall,
		side,
		angle: at(index + 0.5),
		from: at(index),
		to: at(index + 1),
	}));
}
/** On a phone: half a circle above the turntable, in equal steps. */
function layArc(home: Stall[], cloud: Stall[]): Place[] {
	const gap = home.length && cloud.length ? 0.6 : 0;
	const total = home.length + cloud.length + gap;
	const step = Math.min(0.42, (Math.PI * 0.94) / total);
	const start = -Math.PI / 2 - (step * total) / 2;
	return [...home, ...cloud].map((stall, index) => {
		const from = start + step * (index + (index >= home.length ? gap : 0));
		const side = index < home.length ? "home" : "cloud";
		return { ...stall, side, from, to: from + step, angle: from + step / 2 };
	});
}

const at = (angle: number, radius: number) =>
	`${(Math.cos(angle) * radius).toFixed(2)} ${(Math.sin(angle) * radius).toFixed(2)}`;
/** Part of a ring between two radiuses. */
const wedge = (from: number, to: number, inner: number, outer: number) => {
	const turn = to > from ? 1 : 0;
	return `M${at(from, inner)}L${at(from, outer)}A${outer} ${outer} 0 0 ${turn} ${at(to, outer)}L${at(to, inner)}A${inner} ${inner} 0 0 ${1 - turn} ${at(from, inner)}Z`;
};
const degrees = (angle: number) => (angle * 180) / Math.PI;

export function Roundhouse(props: {
	models: Model[];
	providers: Provider[];
	work: { models: Record<string, ModelWork>; last: { model: string; at: string } | null } | undefined;
	files: LocalFile[];
	engines: Engine[];
	onEdit: (model: Model) => void;
}) {
	const byId = new Map(props.providers.map((provider) => [provider.id, provider]));
	const on = props.models
		.flatMap((model) => {
			const provider = byId.get(model.provider);
			const file = props.files.find((one) => model.id === `engine/${one.id}`);
			return model.enabled && provider?.enabled ? [{ model, provider, file }] : [];
		})
		.sort(
			(a, b) =>
				b.model.tier - a.model.tier || a.model.label.localeCompare(b.model.label, "en", { numeric: true }),
		);
	const answers = (stall: Stall) => props.work?.models[stall.model.id]?.answers ?? 0;
	// Too many to draw: the ones that get used stay.
	const fit = (side: Stall[]) => {
		const kept = new Set([...side].sort((a, b) => answers(b) - answers(a)).slice(0, most));
		return side.filter((stall) => kept.has(stall));
	};
	const home = fit(on.filter((stall) => stall.model.local));
	const cloud = fit(on.filter((stall) => !stall.model.local));

	const [frame, width] = useWidth();
	const narrow = width < 620;
	const radius = narrow
		? Math.min(210, width / 2 - 6)
		: Math.max(150, (Math.max(home.length, cloud.length) * row) / 1.7);
	const places = narrow
		? layArc(home, cloud)
		: [...lay(home, "home", radius), ...lay(cloud, "cloud", radius)];

	const [routed, setRouted] = useState<{ model: string; at: string }>();
	useEvents(
		useCallback((event) => {
			const chosen = (event.data as { chosen?: unknown } | undefined)?.chosen;
			if (event.topic === "routing" && typeof chosen === "string")
				setRouted({ model: chosen, at: new Date().toISOString() });
		}, []),
	);
	const last = routed ?? props.work?.last ?? null;
	const [chosen, choose] = useState<string>();
	const [pointed, point] = useState<string>();
	const shown =
		places.find((place) => place.model.id === pointed) ??
		places.find((place) => place.model.id === chosen) ??
		places.find((place) => place.model.id === last?.model) ??
		places[0];
	const lit = places.find((place) => place.model.id === last?.model);

	const table = radius * 0.27;
	// No taller than what is in it: a few models leave the ends of the circle empty.
	const reach = Math.max(
		table,
		...places.flatMap((place) => [place.from, place.to]).map((one) => Math.abs(Math.sin(one)) * radius),
	);
	const height = narrow ? radius + radius * 0.3 + 8 : reach * 2 + 60;
	const middle = narrow ? radius + 4 : height / 2;
	const inner = radius * (narrow ? 0.62 : 0.64);

	const step = (by: number) => {
		const index = shown ? places.indexOf(shown) : 0;
		const next = places[(index + by + places.length) % places.length];
		if (next) choose(next.model.id);
		point(undefined); // the keyboard wins over a mouse that was left lying there
		return next;
	};
	const names = useRef(new Map<string, HTMLButtonElement>());
	const keys = (event: KeyboardEvent) => {
		const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
		if (!by) return;
		event.preventDefault();
		const next = step(by);
		if (next) names.current.get(next.model.id)?.focus();
	};
	const nearest = (event: PointerEvent<SVGSVGElement>) => {
		const box = event.currentTarget.getBoundingClientRect();
		const angle = Math.atan2(event.clientY - box.top - middle, event.clientX - box.left - width / 2);
		const [first] = [...places].sort((a, b) => Math.abs(a.angle - angle) - Math.abs(b.angle - angle));
		if (first) choose(first.model.id);
	};

	const engine = Math.min(13, radius * (places[0] ? Math.abs(places[0].to - places[0].from) : 1) * 0.36);
	const left = on.length - places.length;
	return (
		<div className="models-house">
			<div ref={frame} className="models-plan" style={{ height }}>
				{width > 0 && (
					<>
						<svg
							width={width}
							height={height}
							viewBox={`${-width / 2} ${-middle} ${width} ${height}`}
							aria-hidden="true"
							onPointerUp={narrow ? nearest : undefined}
						>
							{places.map((place) => {
								const { model } = place;
								const [state] = lamp(place);
								return (
									// biome-ignore lint/a11y/noStaticElementInteractions: the names beside it are the buttons; this is a bigger place to point at
									<g
										key={model.id}
										className={`stall ${state} ${place === shown ? "shown" : ""} ${place === lit ? "lit" : ""}`}
										onPointerEnter={(event) => event.pointerType === "mouse" && point(model.id)}
										onPointerLeave={() => point(undefined)}
										onClick={narrow ? undefined : () => choose(model.id)}
									>
										<path className="floor" d={wedge(place.from, place.to, inner, radius)} />
										<path className="track" d={`M${at(place.angle, table)}L${at(place.angle, radius - 8)}`} />
										<g transform={`rotate(${degrees(place.angle)})`}>
											<rect
												className="engine"
												x={inner + (radius - inner) * 0.24}
												y={-engine / 2}
												width={(radius - inner) * 0.6}
												height={engine}
												rx={2}
											/>
										</g>
									</g>
								);
							})}
							{places.map((place) => (
								<path
									key={place.model.id}
									className="wall"
									d={`M${at(place.from, inner)}L${at(place.from, radius)}A${radius} ${radius} 0 0 ${place.to > place.from ? 1 : 0} ${at(place.to, radius)}L${at(place.to, inner)}`}
								/>
							))}
							{lit && (
								<path
									className="way"
									d={`M${at(lit.angle, table)}L${at(lit.angle, inner + (radius - inner) * 0.24)}`}
								/>
							)}
							<circle className="pit" r={table} />
							<Bridge angle={lit ? degrees(lit.angle) : narrow ? -90 : 0} length={table} lit={!!lit} />
						</svg>
						{!narrow && (
							// biome-ignore lint/a11y/noStaticElementInteractions: arrow keys move between the buttons inside
							<div className="names" onKeyDown={keys} onPointerLeave={() => point(undefined)}>
								{places.map((place) => {
									const { model, side } = place;
									const x = width / 2 + Math.cos(place.angle) * radius;
									const [state, word] = lamp(place);
									return (
										<button
											key={model.id}
											ref={(button) => {
												if (button) names.current.set(model.id, button);
												else names.current.delete(model.id);
											}}
											type="button"
											className={`${side} ${place === shown ? "shown" : ""}`}
											aria-pressed={place === shown}
											tabIndex={place === shown ? 0 : -1}
											style={{
												top: middle + Math.sin(place.angle) * radius - row / 2,
												height: row,
												...(side === "cloud"
													? { left: x + 10, maxWidth: width - x - 10 }
													: { right: width - x + 10, maxWidth: x - 10 }),
											}}
											onPointerEnter={() => point(model.id)}
											onClick={() => choose(model.id)}
										>
											<span>{model.label}</span>
											{state !== "go" && !(place.file && state === "idle") && (
												<Lamp state={state}>{word}</Lamp>
											)}
										</button>
									);
								})}
							</div>
						)}
						{!narrow &&
							[
								places.find((place) => place.side === "home"),
								places.find((place) => place.side === "cloud"),
							].map(
								(first) =>
									first && (
										<p
											key={first.side}
											className="side"
											style={{
												top: middle + Math.sin(first.angle) * radius - row / 2 - 24,
												[first.side === "home" ? "right" : "left"]:
													width / 2 + Math.abs(Math.cos(first.angle)) * radius + 10,
											}}
										>
											{first.side === "home" ? "On this machine" : "In the cloud"}
										</p>
									),
							)}
					</>
				)}
			</div>
			{shown && (
				<Shown
					stall={shown}
					work={props.work?.models[shown.model.id]}
					last={last?.model === shown.model.id ? last.at : undefined}
					engines={props.engines}
					onEdit={props.onEdit}
					step={narrow && places.length > 1 ? step : undefined}
				/>
			)}
			{left > 0 && (
				<p className="quiet models-left">
					{left} more {left === 1 ? "is" : "are"} on. The drawing shows the ones you use most.
				</p>
			)}
		</div>
	);
}

/** Turns the short way round. */
function Bridge({ angle, length, lit }: { angle: number; length: number; lit: boolean }) {
	const turned = useRef(angle);
	const difference = ((((angle - turned.current) % 360) + 540) % 360) - 180;
	turned.current += difference;
	return (
		<g className={`bridge ${lit ? "lit" : ""}`} style={{ transform: `rotate(${turned.current}deg)` }}>
			<rect x={-length + 3} y={-8} width={length * 2 - 6} height={16} />
			<path d={`M${-length + 3} -3.5H${length - 3}M${-length + 3} 3.5H${length - 3}`} />
			<circle r={3} />
		</g>
	);
}

function Shown(props: {
	stall: Stall;
	work: ModelWork | undefined;
	last: string | undefined;
	engines: Engine[];
	onEdit: (model: Model) => void;
	step?: (by: number) => void;
}) {
	const { model, provider, file } = props.stall;
	const [state, word] = lamp(props.stall);
	const on = file && runsOn(file, props.engines);
	return (
		<section className="models-shown" aria-label="The model pointed at">
			<div className="head">
				<h2>{model.label}</h2>
				{props.step && (
					<span className="steps">
						<IconButton label="Previous model" onPress={() => props.step?.(-1)}>
							<CaretLeft size={18} />
						</IconButton>
						<IconButton label="Next model" onPress={() => props.step?.(1)}>
							<CaretRight size={18} />
						</IconButton>
					</span>
				)}
			</div>
			<p className="where">
				<span>{provider.name}</span> <Lamp state={state}>{word}</Lamp>
			</p>
			<dl>
				<dt>Price</dt>
				<dd>
					{priceWords(model)}
					{longWords(model).map((words) => (
						<span className="quiet" key={words}>
							{words}
						</span>
					))}
				</dd>
				{file && (
					<>
						<dt>Engine</dt>
						<dd>{on?.build ? `${on.engine.name} ${on.build.label}` : "None yet"}</dd>
					</>
				)}
				<dt>Reads</dt>
				<dd>
					Up to {short(model.context)} tokens; {can(model)}
				</dd>
				<dt>Speed</dt>
				<dd>{speedWords(props.work)}</dd>
				<dt>For you</dt>
				<dd>
					{doesWords(props.work)}
					{props.last && <span className="quiet">Used last, {ago(props.last)}</span>}
				</dd>
			</dl>
			<div className="do">
				<Button small onPress={() => props.onEdit(model)}>
					Edit
				</Button>
				<Button small onPress={() => act(patchModel(model.id, { enabled: false }), `${model.label} is off.`)}>
					Turn off
				</Button>
			</div>
		</section>
	);
}

function useWidth() {
	const frame = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => setWidth(frame.current?.clientWidth ?? 0), []);
	useEffect(() => {
		const watch = new ResizeObserver(([entry]) => entry && setWidth(Math.floor(entry.contentRect.width)));
		if (frame.current) watch.observe(frame.current);
		return () => watch.disconnect();
	}, []);
	return [frame, width] as const;
}
