import { settings } from "../../game/settings.ts";
import type { Award, GameSet, Id, Question } from "../../game/types.ts";
import type { RideView, TrustRecord } from "../../game/view.ts";
import { Poster } from "../draw.tsx";
import { LineMapView } from "../line-map.tsx";
import { Pet } from "../pet.tsx";
import { sets } from "../../sets/index.ts";
import { useRoom } from "../room-context.tsx";
import { Scores, Waiting, Who } from "../ui.tsx";

const gameOf = (set: GameSet, id: string | undefined) => set.games.find((g) => g.id === id);
const s1 = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function Lobby() {
	const { v, act, you, set } = useRoom();
	const isHost = v.host === you;
	const here = v.people.filter((p) => !p.watching && p.connected).length;
	const { minPlayers, maxPlayers } = settings.room;
	const games = set.games.length;
	const link = `${location.origin}/${v.code}`;
	return (
		<>
			<h1>Room {v.code}</h1>
			<p>
				Invite link: <code>{link}</code>{" "}
				<button type="button" onClick={() => void navigator.clipboard.writeText(link)}>
					Copy
				</button>
			</p>
			{v.visibility === "public" && (
				<p>This room is public. Everyone in it can see what you write and draw.</p>
			)}
			<p>
				{here} of {maxPlayers} players.{" "}
				{here < minPlayers ? `You need at least ${minPlayers}.` : "Ready when you are."}
			</p>
			{here >= minPlayers && v.botChoices.length > 0 && (
				<fieldset disabled={!isHost}>
					<legend>Bots</legend>
					{v.botChoices.map((n) => (
						<label key={n}>
							<input
								type="radio"
								name="bots"
								checked={v.bots === n}
								onChange={() => act({ do: "bots", bots: n })}
							/>
							{n === 0 ? "None" : s1(n, "bot")}
						</label>
					))}
					{here < settings.bot.judgeBelow && (
						<p>Bots play every game. With two people they vote and tip too, at random.</p>
					)}
				</fieldset>
			)}
			<fieldset disabled={!isHost}>
				<legend>Where</legend>
				{Object.values(sets).map((x) => (
					<label key={x.id}>
						<input
							type="radio"
							name="set"
							checked={v.setId === x.id}
							onChange={() => act({ do: "set", set: x.id })}
						/>
						{x.name}: {x.games.map((g) => g.name).join(", ")}
					</label>
				))}
			</fieldset>
			<fieldset disabled={!isHost}>
				<legend>Match length</legend>
				{(["full", "quick"] as const).map((k) => (
					<label key={k}>
						<input
							type="radio"
							name="kind"
							checked={v.kind === k}
							onChange={() => act({ do: "kind", kind: k })}
						/>
						{k === "full"
							? `Full: all ${games} games, about ${games * 5} minutes`
							: "Quick: two games you vote for, about 10 minutes"}
					</label>
				))}
			</fieldset>
			{v.rule && <p>House rule: {set.houseRules.find((r) => r.id === v.rule)?.text}</p>}
			{isHost ? (
				<button
					type="button"
					className="main"
					disabled={here < minPlayers}
					onClick={() => act({ do: "start" })}
				>
					Start the match
				</button>
			) : (
				<p>Waiting for the host to start.</p>
			)}
			{v.phase.endsAt !== null && <p>Starting soon.</p>}
		</>
	);
}

export function PickGames() {
	const { s, act, playing, set } = useRoom();
	const picked = s["picked"] as Array<number>;
	const choices = s["choices"] as Array<number>;
	if (!playing) {
		return <Waiting />;
	}
	return (
		<>
			<h1>Vote for two games</h1>
			<div className="grid">
				{choices.map((i) => {
					const g = set.games[i];
					return (
						<button
							key={g.id}
							type="button"
							aria-pressed={picked.includes(i)}
							onClick={() =>
								act({
									do: "pickGames",
									games: picked.includes(i)
										? picked.filter((x) => x !== i)
										: [...picked, i].slice(-2),
								})
							}
						>
							<b>{g.name}</b>
							<br />
							{g.rule}
						</button>
					);
				})}
			</div>
		</>
	);
}

export function Intro() {
	const { v, s, act, locked, playing, name, you, set } = useRoom();
	const g = gameOf(set, v.match!.games[v.match!.index]);
	return (
		<>
			<p>
				Game {v.match!.index + 1} of {v.match!.games.length}
			</p>
			<h1>{g?.name}</h1>
			<p>{g?.rule}</p>
			{s["announcement"] && <blockquote>“{s["announcement"]}”</blockquote>}
			{v.match!.hunts.map((h) => (
				<p key={h.hunter}>
					<b>
						{name(h.hunter)} {h.hunter === you ? "are" : "is"} hunting {name(h.target)}.
					</b>
				</p>
			))}
			{playing && (
				<button
					type="button"
					className="main"
					disabled={locked}
					onClick={() => act({ do: "ready" })}
				>
					{locked ? "Ready" : "I'm ready"}
				</button>
			)}
		</>
	);
}

export function Climb() {
	const { v, name, set } = useRoom();
	const r = v.match!.result!;
	return (
		<>
			<h1>Everyone climbs</h1>
			<table>
				<thead>
					<tr>
						<th>Place</th>
						<th>Player</th>
						<th>Points</th>
						<th>Climbs</th>
						<th>Now on</th>
					</tr>
				</thead>
				<tbody>
					{Object.entries(r.places)
						.sort((a, b) => a[1] - b[1])
						.map(([id, place]) => (
							<tr key={id}>
								<td>{place}</td>
								<td>
									<Who id={id} />
								</td>
								<td>{r.scores[id]}</td>
								<td>+{r.climbed[id]}</td>
								<td>{v.people.find((p) => p.id === id)?.level}</td>
							</tr>
						))}
				</tbody>
			</table>
			{r.taken.map((t) => (
				<p key={t.hunter}>
					{t.levels > 0
						? `${name(t.hunter)} got even and took ${s1(t.levels, set.words.level)} from ${name(t.target)}.`
						: `${name(t.target)} got away from ${name(t.hunter)}.`}
				</p>
			))}
		</>
	);
}

export function Trust() {
	const { v, s, act, name, you, playing, set } = useRoom();
	const step = v.phase.name.split(":")[1];
	const rides = s["rides"] as Array<RideView>;
	const partner = s["partner"] as Id | null;
	const rec = s["partnerRecord"] as TrustRecord | null;
	const lines = s["lines"] as Record<Id, number>;
	if (step === "reveal") {
		return (
			<>
				<h1>Doors open</h1>
				<ul>
					{rides.map((r) => (
						<li key={r.a}>
							{r.b === null ? (
								<>
									<Who id={r.a} /> was alone: +{r.gains?.[r.a]}
								</>
							) : (
								[r.a, r.b].map((id) => (
									<p key={id}>
										<Who id={id} />{" "}
										{r.lines?.[id] !== undefined &&
											`said “${set.promiseLines[r.lines[id]]?.text}” and `}
										<b>{r.choices?.[id] === "close" ? set.words.closed : set.words.held}</b>: +
										{r.gains?.[id]}
									</p>
								))
							)}
						</li>
					))}
				</ul>
				{(s["hunts"] as Array<{ hunter: Id; target: Id }>).map((h) => (
					<p key={h.hunter}>
						{name(h.hunter)} will remember what {name(h.target)} did.
					</p>
				))}
			</>
		);
	}
	return (
		<>
			<h1>{set.words.trust}</h1>
			{s["last"] && <p>Last ride. Everything counts double.</p>}
			{!playing ? (
				<Waiting />
			) : partner === null ? (
				<p>
					{set.words.alone} You climb {s["stake"]}.
				</p>
			) : (
				<>
					<p>
						You’re riding with <Who id={partner} />.{" "}
						{rec &&
							`Record: held ${rec.held}${rec.closedOn.length > 0 ? `, closed on ${rec.closedOn.map((id) => (id === you ? "you" : name(id))).join(" and ")}` : ""}.`}
					</p>
					{lines[partner] !== undefined && (
						<p>
							{name(partner)}: “{set.promiseLines[lines[partner]]?.text}”
						</p>
					)}
					{lines[you!] !== undefined && <p>You: “{set.promiseLines[lines[you!]]?.text}”</p>}
					{step === "promise" && v.rule !== "forcedPromises" && (
						<div className="grid">
							{set.promiseLines.map((l, i) => (
								<button
									key={l.text}
									type="button"
									aria-pressed={lines[you!] === i}
									onClick={() => act({ do: "promise", line: i })}
								>
									{l.text}
								</button>
							))}
						</div>
					)}
					{step === "choice" && (
						<div className="big">
							{(["hold", "close"] as const).map((c) => (
								<button
									key={c}
									type="button"
									aria-pressed={s["choice"] === c}
									onClick={() => act({ do: "door", choice: c })}
								>
									{set.words[c]}
								</button>
							))}
						</div>
					)}
					<p>
						<small>
							Both hold: {s["stake"]} {set.words.levels} each. Close on someone who holds:{" "}
							{s["stake"] * 2} for you, 0 for them, and they hunt you. Both close: 0.
						</small>
					</p>
				</>
			)}
		</>
	);
}

function Steps({ of }: { of: Record<Id, number> }) {
	return (
		<ol className="steps">
			{Object.entries(of)
				.sort((a, b) => b[1] - a[1])
				.map(([id, n]) => (
					<li key={id}>
						<Who id={id} /> <progress max={settings.race.goal} value={n} aria-label="Step" /> {n}
					</li>
				))}
		</ol>
	);
}

export function Race() {
	const { v, s, act, you, playing, name, set } = useRoom();
	const steps = s["steps"] as Record<Id, number>;
	const q = s["question"] as (Omit<Question, "answer"> & { answer?: number }) | undefined;
	if (!q) {
		return (
			<>
				<h1>{set.words.final}</h1>
				<p>First to step {settings.race.goal} wins.</p>
				<Steps of={steps} />
			</>
		);
	}
	const open = v.phase.name === "race:move";
	const mine = (open ? s["answers"]?.[you ?? ""] : s["answer"]) as {
		pick?: number;
		run?: boolean;
		bet?: boolean;
	} | null;
	const aboutMe = q.about === you;
	return (
		<>
			<p>Question {s["number"]}</p>
			<h1>{q.text}</h1>
			{q.poster && <Poster strokes={q.poster} size={200} label="The poster" />}
			{q.map && <LineMapView lines={q.map} width={360} label="The map" />}
			<div className="grid">
				{q.options.map((o, i) => (
					<button
						key={i}
						type="button"
						disabled={open || aboutMe || !playing}
						aria-pressed={mine?.pick === i}
						className={open && q.answer === i ? "right" : ""}
						onClick={() => act({ do: "answer", pick: i })}
					>
						{"player" in o ? (
							<Who id={o.player} />
						) : "pet" in o ? (
							<Pet pet={o.pet} species={o.species} size={120} />
						) : (
							o.text
						)}
						{open && q.answer === i && " ✓"}
					</button>
				))}
			</div>
			{!open && playing && aboutMe && (
				<div className="big">
					<p>This one’s about you. Will more than half of them get it right?</p>
					{[true, false].map((b) => (
						<button
							key={String(b)}
							type="button"
							aria-pressed={mine?.bet === b}
							onClick={() => act({ do: "answer", bet: b })}
						>
							{b ? "Yes, they know me" : "No chance"}
						</button>
					))}
				</div>
			)}
			{!open && playing && !aboutMe && (
				<div className="big">
					<button
						type="button"
						aria-pressed={mine?.run === false}
						onClick={() => act({ do: "answer", run: false })}
					>
						Walk: up 1 if right
					</button>
					<button
						type="button"
						aria-pressed={mine?.run === true}
						onClick={() => act({ do: "answer", run: true })}
					>
						Run: up 2 if right, down 2 if wrong
					</button>
				</div>
			)}
			{open &&
				(s["shoved"] as Array<Id>).map((id) => <p key={id}>{name(id)} got shoved down a step.</p>)}
			<Steps of={steps} />
		</>
	);
}

export function Board() {
	const { v, s, act, you, name, set } = useRoom();
	const awards = s["awards"] as Array<Award>;
	const winner = s["winner"] as Id | null;
	const label = (id: Id) =>
		id === you ? "You" : ((s["names"] as Record<Id, string>)[id] ?? name(id));
	return (
		<>
			<h1>{winner ? `${label(winner)} made it to ${set.words.goal}` : "Nobody won"}</h1>
			<div className="grid">
				{awards.map((a) => (
					<section key={a.title} className="card">
						<h3>{a.title}</h3>
						<p>{label(a.who)}</p>
						{a.text && <p>“{a.text}”</p>}
						{a.map && <LineMapView lines={a.map} width={240} label="The map" />}
						{a.poster && <Poster strokes={a.poster} size={120} label="The poster" />}
					</section>
				))}
			</div>
			{winner === you ? (
				<fieldset>
					<legend>You’re the new {set.words.winner}. Pick a house rule for the rematch.</legend>
					{set.houseRules.map((r) => (
						<label key={r.id}>
							<input
								type="radio"
								name="rule"
								checked={v.rule === r.id}
								onChange={() => act({ do: "rule", rule: r.id })}
							/>
							{r.text}
						</label>
					))}
				</fieldset>
			) : (
				<p>
					{v.rule
						? `House rule for the rematch: ${set.houseRules.find((r) => r.id === v.rule)?.text}`
						: "The winner can pick a house rule."}
				</p>
			)}
			{v.host === you && (
				<button type="button" className="main" onClick={() => act({ do: "again" })}>
					Back to the lobby
				</button>
			)}
			<Scores
				of={Object.fromEntries(
					v.match!.players.map((id) => [id, v.people.find((p) => p.id === id)?.level ?? 0]),
				)}
				title={`Final ${set.words.levels}`}
			/>
		</>
	);
}
