import { botAction, botNames } from "../src/bots/bot.ts";
import { act, createRoom, join, nextAt, tick } from "../src/game/room.ts";
import type { MatchKind, RoomState, Visibility } from "../src/game/room.ts";
import type { Action, Env, Id } from "../src/game/types.ts";
import { view } from "../src/game/view.ts";
import type { RoomView } from "../src/game/view.ts";

/** Repeatable chance, so a failing match can be replayed. */
export function seeded(seed: number): () => number {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d_2b_79_f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

/** A room with a pretend clock. */
export class Table {
	env: Env;
	s: RoomState;
	ids: Array<Id> = [];
	bots: () => number;
	quiet = new Set<Id>();
	seen: Array<string> = [];
	onView: ((v: RoomView, id: Id | null) => void) | null = null;

	constructor(
		n: number,
		seed = 1,
		o: { kind?: MatchKind; visibility?: Visibility; set?: string } = {},
	) {
		this.env = { now: 1_000_000, random: seeded(seed) };
		this.bots = seeded(seed + 9999);
		this.s = createRoom(this.env, {
			code: "TEST",
			visibility: o.visibility ?? "private",
			...(o.set && { setId: o.set }),
		});
		for (let i = 0; i < n; i++) {
			this.add(botNames[i]);
		}
		if (o.kind) {
			this.s.kind = o.kind;
		}
	}

	add(name: string): Id {
		const r = join(this.s, this.env, { name, newKey: `secret-key-${this.s.nextId}` });
		if (!r.ok) {
			throw new Error(r.error);
		}
		this.ids.push(r.id);
		return r.id;
	}

	act(id: Id, a: Action): string | null {
		return act(this.s, this.env, id, a);
	}

	must(id: Id, a: Action): void {
		const error = this.act(id, a);
		if (error) {
			throw new Error(`${id} ${JSON.stringify(a)}: ${error}`);
		}
	}

	view(id: Id | null): RoomView {
		return view(this.s, this.env, id);
	}

	look(): void {
		if (this.seen.at(-1) !== this.s.phase.name) {
			this.seen.push(this.s.phase.name);
		}
		if (this.onView) {
			for (const id of [...this.ids, null]) {
				this.onView(this.view(id), id);
			}
		}
	}

	/** Moves the clock, running everything due on the way. */
	wait(seconds: number): void {
		const until = this.env.now + seconds * 1000;
		for (;;) {
			const at = nextAt(this.s, this.env);
			if (at === null || at > until) {
				break;
			}
			this.env.now = Math.max(this.env.now, at);
			tick(this.s, this.env);
			this.look();
		}
		this.env.now = until;
		tick(this.s, this.env);
	}

	/** Lets time run out until a phase begins. */
	until(name: string, limit = 3000): void {
		for (let i = 0; i < limit && this.s.phase.name !== name; i++) {
			const at = nextAt(this.s, this.env);
			if (at === null) {
				break;
			}
			this.env.now = Math.max(this.env.now, at);
			tick(this.s, this.env);
			this.look();
		}
		if (this.s.phase.name !== name) {
			throw new Error(`Never reached ${name}, stopped in ${this.s.phase.name}`);
		}
	}

	/** Bots play until the board, or until `stop` says so. */
	play(stop: (t: Table) => boolean = () => false, beat = 0.2): void {
		const limit = this.env.now + 2 * 60 * 60 * 1000;
		while (this.s.phase.name !== "board" && !stop(this)) {
			if (this.env.now > limit) {
				throw new Error(`Stuck in ${this.s.phase.name}`);
			}
			this.look();
			for (const id of this.ids) {
				if (this.quiet.has(id) || !this.s.people.some((p) => p.id === id && p.connected)) {
					continue;
				}
				const a = botAction(this.view(id), this.bots, this.env.now);
				if (a) {
					const phase = this.s.phase.seq;
					const error = this.act(id, a);
					if (error && phase === this.s.phase.seq) {
						throw new Error(`${this.s.phase.name} ${JSON.stringify(a)}: ${error}`);
					}
				}
			}
			this.wait(beat);
		}
		this.look();
	}

	start(): void {
		this.must(this.ids[0], { do: "start" });
	}
}
