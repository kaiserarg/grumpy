import type { Me } from "../../shared/schemas";

const KEY = "last-workspace";

export const rememberWorkspace = (id: string) => localStorage.setItem(KEY, id);

/** The workspace last open in this browser, or else the first. Undefined if the person has none. */
export const lastWorkspace = (me: Me) =>
	me.workspaces.find((w) => w.id === localStorage.getItem(KEY)) ?? me.workspaces[0];
