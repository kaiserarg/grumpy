import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { botAction } from "../../src/bots/bot.ts";
import type { RoomState } from "../../src/game/room.ts";
import type { RoomView } from "../../src/game/view.ts";
import type { ClientMessage, PublicRoom, ServerMessage } from "../../src/protocol.ts";

const site = "https://game.test";
const realNow = Date.now;
const realTimeout = globalThis.setTimeout;
const wait = (ms: number) => new Promise((r) => realTimeout(r, ms));

async function until<T>(
	get: () => T | null | undefined | false,
	what: string,
	ms = 5000,
): Promise<T> {
	for (const end = realNow() + ms; realNow() < end; await wait(5)) {
		const value = get();
		if (value) {
			return value;
		}
	}
	throw new Error(`Timed out waiting for ${what}`);
}

async function open(): Promise<string> {
	const r = await exports.default.fetch(`${site}/api/rooms`, { method: "POST" });
	expect(r.status).toBe(201);
	return (await r.json<{ code: string }>()).code;
}

class Browser {
	ws!: WebSocket;
	view: RoomView | null = null;
	key = "";
	errors: Array<string> = [];
	closed: number | null = null;

	static async join(
		code: string,
		o: Partial<Extract<ClientMessage, { t: "join" }>>,
	): Promise<Browser> {
		const b = new Browser();
		const r = await exports.default.fetch(`${site}/api/rooms/${code}/ws`, {
			headers: { Upgrade: "websocket" },
		});
		b.ws = r.webSocket!;
		b.ws.addEventListener("message", (e) => {
			const m = JSON.parse(e.data as string) as ServerMessage;
			if (m.t === "view") {
				b.view = m.v;
			}
			if (m.t === "joined") {
				b.key = m.key;
			}
			if (m.t === "error") {
				b.errors.push(m.text);
			}
		});
		b.ws.addEventListener("close", (e) => {
			b.closed = e.code;
		});
		b.ws.accept();
		b.send({ t: "join", ...o });
		return b;
	}
	send(m: ClientMessage): void {
		this.ws.send(JSON.stringify(m));
	}
	act(a: { do: string } & Record<string, unknown>): void {
		this.send({ t: "act", a });
	}
	ready(): Promise<RoomView> {
		return until(() => this.view, "a first view");
	}
}

async function table(code: string, n = 4): Promise<Array<Browser>> {
	const out: Array<Browser> = [];
	for (let i = 0; i < n; i++) {
		const b = await Browser.join(code, { name: `Player ${i + 1}` });
		await b.ready();
		out.push(b);
	}
	await until(() => out.every((b) => b.view!.people.length === n), "everyone to see everyone");
	return out;
}

describe("rooms on Cloudflare", () => {
	it("opens a room and says when there isn't one", async () => {
		const code = await open();
		expect(code).toMatch(/^[BCDFGHJKMNPRSTWXYZ]{4}$/);
		expect((await exports.default.fetch(`${site}/api/rooms/${code.toLowerCase()}`)).status).toBe(
			200,
		);
		expect((await exports.default.fetch(`${site}/api/rooms/ZZZZ`)).status).toBe(404);
		expect((await exports.default.fetch(`${site}/api/rooms/nope!`)).status).toBe(404);
		const lost = await Browser.join("ZZZZ", { name: "Lost" });
		expect(await until(() => lost.closed, "the door to close")).toBe(4004);
	});

	it("explains a refused name and lets them try again on the same connection", async () => {
		const b = await Browser.join(await open(), { name: "  " });
		await until(() => b.errors.length > 0, "an error");
		b.send({ t: "join", name: "Fine" });
		expect((await b.ready()).people[0].name).toBe("Fine");
	});

	it("keeps your place after a refresh, and closes the older tab", async () => {
		const [a] = await table(await open(), 2);
		const again = await Browser.join(a.view!.code, { key: a.key });
		expect((await again.ready()).you).toBe(a.view!.you);
		expect(await until(() => a.closed, "the old tab to close")).toBe(4001);
		expect(again.view!.people.every((p) => p.connected)).toBe(true);
	});

	it("carries on mid-match after the room restarts", async () => {
		const code = await open();
		const players = await table(code);
		players[0].act({ do: "start" });
		await until(() => players[3].view!.phase.name === "intro", "the match to start");
		for (const p of players) {
			p.act({ do: "ready" });
		}
		await until(() => players[3].view!.phase.name === "game:notes:write", "the first game");
		players[1].act({ do: "write", text: "keep this" });
		await until(() => players[0].view!.locked!.length === 1, "the note to be locked in");
		const stub = exports.Room.getByName(code);
		// A crash or a deploy: memory is gone and every connection is cut.
		await runInDurableObject(stub, (_room, ctx) => ctx.abort("test restart")).catch(() => {});
		const back = await Promise.all(players.map((p) => Browser.join(code, { key: p.key })));
		const views = await Promise.all(back.map((b) => b.ready()));
		expect(views.map((v) => v.you)).toEqual(players.map((p) => p.view!.you));
		expect(views[1].phase.name).toBe("game:notes:write");
		expect(views[1].stage).toMatchObject({ text: "keep this" });
		back[2].act({ do: "write", text: "after the restart" });
		await until(() => back[0].view!.locked!.length === 2, "the room to answer again");
	});

	it("remembers the set the host picked, and plays it after a restart", async () => {
		const code = await open();
		const players = await table(code, 2);
		players[0].act({ do: "set", set: "nyc-subway" });
		await until(() => players[1].view!.setId === "nyc-subway", "everyone to see the subway");
		const stub = exports.Room.getByName(code);
		await runInDurableObject(stub, (_room, ctx) => ctx.abort("test restart")).catch(() => {});
		const back = await Promise.all(players.map((p) => Browser.join(code, { key: p.key })));
		await Promise.all(back.map((b) => b.ready()));
		back[0].act({ do: "start" });
		await until(() => back[1].view!.phase.name === "intro", "the match to start");
		expect(back[1].view!.stage["announcement"]).toEqual(expect.any(String));
		for (const b of back) {
			b.act({ do: "ready" });
		}
		const first = "game:sorry-to-interrupt:pack";
		await until(() => back[0].view!.phase.name === first, "the first subway game");
		back[0].act({ do: "pack", text: "A wet sandwich" });
		const me = back[0].view!.you!;
		await until(() => back[1].view!.locked?.includes(me), "the other to see it");
	});

	it("keeps the bot in its seat after a restart", async () => {
		const code = await open();
		const players = await table(code, 3);
		players[0].act({ do: "start" });
		await until(() => players[2].view!.phase.name === "intro", "the match to start");
		const stub = exports.Room.getByName(code);
		await runInDurableObject(stub, (_room, ctx) => ctx.abort("test restart")).catch(() => {});
		const back = await Promise.all(players.map((p) => Browser.join(code, { key: p.key })));
		await Promise.all(back.map((b) => b.ready()));
		for (const b of back) {
			b.act({ do: "ready" });
		}
		await until(() => back[0].view!.phase.name === "game:notes:write", "the first game");
		const bot = back[0].view!.people.find((p) => p.bot)!;
		expect(bot).toMatchObject({ connected: true, doorman: false, watching: false });
		await until(() => back[0].view!.locked!.includes(bot.id), "the bot to write", 9000);
	}, 15_000);

	it("moves on by alarm alone if the timer was lost", async () => {
		const code = await open();
		const players = await table(code);
		players[0].act({ do: "start" });
		await until(() => players[0].view!.phase.name === "intro", "the match to start");
		const stub = exports.Room.getByName(code);
		await runInDurableObject(stub, async (_room, ctx) => {
			expect(await ctx.storage.getAlarm()).toBeGreaterThan(Date.now());
		});
		expect(await runDurableObjectAlarm(stub)).toBe(true);
	});

	it("passes live hands on only when a game uses them", async () => {
		const players = await table(await open());
		let live = 0;
		players[1].ws.addEventListener("message", (e) => {
			live += Number((e.data as string).startsWith('{"t":"live"'));
		});
		players[0].send({ t: "live", x: 1, y: 2 });
		await wait(50);
		expect(live).toBe(0);
	});

	it("hangs up on a flood and ignores junk", async () => {
		const [a, b] = await table(await open(), 2);
		a.ws.send("not json");
		a.ws.send('{"t":"act","a":{"do":"__proto__"}}');
		a.ws.send('{"t":"act"}');
		b.act({ do: "chat", text: "still here" });
		await until(() => a.view!.chat.length === 1, "chat");
		for (let i = 0; i < 200; i++) {
			a.act({ do: "here" });
		}
		expect(await until(() => a.closed, "the flood to be cut off")).toBe(4008);
	});

	it("lists public rooms, and only those", async () => {
		const hidden = await open();
		const shown = await open();
		await table(hidden, 1);
		const [a] = await table(shown, 2);
		a.act({ do: "visibility", to: "public" });
		await until(() => a.view!.visibility === "public", "the room to open");
		const list = async () =>
			(
				await (
					await exports.default.fetch(`${site}/api/rooms`)
				).json<{ rooms: Array<PublicRoom> }>()
			).rooms;
		await wait(50);
		const rooms = await list();
		expect(rooms.map((r) => r.code)).not.toContain(hidden);
		expect(rooms.find((r) => r.code === shown)).toMatchObject({
			players: 2,
			seats: 6,
			playing: false,
		});
		a.act({ do: "visibility", to: "private" });
		await until(() => a.view!.visibility === "private", "the room to close");
		await wait(50);
		expect((await list()).map((r) => r.code)).not.toContain(shown);
		expect(a.view!.people).toHaveLength(2);
		a.act({ do: "leave" });
		expect(await until(() => a.closed, "leaving")).toBe(4002);
	});

	it("erases an empty room after 24 hours", async () => {
		const code = await open();
		const stub = exports.Room.getByName(code);
		await runDurableObjectAlarm(stub);
		expect(await stub.exists()).toBe(true);
		await runInDurableObject(stub, (_room, ctx) => {
			ctx.storage.kv.put("emptySince", Date.now() - 25 * 60 * 60 * 1000);
			void ctx.storage.setAlarm(Date.now() + 60_000);
		});
		await runDurableObjectAlarm(stub);
		expect(await stub.exists()).toBe(false);
	});

	/**
	 * On Cloudflare the clock stands still between events, and a timer only moves
	 * it by its own whole milliseconds. Local runs don't do that by themselves.
	 */
	it("gets through the showers on Cloudflare's clock without saving in circles", async () => {
		const code = await open();
		const players = await table(code, 2);
		let writes = 0;
		let phase = "";
		let held = 0;
		let showers = 0;
		await runInDurableObject(exports.Room.getByName(code), (room, ctx) => {
			const { state } = room as unknown as { state: { speed: number; phase: { name: string } } };
			// Slow enough that late timers on a busy machine never cost a player the
			// chance to get in. Missing it twice ends the match.
			state.speed = 0.25;
			const { kv } = ctx.storage;
			const put = kv.put.bind(kv);
			const setAlarm = ctx.storage.setAlarm.bind(ctx.storage);
			vi.spyOn(kv, "put").mockImplementation((...a) => (writes++, put(...a)));
			vi.spyOn(ctx.storage, "setAlarm").mockImplementation((...a) => (writes++, setAlarm(...a)));
		});
		let clock = realNow();
		vi.spyOn(Date, "now").mockImplementation(() => clock);
		vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
			const at = clock + Math.trunc(ms);
			return realTimeout(() => {
				clock = Math.max(clock, at);
				run();
			}, ms);
		}) as typeof setTimeout);
		try {
			players[0].act({ do: "start" });
			await until(() => players[0].view!.match, "the match to start");
			await runInDurableObject(exports.Room.getByName(code), (room) => {
				// Straight to the showers.
				(room as unknown as { state: RoomState }).state.match!.games = [1];
			});
			await until(() => (phase = players[0].view!.phase.name) === "game:shower:ready", "the water");
			await until(
				() => {
					const { name, seq } = players[0].view!.phase;
					phase = name;
					if (phase === "game:shower:ready" && seq !== held) {
						held = seq;
						showers++;
						// A message from a browser moves the clock.
						clock = Math.max(clock, realNow());
						for (const p of players) {
							p.act({ do: "hold" });
						}
					}
					return writes > 300 || showers === 3 || phase === "board";
				},
				"two showers to finish",
				20_000,
			);
		} finally {
			vi.restoreAllMocks();
		}
		expect({ phase, showers }).toEqual({ phase: "game:shower:ready", showers: 3 });
		expect(writes).toBeLessThan(100);
	}, 30_000);

	it("plays a whole quick match over real connections", async () => {
		const code = await open();
		const players = await table(code, 5);
		await runInDurableObject(exports.Room.getByName(code), (room) => {
			(room as unknown as { state: { speed: number } }).state.speed = 0.02;
		});
		players[0].act({ do: "kind", kind: "quick" });
		players[0].act({ do: "start" });
		await until(() => players[0].view!.match, "the match to start");
		await until(
			() => {
				for (const p of players) {
					const a = p.view && botAction(p.view, Math.random, Date.now());
					// One action per view, so nobody floods the room.
					if (a) {
						(p.act(a), (p.view = null));
					}
				}
				return players.some((p) => p.view?.phase.name === "board");
			},
			"the board",
			50_000,
		);
	}, 60_000);
});
