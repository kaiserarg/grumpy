import type { GameSet } from "../game/types.ts";
import nycApartment from "./nyc-apartment/index.ts";

export const sets: Record<string, GameSet> = { [nycApartment.id]: nycApartment };
export const defaultSet = nycApartment.id;

export function getSet(id: string): GameSet {
	const set = sets[id];
	if (!set) {
		throw new Error(`Unknown set: ${id}`);
	}
	return set;
}
