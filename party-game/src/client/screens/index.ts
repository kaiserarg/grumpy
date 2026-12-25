import type { ComponentType } from "react";
import { Notes, Packages, Pets, Shower } from "./games.tsx";
import { Interrupt, Maps, Seats, Trains } from "./subway.tsx";
import { Board, Climb, Intro, Lobby, PickGames, Race, Trust } from "./match.tsx";

/**
 * PLACEHOLDER SCREENS. The real ones wait for the design.
 *
 * This list is the only link between the game and how it looks. A phase shows
 * the screen with the longest matching name, so a finished screen can replace a
 * whole game ("game:notes") or a single step ("game:notes:vote"), one at a time.
 */
const screens: Record<string, ComponentType> = {
	lobby: Lobby,
	pickGames: PickGames,
	intro: Intro,
	"game:notes": Notes,
	"game:shower": Shower,
	"game:packages": Packages,
	"game:pets": Pets,
	"game:sorry-to-interrupt": Interrupt,
	"game:someones-sitting-there": Seats,
	"game:wrong-train": Trains,
	"game:not-to-scale": Maps,
	climb: Climb,
	trust: Trust,
	race: Race,
	board: Board,
};

export function screenFor(phase: string): ComponentType {
	for (let name = phase; name; name = name.slice(0, Math.max(0, name.lastIndexOf(":")))) {
		const screen = screens[name];
		if (screen) {
			return screen;
		}
	}
	throw new Error(`No screen for ${phase}`);
}
