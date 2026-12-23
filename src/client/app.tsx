import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { settings } from "../game/settings.ts";
import type { Look } from "../game/types.ts";
import type { PublicRoom } from "../protocol.ts";
import { Connection } from "./connection.ts";
import type { Status } from "./connection.ts";
import { choices, loadMe, parts, randomLook, saveMe } from "./me.ts";
import { RoomContext, useRoom } from "./room-context.tsx";
import { screenFor } from "./screens/index.ts";
import { Face, Timer } from "./ui.tsx";

function go(path: string): void {
	history.pushState(null, "", path);
	dispatchEvent(new PopStateEvent("popstate"));
}

export function App() {
	const [path, setPath] = useState(location.pathname);
	useEffect(() => {
		const update = () => setPath(location.pathname);
		addEventListener("popstate", update);
		return () => removeEventListener("popstate", update);
	}, []);
	const code = /^\/([a-z]{4})\/?$/i.exec(path)?.[1]?.toUpperCase();
	return (
		<>
			<p className="placeholder">
				Test version with stand-in screens. The real design comes later.
			</p>
			<p className="small-screen">This game is made for a computer screen.</p>
			{code ? <RoomPage key={code} code={code} /> : <Home />}
		</>
	);
}

function Home() {
	const [rooms, setRooms] = useState<Array<PublicRoom>>([]);
	const [code, setCode] = useState("");
	const [error, setError] = useState("");
	useEffect(() => {
		if (!settings.features.publicRooms) {
			return;
		}
		const load = () =>
			void fetch("/api/rooms")
				.then((r) => r.json() as Promise<{ rooms: Array<PublicRoom> }>)
				.then((r) => setRooms(r.rooms))
				.catch(() => {});
		load();
		const t = setInterval(load, 10_000);
		return () => clearInterval(t);
	}, []);
	const open = async () => {
		setError("");
		try {
			const r = await fetch("/api/rooms", { method: "POST" });
			const body = (await r.json()) as { code?: string; error?: string };
			if (body.code) {
				go(`/${body.code}`);
			} else {
				setError(body.error ?? "Something went wrong. Try again.");
			}
		} catch {
			setError("Can't reach the building. Check your connection.");
		}
	};
	return (
		<main className="home">
			<h1>{settings.siteName}</h1>
			<p>A party game for 2 to 8 bad neighbors.</p>
			<button type="button" className="main" onClick={() => void open()}>
				Start a room
			</button>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					go(`/${code}`);
				}}
			>
				<label>
					Room code{" "}
					<input
						value={code}
						maxLength={4}
						pattern="[A-Za-z]{4}"
						required
						onChange={(e) => setCode(e.target.value.toUpperCase())}
					/>
				</label>
				<button type="submit">Join</button>
			</form>
			{settings.features.publicRooms && (
				<section>
					<h2>Open rooms</h2>
					{rooms.length === 0 && (
						<p>Nobody’s home. Start one, and make it public to let strangers in.</p>
					)}
					<ul>
						{rooms.map((r) => (
							<li key={r.code}>
								{r.host}’s room, {r.players} in, {r.seats} free{r.playing ? ", playing now" : ""}{" "}
								<button type="button" onClick={() => go(`/${r.code}`)}>
									{r.playing ? "Watch" : "Join"}
								</button>
							</li>
						))}
					</ul>
				</section>
			)}
			<p role="alert">{error}</p>
		</main>
	);
}

const endings: Partial<Record<Status, string>> = {
	elsewhere: "You opened this room in another tab.",
	left: "You left the room.",
	removed: "The building voted you out.",
	noRoom: "There’s no room with that code.",
	tooFast: "You were disconnected for sending too much at once.",
};

function RoomPage({ code }: { code: string }) {
	const connection = useMemo(() => new Connection(code), [code]);
	const { status, view, error } = useSyncExternalStore(connection.subscribe, connection.get);
	useEffect(() => {
		connection.start();
		return () => connection.stop();
	}, [connection]);
	const ending = endings[status];
	if (ending) {
		return (
			<main className="home">
				<h1>{ending}</h1>
				<button type="button" onClick={() => (status === "noRoom" ? go("/") : location.reload())}>
					{status === "noRoom" ? "Back" : "Come back"}
				</button>
			</main>
		);
	}
	if (status === "joining") {
		return <JoinForm error={error?.text} onJoin={(name, look) => connection.join(name, look)} />;
	}
	if (!view) {
		return <main className="home">Connecting…</main>;
	}
	return (
		<RoomContext value={connection}>
			{status === "connecting" && (
				<p className="reconnecting" role="status">
					Reconnecting…
				</p>
			)}
			<Table />
		</RoomContext>
	);
}

function JoinForm({
	onJoin,
	error,
}: {
	onJoin: (name: string, look: Look) => void;
	error: string | undefined;
}) {
	const [me, setMe] = useState(loadMe);
	return (
		<main className="home">
			<h1>Who are you?</h1>
			<Face look={me.look} size={160} />
			<button type="button" onClick={() => setMe({ ...me, look: randomLook() })}>
				Randomize
			</button>
			<div className="row">
				{choices.map((k) => (
					<button
						key={k}
						type="button"
						onClick={() => setMe({ ...me, look: { ...me.look, [k]: (me.look[k] + 1) % parts[k] } })}
					>
						Next {k}
					</button>
				))}
			</div>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					saveMe(me);
					onJoin(me.name, me.look);
				}}
			>
				<label>
					Name{" "}
					<input
						autoFocus
						required
						maxLength={settings.room.nameLength}
						value={me.name}
						onChange={(e) => setMe({ ...me, name: e.target.value })}
					/>
				</label>
				<button type="submit" className="main">
					Join room
				</button>
			</form>
			<p role="alert">{error}</p>
		</main>
	);
}

function Table() {
	const { v, error, act, you, set } = useRoom();
	const Screen = screenFor(v.phase.name);
	const me = v.people.find((p) => p.id === you);
	return (
		<div className="table">
			<main className="stage" data-phase={v.phase.name}>
				<Timer />
				{me?.doorman && (
					<p role="alert">
						The {set.words.standIn} is covering for you.{" "}
						<button type="button" onClick={() => act({ do: "here" })}>
							I’m back
						</button>
					</p>
				)}
				{/* A new key per phase, so no screen carries old input into the next one. */}
				<Screen key={v.phase.seq} />
				<p role="alert" className="error">
					{error?.text}
				</p>
			</main>
			<Side />
		</div>
	);
}

function Side() {
	const { v, act, you, set } = useRoom();
	const [text, setText] = useState("");
	return (
		<aside>
			<h2>Room {v.code}</h2>
			{settings.features.publicRooms && (
				<p>
					{v.visibility === "private"
						? "Private: only people with the link."
						: "Public: strangers can find it and join."}{" "}
					{v.host === you && (
						<button
							type="button"
							className="quiet"
							onClick={() =>
								act({ do: "visibility", to: v.visibility === "private" ? "public" : "private" })
							}
						>
							Make it {v.visibility === "private" ? "public" : "private"}
						</button>
					)}
				</p>
			)}
			<ul className="people">
				{v.people
					.filter((p) => !(p.bot && p.watching))
					.map((p) => (
						<li key={p.id}>
							<Face look={p.look} size={28} /> {p.name}
							{p.id === you && " (you)"}
							{p.id === v.host && " · host"}
							{p.watching && " · watching"}
							{p.doorman && ` · ${set.words.standIn}`}
							{p.bot && " · bot"}
							{!p.connected && " · away"}
							{p.level !== null && !p.watching && ` · ${set.words.level} ${p.level}`}
							{v.locked?.includes(p.id) && " ✓"}{" "}
							{p.id !== you && !p.bot && (
								<button
									type="button"
									className="quiet"
									onClick={() => act({ do: "voteRemove", who: p.id })}
								>
									Vote out{p.removeVotes > 0 && ` (${p.removeVotes} of ${p.removeNeeded})`}
								</button>
							)}
						</li>
					))}
			</ul>
			<ul className="chat">
				{v.chat.map((c) => (
					<li key={c.id}>
						<b>{v.people.find((p) => p.id === c.from)?.name ?? "Someone"}:</b>{" "}
						{c.text === null ? (
							<em>(covered)</em>
						) : v.hidden.includes(`chat:${c.id}`) ? (
							<em>(hidden for you)</em>
						) : (
							c.text
						)}{" "}
						<button
							type="button"
							className="quiet"
							onClick={() => act({ do: "hide", target: `chat:${c.id}` })}
						>
							Hide
						</button>
					</li>
				))}
			</ul>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (text.trim()) {
						act({ do: "chat", text });
					}
					setText("");
				}}
			>
				<input
					aria-label="Chat"
					placeholder="Say something"
					maxLength={settings.room.chatLength}
					value={text}
					onChange={(e) => setText(e.target.value)}
				/>
			</form>
			<button type="button" className="quiet" onClick={() => act({ do: "leave" })}>
				Leave the room
			</button>
		</aside>
	);
}
