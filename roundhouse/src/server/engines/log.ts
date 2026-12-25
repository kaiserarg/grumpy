import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { Hub } from "../hub.ts";
import { type BuildRow, logPath } from "./builds.ts";

const most = 2_000_000;

/** What a build says: into a file that can't grow without end, and to open pages a few times a second. */
export class BuildLog {
	readonly path: string;
	#hub: Hub;
	#build: string;
	#size = 0;
	#waiting = "";
	#timer: NodeJS.Timeout | undefined;

	constructor(hub: Hub, build: BuildRow, more = false) {
		this.#hub = hub;
		this.#build = build.id;
		this.path = logPath(hub, build);
		mkdirSync(dirname(this.path), { recursive: true });
		if (more) appendFileSync(this.path, "\n");
		else writeFileSync(this.path, "");
	}
	line = (text: string) => {
		const clean = stripVTControlCharacters(text).trimEnd().slice(0, 4000);
		this.#waiting += `${clean}\n`;
		this.#timer ??= setTimeout(() => this.flush(), 150);
	};
	flush() {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		if (!this.#waiting) return;
		const text = this.#waiting;
		this.#waiting = "";
		appendFileSync(this.path, text);
		this.#size += text.length;
		if (this.#size > most) {
			// The end says what went wrong, so the beginning goes.
			const kept = readFileSync(this.path, "utf8").slice(-most / 2);
			writeFileSync(
				this.path,
				`(The beginning was removed: this log was too long.)\n${kept.slice(kept.indexOf("\n") + 1)}`,
			);
			this.#size = most / 2;
		}
		// The page gets the last part of a flood; the file has all of it.
		this.#hub.bus.tell("builds", this.#build, { line: text.trimEnd().slice(-8000) });
	}
}

/** "[ 45%] Building" from make, "[12/300] Building" from Ninja. */
export function progressOf(line: string): number | null {
	const make = /^\[\s*(\d{1,3})%\]/.exec(line);
	if (make) return Math.min(1, Number(make[1]) / 100);
	const ninja = /^\[(\d+)\/(\d+)\]/.exec(line);
	return ninja && Number(ninja[2]) > 0 ? Math.min(1, Number(ninja[1]) / Number(ninja[2])) : null;
}
