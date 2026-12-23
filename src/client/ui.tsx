import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Id, Look } from "../game/types.ts";
import { useConnection, useNow, useRoom } from "./room-context.tsx";

/** Stand-in for the real character art. */
export function Face({ look, size = 40 }: { look: Look; size?: number }) {
	const grey = 55 + look.skin * 4;
	return (
		<svg width={size} height={size} viewBox="0 0 40 40" aria-hidden="true">
			<rect x="4" y="30" width="32" height="10" fill={`hsl(0 0% ${25 + look.outfit * 3}%)`} />
			<circle cx="20" cy="20" r="14" fill={`hsl(0 0% ${grey}%)`} stroke="#222" />
			<path d={`M6 18 Q20 ${-4 + (look.hair % 9)} 34 18 Z`} fill="#333" />
			<circle cx="15" cy="21" r={1 + (look.eyes % 4) * 0.6} />
			<circle cx="25" cy="21" r={1 + (look.eyes % 4) * 0.6} />
			<path d={`M14 28 Q20 ${24 + look.mouth} 26 28`} fill="none" stroke="#111" />
		</svg>
	);
}

export function Who({ id }: { id: Id }) {
	const { v, name, set } = useRoom();
	const p = v.people.find((x) => x.id === id);
	return (
		<span className="who">
			{p && <Face look={p.look} size={28} />}
			{name(id)}
			{p?.doorman && <small> ({set.words.standIn})</small>}
			{p?.bot && <small> (bot)</small>}
		</span>
	);
}

export function Timer() {
	const { v } = useRoom();
	const now = useNow();
	if (v.phase.endsAt === null) {
		return null;
	}
	const left = Math.max(0, Math.ceil((v.phase.endsAt - now) / 1000));
	return (
		<span className="timer" role="timer" aria-label={`${left} seconds left`}>
			{left}
		</span>
	);
}

/** One line of text with a lock-in button. Sends what's there if time runs out. */
export function WriteBox({
	action,
	max,
	saved,
	label,
	extra,
	focus = true,
}: {
	action: string;
	/** Sent along with the text. */
	extra?: Record<string, unknown>;
	focus?: boolean;
	max: number;
	saved: string | null;
	label: string;
}) {
	const { v, act } = useRoom();
	const c = useConnection();
	const [text, setText] = useState(saved ?? "");
	const latest = useRef({ text, saved, extra });
	useEffect(() => {
		latest.current = { text, saved, extra };
	});
	const { endsAt } = v.phase;
	useEffect(() => {
		if (endsAt === null) {
			return;
		}
		const t = setTimeout(
			() => {
				const { text: draft, saved: sent, extra: more } = latest.current;
				if (draft.trim() && draft.trim() !== sent) {
					act({ ...more, do: action, text: draft });
				}
			},
			Math.max(0, endsAt - c.now() - 700),
		);
		return () => clearTimeout(t);
	}, [endsAt, act, action, c]);
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				act({ ...extra, do: action, text });
			}}
		>
			<label>
				{label}
				<textarea
					autoFocus={focus}
					rows={3}
					maxLength={max}
					value={text}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							e.currentTarget.form?.requestSubmit();
						}
					}}
				/>
			</label>
			<button type="submit" disabled={!text.trim() || text.trim() === saved}>
				{saved === null ? "Lock it in" : text.trim() === saved ? "Locked in" : "Change it"}
			</button>
			<small>
				{" "}
				{text.length} / {max}
			</small>
		</form>
	);
}

/** Text someone wrote, with a way to hide it. */
export function Written({
	item,
}: {
	item: { target: string; covered: boolean; text?: string | null; label?: string | null };
}) {
	const { v, act } = useRoom();
	if (item.covered) {
		return <em>(covered)</em>;
	}
	if (v.hidden.includes(item.target)) {
		return <em>(hidden for you)</em>;
	}
	return (
		<>
			“{item.text ?? item.label}”{" "}
			<button
				type="button"
				className="quiet"
				onClick={() => act({ do: "hide", target: item.target })}
			>
				Hide
			</button>
		</>
	);
}

export function Scores({
	of,
	title = "Points so far",
}: {
	of: Record<Id, number>;
	title?: string;
}) {
	return (
		<section>
			<h3>{title}</h3>
			<ol className="scores">
				{Object.entries(of)
					.sort((a, b) => b[1] - a[1])
					.map(([id, n]) => (
						<li key={id}>
							<Who id={id} /> <b>{n}</b>
						</li>
					))}
			</ol>
		</section>
	);
}

export function Waiting({ children }: { children?: ReactNode }) {
	const { playing } = useRoom();
	return (
		<p>
			{children ??
				(playing
					? "Waiting for everyone else…"
					: "You're watching. You'll get a seat when the next game starts.")}
		</p>
	);
}
