import { DurableObject } from "cloudflare:workers";
import type { PublicRoom } from "../protocol.ts";

const DAY = 24 * 60 * 60 * 1000;
const prefix = "room:";

/** The list of open public rooms. Rooms report changes here. */
export class Directory extends DurableObject {
	update(room: PublicRoom): void {
		this.ctx.storage.kv.put(prefix + room.code, { room, at: Date.now() });
	}

	remove(code: string): void {
		this.ctx.storage.kv.delete(prefix + code);
	}

	list(): Array<PublicRoom> {
		const out: Array<PublicRoom> = [];
		const old: Array<string> = [];
		for (const [key, value] of this.ctx.storage.kv.list<{ room: PublicRoom; at: number }>({
			prefix,
		})) {
			if (Date.now() - value.at > DAY) {
				old.push(key);
			} else {
				out.push(value.room);
			}
		}
		for (const key of old) {
			this.ctx.storage.kv.delete(key);
		}
		// Rooms that can be joined first, then the fullest.
		return out
			.sort((a, b) => Number(a.playing) - Number(b.playing) || b.players - a.players)
			.slice(0, 50);
	}
}
