import { useEffect, useRef } from "react";
import type { PointerEvent } from "react";
import { settings } from "../../game/settings.ts";
import type { Id, Stroke } from "../../game/types.ts";
import { DrawingPad, Poster } from "../draw.tsx";
import { describePet, Pet } from "../pet.tsx";
import { useConnection, useNow, useRoom } from "../room-context.tsx";
import { Scores, Waiting, Who, WriteBox, Written } from "../ui.tsx";

type Text = { target: string; covered: boolean; text: string | null };

export function Notes() {
	const { v, s, act, playing } = useRoom();
	const step = v.phase.name.split(":")[2];
	const max = settings.notes.length;
	if (step === "write" || step === "reply" || step === "building") {
		if (!playing) {
			return <Waiting />;
		}
		return (
			<>
				<h1>
					{step === "write"
						? "Leave a note"
						: step === "reply"
							? "Someone left you this"
							: "A note from management"}
				</h1>
				{step !== "building" && <p>{s["problem"]}</p>}
				{step === "reply" && (
					<blockquote>
						<Written item={s["note"] as Text} />
					</blockquote>
				)}
				{step === "building" && <blockquote>“{s["management"]}”</blockquote>}
				<WriteBox
					action="write"
					max={max}
					saved={s["text"] ?? null}
					label={
						step === "write"
							? "Complain about it"
							: step === "reply"
								? "It was you. Fight back."
								: "Write a reply"
					}
				/>
			</>
		);
	}
	if (step === "vote" || step === "voteReveal") {
		const open = step === "voteReveal";
		type Fight = {
			i: number;
			problem: string;
			note: Text;
			reply: Text;
			mine: string | null;
			vote: string | null;
			author?: Id;
			replier?: Id;
			votes?: Record<string, number>;
			unjudged?: boolean;
		};
		return (
			<>
				<h1>
					{!open
						? "Take sides"
						: (s["fights"] as Array<Fight>).every((f) => f.unjudged)
							? "Too close to call"
							: "And the winner is…"}
				</h1>
				<div className="grid">
					{(s["fights"] as Array<Fight>).map((f) => (
						<section key={f.i} className="card">
							<p>{f.problem}</p>
							{(["note", "reply"] as const).map((side) => (
								<div key={side}>
									<blockquote>
										<Written item={f[side]} />
									</blockquote>
									{open ? (
										<p>
											<Who id={side === "note" ? f.author! : f.replier!} />
											{!f.unjudged && `: ${f.votes![side]} votes`}
										</p>
									) : (
										playing &&
										!f.mine && (
											<button
												type="button"
												aria-pressed={f.vote === side}
												onClick={() => act({ do: "vote", fight: f.i, side })}
											>
												The {side} wins
											</button>
										)
									)}
								</div>
							))}
							{f.unjudged && <p>Nobody is left to judge this one. A point each.</p>}
							{f.mine && !open && <p>You wrote the {f.mine}, so no vote for you.</p>}
						</section>
					))}
				</div>
			</>
		);
	}
	const picked = s["picked"] as Array<number>;
	const replies = s["replies"] as Array<
		Text & { i: number; mine: boolean; by?: Id; votes?: number }
	>;
	return (
		<>
			<blockquote>“{s["management"]}”</blockquote>
			<h1>
				{step === "pick"
					? `Pick your ${s["picks"] === 1 ? "favorite" : "two favorites"}`
					: "Who wrote what"}
			</h1>
			<div className="grid">
				{replies.map((r) => (
					<section key={r.i} className="card">
						<p>
							<Written item={r} />
						</p>
						{r.by ? (
							<p>
								<Who id={r.by} />: {r.votes} picks
							</p>
						) : r.mine ? (
							<small>Yours</small>
						) : (
							playing && (
								<button
									type="button"
									aria-pressed={picked.includes(r.i)}
									onClick={() =>
										act({
											do: "pick",
											picks: picked.includes(r.i)
												? picked.filter((x) => x !== r.i)
												: [...picked, r.i].slice(-s["picks"]),
										})
									}
								>
									{picked.includes(r.i) ? "Picked" : "Pick"}
								</button>
							)
						)}
					</section>
				))}
			</div>
			{s["scores"] && <Scores of={s["scores"]} title="Points" />}
		</>
	);
}

export function Shower() {
	const { v, s, act, you, playing } = useRoom();
	const c = useConnection();
	const now = useNow(100);
	const step = v.phase.name.split(":")[2];
	// This screen starts over when the water starts, with the key still down.
	const held = useRef(
		you !== null && !!(s[step === "ready" ? "holding" : "inside"] as Array<Id>)?.includes(you),
	);

	useEffect(() => {
		if (!playing || step === "results") {
			return;
		}
		const down = () => {
			if (held.current) {
				return;
			}
			held.current = true;
			act({ do: "hold" });
		};
		const up = () => {
			if (!held.current) {
				return;
			}
			held.current = false;
			act({ do: "release", at: c.now() });
		};
		const typing = (e: Event) =>
			e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
		const keyDown = (e: KeyboardEvent) => {
			if (typing(e)) {
				return;
			}
			if (e.code === "Space") {
				e.preventDefault();
				if (!e.repeat && step === "ready") {
					down();
				}
			}
			if (e.code === "KeyF" && !e.repeat) {
				act({ do: "flush" });
			}
		};
		const keyUp = (e: KeyboardEvent) => {
			if (e.code === "Space") {
				up();
			}
		};
		const press = (e: Event) => {
			if (step === "ready" && e.target instanceof Element && e.target.closest("[data-shower]")) {
				down();
			}
		};
		addEventListener("keydown", keyDown);
		addEventListener("keyup", keyUp);
		addEventListener("pointerdown", press);
		addEventListener("pointerup", up);
		addEventListener("blur", up);
		return () => {
			removeEventListener("keydown", keyDown);
			removeEventListener("keyup", keyUp);
			removeEventListener("pointerdown", press);
			removeEventListener("pointerup", up);
			removeEventListener("blur", up);
		};
	}, [playing, step, act, c]);

	const title = s["practice"]
		? "Practice shower"
		: `Round ${s["round"]}, shower ${s["number"]} of ${s["of"]}${s["times"] > 1 ? " (double points)" : ""}`;
	if (step === "results") {
		type Row = {
			seconds: number | null;
			iced: boolean;
			bonus: number;
			hunted: number;
			points: number;
		};
		return (
			<>
				<h1>{title}</h1>
				<ul>
					{Object.entries(s["rows"] as Record<Id, Row>).map(([id, r]) => (
						<li key={id}>
							<Who id={id} />{" "}
							{r.seconds === null
								? "never got in"
								: r.iced
									? "got iced"
									: `${r.seconds} seconds${r.bonus ? `, last out +${r.bonus}` : ""}${r.hunted ? `, hunted -${r.hunted}` : ""}: ${r.points} points`}
						</li>
					))}
				</ul>
				{(s["flushes"] as Array<{ by: Id }>).map((f, i) => (
					<p key={i}>
						<Who id={f.by} /> flushed.
					</p>
				))}
				{s["earlyKnock"] && <p>The pipes were bluffing.</p>}
				<Scores of={s["totals"]} />
			</>
		);
	}
	const inside = (s[step === "ready" ? "holding" : "inside"] as Array<Id>) ?? [];
	const out = (s["out"] ?? {}) as Record<Id, number>;
	const me = you !== null && inside.includes(you);
	return (
		<>
			<h1>{title}</h1>
			<p role="status">
				{step === "ready"
					? "Hold the spacebar to get in. Keep holding."
					: s["knocked"]
						? "KNOCK KNOCK. The pipes are knocking!"
						: me
							? "Let go to get out."
							: "You're out."}
			</p>
			{step === "run" && (s["flushes"] as Array<number>).length > 0 && (
				<p role="status">{"FLUSH! ".repeat((s["flushes"] as Array<number>).length)}</p>
			)}
			{playing && (step === "ready" || me) && (
				<button type="button" className="shower" data-shower aria-pressed={me}>
					{step === "run"
						? Math.max(0, (now - s["startedAt"]) / 1000).toFixed(1)
						: me
							? "Holding"
							: "Hold here or hold space"}
				</button>
			)}
			{playing && step === "run" && !me && (
				<button type="button" disabled={!s["canFlush"]} onClick={() => act({ do: "flush" })}>
					Flush the toilet (F){s["huntFlush"] ? ". Your target loses 2." : ""}
				</button>
			)}
			<ul className="curtains">
				{v.match!.players.map((id) => (
					<li key={id} className={inside.includes(id) ? "in" : ""}>
						<Who id={id} />
						<br />
						{inside.includes(id)
							? "In the shower"
							: out[id] !== undefined
								? `Out at ${out[id]}s`
								: "Not in"}
					</li>
				))}
			</ul>
		</>
	);
}

export function Packages() {
	const { v, s, act, you, playing, name, live } = useRoom();
	const step = v.phase.name.split(":")[2];
	const mine = s["mine"] as {
		box: number;
		clue: string;
		item: string;
		good: boolean;
		label: string | null;
	} | null;
	const title = `Delivery ${s["round"]} of ${s["of"]}${s["times"] > 1 ? " (double points)" : ""}`;
	if (step === "look" || step === "label") {
		if (!mine) {
			return <Waiting />;
		}
		return (
			<>
				<h1>{title}</h1>
				<section className="card">
					<p>
						Your package: <b>{mine.item}</b> ({mine.good ? "good, keep it" : "nasty, get rid of it"}
						)
					</p>
					<p>Printed on the box: “{mine.clue}”</p>
				</section>
				{step === "label" && (
					<WriteBox
						action="label"
						max={settings.packages.length}
						saved={mine.label}
						label="Write a label that explains it. You can lie."
					/>
				)}
			</>
		);
	}
	type Box = {
		i: number;
		owner: Id;
		clue: string;
		target: string;
		covered: boolean;
		label: string | null;
		item?: string;
		good?: boolean;
		thieves?: Array<Id>;
	};
	const hands = s["hands"] as Record<Id, number>;
	const peek = s["peek"] as { box: number; good: boolean } | null;
	return (
		<>
			<h1>{step === "steal" ? "Take one that isn’t yours" : "Open them"}</h1>
			<p>{title}</p>
			{s["canPeek"] && step === "steal" && (
				<button type="button" onClick={() => act({ do: "peek" })}>
					Check {name(v.match!.hunts.find((h) => h.hunter === you)?.target)}’s package
				</button>
			)}
			<div className="grid">
				{(s["boxes"] as Array<Box>).map((b) => (
					<section key={b.i} className="card">
						<p>
							<Who id={b.owner} />: “{b.clue}”
						</p>
						<p>
							<Written item={b} />
						</p>
						{peek?.box === b.i && <p>You looked: it’s {peek.good ? "good" : "nasty"}.</p>}
						{step === "open" ? (
							<p>
								<b>{b.item}</b> ({b.good ? "good" : "nasty"}).{" "}
								{b.thieves!.length > 0
									? `Taken by ${b.thieves!.map(name).join(", ")}`
									: "Nobody took it"}
							</p>
						) : (
							<>
								{playing && b.owner !== you && (
									<button
										type="button"
										aria-pressed={hands[you!] === b.i}
										onClick={() => act({ do: "take", box: b.i })}
									>
										{hands[you!] === b.i ? "Your hand is on it" : "Take it"}
									</button>
								)}
								<small>
									{Object.entries(hands)
										.filter(([id, i]) => i === b.i && id !== you)
										.map(([id]) => name(id))
										.join(", ")}
								</small>
							</>
						)}
					</section>
				))}
			</div>
			{step === "open" && <Scores of={s["gains"]} title="This delivery" />}
			<Scores of={s["totals"]} />
			<Cursors live={live} />
		</>
	);
}

/** Other people's hands and cursors, in thousandths of the area they're over. */
function Cursors({ live }: { live: Record<Id, { x: number; y: number }> }) {
	const { name } = useRoom();
	return Object.entries(live).map(([id, p]) => (
		<span key={id} className="cursor" style={{ left: `${p.x / 10}%`, top: `${p.y / 10}%` }}>
			{name(id)}
		</span>
	));
}

export function Pets() {
	const { v, s, act, you, playing, live, name } = useRoom();
	const c = useConnection();
	const step = v.phase.name.split(":")[2];
	const save = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(save.current), []);
	const draft = (strokes: Array<Stroke>) => {
		clearTimeout(save.current);
		save.current = setTimeout(() => act({ do: "draft", strokes }), 300);
	};
	const finish = (strokes: Array<Stroke>) => {
		clearTimeout(save.current);
		act({ do: "finish", strokes });
	};
	const species = s["species"] as string;

	if (step === "look") {
		if (!s["pet"]) {
			return <Waiting />;
		}
		return (
			<>
				<h1>Your {species} is missing. Remember it.</h1>
				<Pet pet={s["pet"]} species={species} size={380} />
			</>
		);
	}
	if (step === "draw") {
		if (!s["strokes"]) {
			return <Waiting />;
		}
		if (s["finished"]) {
			return <Waiting />;
		}
		return (
			<>
				<h1>Draw your {species} from memory. No words.</h1>
				<DrawingPad
					start={s["strokes"]}
					colors={s["colors"]}
					ink={null}
					onChange={draft}
					onDone={finish}
				/>
			</>
		);
	}
	if (step === "ruin") {
		const job = s["job"] as {
			drawing: Array<Stroke>;
			real: Array<number>;
			decoy: Array<number>;
			strokes: Array<Stroke>;
		} | null;
		if (!job || s["finished"]) {
			return <Waiting />;
		}
		return (
			<>
				<h1>Ruin this poster. Make them pick the decoy.</h1>
				<div className="row">
					<DrawingPad
						start={job.strokes}
						under={job.drawing}
						colors={s["colors"]}
						ink={s["ink"]}
						onChange={draft}
						onDone={finish}
					/>
					<div>
						<h3>Decoy</h3>
						<Pet pet={job.decoy} species={species} />
						<h3>Real</h3>
						<Pet pet={job.real} species={species} />
					</div>
				</div>
			</>
		);
	}
	const lineup = s["lineup"] as Array<number>[];
	const real = s["real"] as Array<number> | undefined;
	const decoy = s["decoy"] as Array<number> | undefined;
	const is = (a: Array<number>, b?: Array<number>) => String(a) === String(b);
	const targets = s["targets"] as { poster: string; marks: string };
	const hidden = v.hidden.includes(targets.poster) || s["covered"];
	const move = (e: PointerEvent<HTMLDivElement>) => {
		const box = e.currentTarget.getBoundingClientRect();
		c.point(
			((e.clientX - box.left) / box.width) * 1000,
			((e.clientY - box.top) / box.height) * 1000,
		);
	};
	if (step === "find") {
		return (
			<>
				<h1>Which {species} is it?</h1>
				<p>
					Poster {s["number"]} of {s["ofPosters"]}.{" "}
					{s["role"] === "artist" && "Only you know this one is yours."}
					{s["role"] === "vandal" && "Only you know you ruined this one."}
				</p>
				<div className="row area" onPointerMove={playing ? move : undefined}>
					{hidden ? <p>(hidden)</p> : <Poster strokes={s["strokes"]} label="Lost pet poster" />}
					<div className="grid lineup">
						{lineup.map((p, i) => (
							<button
								key={i}
								type="button"
								disabled={!playing || s["role"] !== null}
								aria-pressed={s["picked"] === i}
								aria-label={describePet(p)}
								onClick={() => act({ do: "pick", pet: i })}
							>
								<Pet pet={p} species={species} size={140} />
								{is(p, real) && <small>Real</small>}
								{is(p, decoy) && <small>Decoy</small>}
							</button>
						))}
					</div>
					<Cursors live={live} />
				</div>
				<HidePoster targets={targets} />
			</>
		);
	}
	const picks = s["picks"] as Record<Id, number>;
	return (
		<>
			<h1>
				Drawn by {name(s["artist"])}
				{s["vandal"] && (s["marks"] as Array<Stroke>).length > 0
					? `, ruined by ${name(s["vandal"])}`
					: ""}
			</h1>
			<div className="row">
				{hidden ? (
					<p>(hidden)</p>
				) : (
					<Poster
						strokes={s["drawing"]}
						marks={s["marks"]}
						label="Poster with the fake marks lit up"
					/>
				)}
				<div className="grid lineup">
					{lineup.map((p, i) => (
						<section key={i} className={`card ${is(p, real) ? "right" : ""}`}>
							<Pet pet={p} species={species} size={120} />
							<b>{is(p, real) ? "Real" : is(p, decoy) ? "Decoy" : ""}</b>
							<small>
								{Object.entries(picks)
									.filter(([, x]) => x === i)
									.map(([id]) => (id === you ? "You" : name(id)))
									.join(", ")}
							</small>
						</section>
					))}
				</div>
			</div>
			<HidePoster targets={targets} />
		</>
	);
}

function HidePoster({ targets }: { targets: { poster: string; marks: string } }) {
	const { act } = useRoom();
	return (
		<p>
			<button
				type="button"
				className="quiet"
				onClick={() => act({ do: "hide", target: targets.poster })}
			>
				Hide the poster
			</button>
			<button
				type="button"
				className="quiet"
				onClick={() => act({ do: "hide", target: targets.marks })}
			>
				Hide only the added marks
			</button>
		</p>
	);
}
