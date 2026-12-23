import type { Look } from "../game/types.ts";

/**
 * How many choices the art has for each part. The four the player can change
 * are eyes, mouth, hair and outfit. The rest only come with Randomize.
 */
export const parts: Record<keyof Look, number> = {
	skin: 8,
	head: 5,
	nose: 5,
	eyes: 7,
	mouth: 8,
	hair: 27,
	outfit: 14,
};
export const choices = ["eyes", "mouth", "hair", "outfit"] as const;

export const randomLook = (): Look =>
	Object.fromEntries(
		Object.entries(parts).map(([k, n]) => [k, Math.floor(Math.random() * n)]),
	) as unknown as Look;

export interface Me {
	name: string;
	look: Look;
}

export function loadMe(): Me {
	try {
		const saved = JSON.parse(localStorage.getItem("me") ?? "") as Me;
		if (typeof saved.name === "string" && saved.look) {
			return saved;
		}
	} catch {
		// Nothing saved yet.
	}
	return { name: "", look: randomLook() };
}
export const saveMe = (me: Me): void => localStorage.setItem("me", JSON.stringify(me));
