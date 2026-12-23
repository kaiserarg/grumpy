import type { GameSet } from "../game/types.ts";
import nycApartment from "./nyc-apartment/index.ts";
import nycSubway from "./nyc-subway/index.ts";

/** In the order the lobby lists them. */
export const sets: Record<string, GameSet> = {
	[nycApartment.id]: nycApartment,
	[nycSubway.id]: nycSubway,
};
export const defaultSet = nycApartment.id;

export function getSet(id: string): GameSet {
	const set = Object.hasOwn(sets, id) ? sets[id] : undefined;
	if (!set) {
		throw new Error(`Unknown set: ${id}`);
	}
	return set;
}
