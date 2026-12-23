import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { GameSet, Id } from "../game/types.ts";
import type { RoomView } from "../game/view.ts";
import { getSet } from "../sets/index.ts";
import type { Connection, Snapshot } from "./connection.ts";

export const RoomContext = createContext<Connection | null>(null);

export function useConnection(): Connection {
	const c = useContext(RoomContext);
	if (!c) {
		throw new Error("Not in a room");
	}
	return c;
}

/** Everything a screen needs. */
export function useRoom(): Snapshot & {
	v: RoomView;
	/** The set this room is playing: its games, words and lines. */
	set: GameSet;
	/** This phase's data. Its shape is set by the phase's `view` in src/game or src/sets. */
	s: Record<string, any>;
	act: Connection["act"];
	name: (id: Id | null | undefined) => string;
	you: Id | null;
	playing: boolean;
	locked: boolean;
} {
	const c = useConnection();
	const snap = useSyncExternalStore(c.subscribe, c.get);
	const v = snap.view!;
	return {
		...snap,
		v,
		set: getSet(v.setId),
		s: v.stage,
		act: c.act,
		name: (id) => (id === v.you ? "You" : (v.people.find((p) => p.id === id)?.name ?? "Someone")),
		you: v.you,
		playing: v.you !== null && (v.match?.players.includes(v.you) ?? false),
		locked: v.you !== null && (v.locked?.includes(v.you) ?? false),
	};
}

/** The room's time, refreshed while a screen needs it. */
export function useNow(every = 200): number {
	const c = useConnection();
	const [now, setNow] = useState(c.now);
	useEffect(() => {
		const t = setInterval(() => setNow(c.now()), every);
		return () => clearInterval(t);
	}, [c, every]);
	return now;
}
