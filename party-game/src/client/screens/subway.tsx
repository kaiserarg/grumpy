import { useEffect, useRef } from "react";
import { settings } from "../../game/settings.ts";
import type { Id, MapLine } from "../../game/types.ts";
import { LineMapView, MapEditor } from "../line-map.tsx";
import { useNow, useRoom } from "../room-context.tsx";
import { Scores, Waiting, Who, WriteBox, Written } from "../ui.tsx";

/** PLACEHOLDER SCREENS for the subway set. The real ones wait for the design. */

type Text = { target: string; covered: boolean; text: string | null };

const double = (times: number) => (times > 1 ? " (double points)" : "");
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

export function Interrupt() {
	const { v, s, name, playing } = useRoom();
	const step = v.phase.name.split(":")[2];
	if (step === "results") {
		return <InterruptResults />;
	}
	if (step === "tip" || step === "saleTip") {
		return <PassTheHat sale={step === "saleTip"} />;
	}
	if (!playing) {
		return <Waiting />;
	}
	if (step === "pack") {
		const extra = s["extra"] as { for: Id; text: string | null } | null;
		return (
			<>
				<h1>Pack something for someone else to sell</h1>
				<p>
					Hint: <b>{s["hint"]}</b>
				</p>
				<WriteBox
					action="pack"
					max={settings.interrupt.thingLength}
					saved={s["text"] ?? null}
					label="One thing. A stranger will have to sell it."
				/>
				{extra && (
					<>
						<h2>And one for {name(extra.for)}</h2>
						<WriteBox
							action="packFor"
							max={settings.interrupt.thingLength}
							saved={extra.text}
							focus={false}
							label={`You’re hunting ${name(extra.for)}, so you choose what they sell.`}
						/>
					</>
				)}
			</>
		);
	}
	const thing = (step === "pitch" ? s["thing"] : s["sale"]) as Text & { by?: Id | null };
	return (
		<>
			<h1>{step === "pitch" ? "Sell this" : "Clearance sale. Everybody sells this"}</h1>
			<blockquote>
				<Written item={thing} />
			</blockquote>
			{thing.by && (
				<p>
					Nobody wanted it. Packed by <Who id={thing.by} />.
				</p>
			)}
			<WriteBox
				action="pitch"
				max={settings.interrupt.pitchLength}
				saved={s["text"] ?? null}
				label="Sorry to interrupt your ride, but…"
			/>
		</>
	);
}

function PassTheHat({ sale }: { sale: boolean }) {
	const { v, s, act } = useRoom();
	const now = useNow(250);
	const pitches = s["pitches"] as Array<
		Text & { i: number; mine: boolean; tip: number; thing?: Text }
	>;
	const coins = s["coins"] as number;
	const tips = pitches.map((p) => p.tip);
	const left = coins - tips.reduce((a, b) => a + b, 0);
	const set = (k: number, n: number) =>
		act({ do: "tip", coins: tips.map((t, j) => (j === k ? n : t)) });
	return (
		<>
			<h1>{sale ? "Clearance sale. Coins count double" : "Pass the hat"}</h1>
			{sale && (
				<blockquote>
					<Written item={s["sale"] as Text} />
				</blockquote>
			)}
			{s["carloads"] > 1 && (
				<p>
					Carload {s["carload"]} of {s["carloads"]}
				</p>
			)}
			<p>
				{coins > 0 && `You have ${left} of ${coins} coins left. `}Coins in the hat: {s["hat"]}
			</p>
			<div className="grid">
				{pitches.map((p, k) =>
					now < v.phase.startedAt + k * s["each"] ? (
						<section key={p.i} className="card">
							<p>Someone is clearing their throat…</p>
						</section>
					) : (
						<section key={p.i} className="card">
							{p.thing && (
								<p>
									Selling: <Written item={p.thing} />
								</p>
							)}
							<p>
								Sorry to interrupt your ride, but <Written item={p} />
							</p>
							{p.mine ? (
								<small>Yours</small>
							) : (
								coins > 0 && (
									<p>
										<button
											type="button"
											aria-label="Take a coin back"
											disabled={p.tip === 0}
											onClick={() => set(k, p.tip - 1)}
										>
											−
										</button>{" "}
										{p.tip}{" "}
										<button
											type="button"
											className="add"
											aria-label="Add a coin"
											disabled={left === 0}
											onClick={() => set(k, p.tip + 1)}
										>
											+
										</button>
									</p>
								)
							)}
						</section>
					),
				)}
			</div>
		</>
	);
}

function InterruptResults() {
	const { s } = useRoom();
	type Sold = Text & { i: number; by: Id; coins: number };
	return (
		<>
			<h1>What everyone made</h1>
			<div className="grid">
				{(s["pitches"] as Array<Sold & { thing: Text; packer: Id; best: boolean }>).map((p) => (
					<section key={p.i} className={`card ${p.best ? "right" : ""}`}>
						<p>
							<Who id={p.by} />: <Written item={p} />
						</p>
						<p>
							<Written item={p.thing} /> packed by <Who id={p.packer} />
						</p>
						<b>
							{p.coins} coins{p.best && ". Best seller"}
						</b>
					</section>
				))}
			</div>
			<h2>
				Clearance: <Written item={s["sale"] as Text} />
			</h2>
			<ul>
				{(s["salePitches"] as Array<Sold>).map((p) => (
					<li key={p.i}>
						<Who id={p.by} />: <Written item={p} /> <b>{p.coins} coins</b>
					</li>
				))}
			</ul>
			<Scores of={s["scores"]} title="Points" />
		</>
	);
}

export function Seats() {
	const { v, s, act, you, playing, name } = useRoom();
	const now = useNow(250);
	const step = v.phase.name.split(":")[2];
	type Stranger = { object: string; sign: boolean; stops: number; left?: boolean };
	const strangers = s["strangers"] as Array<Stranger>;
	const title = `Stop ${s["stop"]} of ${s["of"]}: ${s["name"]}${double(s["times"])}`;
	const gains = (s["gains"] ?? {}) as Record<Id, number>;

	if (step === "grandma") {
		const sitters = s["sitters"] as Array<Id>;
		const sitting = you !== null && sitters.includes(you);
		return (
			<>
				<p>{title}</p>
				<h1>Grandma got on</h1>
				<blockquote>“{s["line"]}”</blockquote>
				<p>
					Pretending to sleep keeps your points if{" "}
					{s["needStand"] > 1 ? `${s["needStand"]} others stand` : "someone else stands"} up. If
					nobody does, every sleeper gets nothing.
				</p>
				{!playing ? (
					<Waiting />
				) : sitting ? (
					<div className="big">
						{[true, false].map((on) => (
							<button
								key={String(on)}
								type="button"
								aria-pressed={s["sleep"] === on}
								onClick={() => act({ do: "sleep", on })}
							>
								{on ? "Pretend to sleep" : "Stand up for 1 point"}
							</button>
						))}
					</div>
				) : (
					<>
						<p>Who’s about to pretend to be asleep? 1 point if you’re right.</p>
						<div className="big">
							{sitters.map((id) => (
								<button
									key={id}
									type="button"
									aria-pressed={s["point"] === id}
									onClick={() => act({ do: "point", who: id })}
								>
									<Who id={id} />
								</button>
							))}
						</div>
					</>
				)}
			</>
		);
	}
	if (step === "answer") {
		return (
			<>
				<h1>{s["safe"] ? "Grandma has a seat" : "Nobody stood up. Shame on everyone"}</h1>
				<ul>
					{Object.entries(s["slept"] as Record<Id, boolean>).map(([id, slept]) => (
						<li key={id}>
							<Who id={id} /> {slept ? "pretended to sleep" : "stood up"}
						</li>
					))}
					{Object.entries(s["points"] as Record<Id, Id>).map(([id, at]) => (
						<li key={id}>
							<Who id={id} /> pointed at {name(at)} {gains[id] ? `(${signed(gains[id])})` : ""}
						</li>
					))}
				</ul>
				<Scores of={s["totals"]} />
			</>
		);
	}
	const places = (s["places"] ?? {}) as Record<Id, { seat: number; wait: number; behind: boolean }>;
	const sat = (s["sat"] ?? {}) as Record<Id, number>;
	return (
		<>
			<h1>{title}</h1>
			<p>
				{step === "stand"
					? "Stand in front of someone who’s about to leave. The longest wait gets the seat."
					: "Doors open"}
			</p>
			{step === "stand" && s["canCut"] && now < s["cutUntil"] && (
				<button type="button" onClick={() => act({ do: "cut" })}>
					Cut in front of {name(v.match!.hunts.find((h) => h.hunter === you)?.target)}
				</button>
			)}
			{(s["cuts"] as Array<{ hunter: Id; target: Id }> | undefined)?.map((c) => (
				<p key={c.hunter}>
					{name(c.hunter)} cut in front of {name(c.target)}.
				</p>
			))}
			<div className="grid">
				{strangers.map((x, i) => (
					<section key={i} className={`card ${x.left ? "right" : ""}`}>
						<p>
							Stranger {i + 1}, with a <b>{x.object}</b>
						</p>
						<p>{x.sign ? "Looks ready to get up" : "Looks settled"}</p>
						<p>
							<small>Their stop number {x.stops}</small>
						</p>
						{x.left !== undefined && <p>{x.left ? "Got off" : "Stayed"}</p>}
						{step === "stand" && playing && (
							<button
								type="button"
								aria-pressed={places[you!]?.seat === i}
								onClick={() => act({ do: "stand", seat: i })}
							>
								{places[you!]?.seat === i ? "You’re standing here" : "Stand here"}
							</button>
						)}
						<ul>
							{Object.entries(places)
								.filter(([, p]) => p.seat === i)
								.sort((a, b) => b[1].wait - a[1].wait)
								.map(([id, p]) => (
									<li key={id}>
										<Who id={id} /> waited {p.wait}
										{p.behind && ", cut in front of"}
									</li>
								))}
						</ul>
					</section>
				))}
			</div>
			{step === "doors" && (
				<ul>
					{Object.entries(sat).map(([id, n]) => (
						<li key={id}>
							<Who id={id} /> got a seat: +{n}
						</li>
					))}
					{Object.keys(sat).length === 0 && <li>Nobody got a seat.</li>}
				</ul>
			)}
			<Scores of={s["totals"]} />
		</>
	);
}

export function Trains() {
	const { v, s, act, you, playing, name } = useRoom();
	const step = v.phase.name.split(":")[2];
	const places = s["places"] as [string, string];
	const counts = s["counts"] as [number, number];
	const mine = s["mine"] as { side: 0 | 1; excuse: string | null } | null;
	const peek = s["peek"] as { who: Id; side: 0 | 1 } | null;
	type Rider = Partial<Text> & {
		id: Id;
		thing: string;
		follows?: Id | null;
		says?: number | null;
		side?: 0 | 1;
		took?: 0 | 1;
	};
	const riders = s["riders"] as Array<Rider>;
	const me = riders.find((r) => r.id === you);
	const lines = s["lines"] as Array<string> | undefined;
	return (
		<>
			<p>
				Ride {s["ride"]} of {s["of"]}
				{double(s["times"])}
			</p>
			<h1>
				{step === "ticket"
					? "Two trains"
					: step === "explain"
						? `Why do you have ${me?.thing.replace(/^./, (c) => c.toLowerCase()) ?? "that"}?`
						: step === "follow"
							? "Find someone on your train"
							: "The doors close"}
			</h1>
			<ul>
				{places.map((p, i) => (
					<li key={p}>
						{mine?.side === i ? <b>{p} (your train)</b> : p}: {counts[i]} riders
					</li>
				))}
			</ul>
			{s["canPeek"] && (
				<button type="button" onClick={() => act({ do: "peek" })}>
					Look at {name(v.match!.hunts.find((h) => h.hunter === you)?.target)}’s ticket
				</button>
			)}
			{peek && (
				<p>
					You looked: {name(peek.who)} is going to <b>{places[peek.side]}</b>.
				</p>
			)}
			{step === "explain" && playing && (
				<WriteBox
					action="explain"
					max={settings.trains.length}
					saved={mine?.excuse ?? null}
					label="Explain yourself. You can lie."
				/>
			)}
			<div className="grid">
				{riders.map((r) => (
					<section key={r.id} className="card">
						<p>
							<Who id={r.id} /> has: <b>{r.thing}</b>
						</p>
						{r.target && (
							<p>
								<Written item={{ target: r.target, covered: r.covered!, text: r.text }} />
							</p>
						)}
						{lines && r.says !== null && r.says !== undefined && <p>Says: “{lines[r.says]}”</p>}
						{r.follows && <p>Following {name(r.follows)}</p>}
						{step === "follow" && playing && r.id !== you && (
							<button
								type="button"
								className="follow"
								aria-pressed={me?.follows === r.id}
								onClick={() => act({ do: "follow", who: r.id })}
							>
								{me?.follows === r.id ? "You’re following them" : "Follow"}
							</button>
						)}
						{r.side !== undefined && (
							<p>
								Meant to go to <b>{places[r.side]}</b>.{" "}
								{r.took === r.side ? "Made it." : `Ended up at ${places[r.took!]}.`}{" "}
								{signed(s["gains"][r.id])}
							</p>
						)}
					</section>
				))}
			</div>
			{lines && playing && (
				<div className="row">
					{lines.map((l, i) => (
						<button
							key={l}
							type="button"
							className="quiet"
							aria-pressed={me?.says === i}
							onClick={() => act({ do: "say", line: i })}
						>
							{l}
						</button>
					))}
				</div>
			)}
			<Scores of={s["totals"]} />
		</>
	);
}

export function Maps() {
	const { v, s, act, you, name, playing } = useRoom();
	const step = v.phase.name.split(":")[2];
	const save = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(save.current), []);

	if (step === "try") {
		return playing ? (
			<>
				<h1>Try the lines</h1>
				<p>Click to add stops. This one doesn’t count.</p>
				<MapEditor start={[]} most={settings.maps.lines} />
			</>
		) : (
			<Waiting />
		);
	}
	if (step === "draw") {
		if (!s["lines"] || s["finished"]) {
			return <Waiting />;
		}
		return (
			<>
				<h1>Draw “{s["title"]}”</h1>
				<MapEditor
					start={s["lines"]}
					most={s["most"]}
					onChange={(lines) => {
						clearTimeout(save.current);
						save.current = setTimeout(() => act({ do: "draft", lines }), 300);
					}}
					onDone={(lines) => {
						clearTimeout(save.current);
						act({ do: "finish", lines });
					}}
				/>
			</>
		);
	}
	if (step === "rename") {
		const jobs = (s["jobs"] ?? []) as Array<{
			i: number;
			target: string;
			lines: Array<MapLine>;
			text: string | null;
		}>;
		if (jobs.length === 0) {
			return <Waiting />;
		}
		return (
			<>
				<h1>What is this a map of?</h1>
				<p>Write a fake title that people will believe.</p>
				<div className="row">
					{jobs.map((j, k) => (
						<section key={j.i} className="card">
							<HideableMap target={j.target} lines={j.lines} covered={false} width={380} />
							<WriteBox
								action="rename"
								extra={{ map: j.i }}
								max={settings.maps.length}
								saved={j.text}
								focus={k === 0}
								label={`Fake title for map ${k + 1}`}
							/>
						</section>
					))}
				</div>
			</>
		);
	}
	const open = step === "reveal";
	type Title = {
		k: number;
		target: string;
		text: string;
		mine: boolean;
		real?: boolean;
		by?: Id | null;
	};
	const picks = (s["picks"] ?? {}) as Record<Id, number>;
	return (
		<>
			<h1>{open ? `Drawn by ${name(s["artist"])}` : "What’s the real title?"}</h1>
			<p>
				Map {s["number"]} of {s["ofMaps"]}.{" "}
				{!open && s["role"] === "artist" && "Only you know this one is yours."}
				{!open && s["role"] === "faker" && "You renamed this one. Find the real title."}
			</p>
			<div className="row">
				<HideableMap target={s["target"]} lines={s["lines"]} covered={s["covered"]} width={560} />
				<div className="titles">
					{(s["titles"] as Array<Title>).map((t) => (
						<section key={t.k} className={`card ${t.real ? "right" : ""}`}>
							{v.hidden.includes(t.target) ? <em>(hidden for you)</em> : <b>{t.text}</b>}{" "}
							{open ? (
								<p>
									{t.real ? "The real title" : t.by ? <Who id={t.by} /> : "Came with the game"}.{" "}
									{Object.entries(picks)
										.filter(([, k]) => k === t.k)
										.map(([id]) => (id === you ? "You" : name(id)))
										.join(", ")}
								</p>
							) : t.mine ? (
								<small>You wrote this</small>
							) : (
								playing &&
								s["role"] !== "artist" && (
									<button
										type="button"
										aria-pressed={s["picked"] === t.k}
										onClick={() => act({ do: "pick", title: t.k })}
									>
										{s["picked"] === t.k ? "Picked" : "Pick"}
									</button>
								)
							)}
							<button
								type="button"
								className="quiet"
								onClick={() => act({ do: "hide", target: t.target })}
							>
								Hide
							</button>
						</section>
					))}
				</div>
			</div>
			{open && <Scores of={s["gains"]} title="This map" />}
		</>
	);
}

function HideableMap({
	target,
	lines,
	covered,
	width,
}: {
	target: string;
	lines: Array<MapLine>;
	covered: boolean;
	width: number;
}) {
	const { v, act } = useRoom();
	if (covered || v.hidden.includes(target)) {
		return <p>{covered ? "(covered)" : "(hidden for you)"}</p>;
	}
	return (
		<div>
			<LineMapView lines={lines} width={width} label="A transit map" />
			<br />
			<button type="button" className="quiet" onClick={() => act({ do: "hide", target })}>
				Hide the map
			</button>
		</div>
	);
}
