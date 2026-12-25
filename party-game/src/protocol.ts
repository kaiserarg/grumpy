import type { Action, Id } from "./game/types.ts";
import type { RoomView } from "./game/view.ts";

/** Browser to room. */
export type ClientMessage =
	| { t: "join"; key?: string; name?: string; look?: unknown }
	| { t: "act"; a: Action }
	/** A hand or cursor position. Passed on, never saved. */
	| { t: "live"; x: number; y: number };

/** Room to browser. */
export type ServerMessage =
	| { t: "joined"; id: Id; key: string }
	| { t: "view"; v: RoomView }
	| { t: "live"; id: Id; x: number; y: number }
	| { t: "error"; about: string; text: string };

/** Why the room hung up. Browsers shouldn't reconnect after these. */
export const closeCodes = {
	elsewhere: 4001,
	left: 4002,
	removed: 4003,
	noRoom: 4004,
	tooFast: 4008,
} as const;

export interface PublicRoom {
	code: string;
	host: string;
	players: number;
	seats: number;
	kind: "full" | "quick";
	playing: boolean;
}

/** Browsers send this to stay connected. The room answers without waking up. */
export const ping = "ping";
export const pong = "pong";
