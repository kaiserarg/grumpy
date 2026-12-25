import type { Mode, RunRequest } from "../../shared/llm.ts";
import type { Hub } from "../hub.ts";

export type ModeOwner = { type: "project" | "app"; id: string };
const table = { project: "projects", app: "apps" } as const;

export const hubMode = (hub: Hub) => hub.db.setting<Mode>("mode", "auto");

/** What was set for this project or app itself. Null: nothing, so the hub's applies. Undefined: no such one. */
export const ownMode = (hub: Hub, { type, id }: ModeOwner): Mode | null | undefined =>
	hub.db.get<{ mode: Mode | null }>(`SELECT mode FROM ${table[type]} WHERE id = ?`, id)?.mode;

/**
 * The closest one that was set: the request's, its app's, its project's, the hub's.
 * A program that asks for another mode doesn't get past a person's "Local only": that one is a promise, not a taste.
 */
export function modeFor(hub: Hub, request: Pick<RunRequest, "mode" | "who">): Mode {
	const { who, mode } = request;
	const set =
		(who.type === "app" ? ownMode(hub, { type: "app", id: who.id }) : null) ??
		(who.project ? ownMode(hub, { type: "project", id: who.project }) : null) ??
		hubMode(hub);
	return who.type === "app" && set === "local" ? set : (mode ?? set);
}

/** False when there is no such project or app. */
export function setMode(hub: Hub, mode: Mode | null, owner?: ModeOwner): boolean {
	if (owner) {
		if (!hub.db.run(`UPDATE ${table[owner.type]} SET mode = ? WHERE id = ?`, mode, owner.id).changes)
			return false;
		hub.bus.tell(owner.type === "app" ? "apps" : "projects", owner.id);
	} else if (mode) hub.db.set("mode", mode);
	hub.bus.tell("settings", "mode");
	return true;
}
