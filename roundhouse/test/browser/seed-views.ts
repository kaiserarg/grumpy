// A saved page under which a few facts have changed, and a model that writes one when it is asked.
import { setTimeout as wait } from "node:timers/promises";
import type { Piece } from "crosstie";
import type { Hub } from "../../src/server/hub.ts";
import type { AdapterEvent, Call } from "../../src/server/providers/adapter.ts";
import { said } from "../server/fake.ts";

const held = "A seat is held for 10 minutes while someone pays.";
const cents = "Prices are whole cents everywhere, never floating point euros.";
const port = "The booking service listens on port 8787.";

export function seedView(hub: Hub, pieces: Piece[]) {
	const facts = [held, cents, port].map((claim, i) => ({
		n: i + 1,
		id: pieces.find((piece) => piece.claim === claim)!.id,
		claim,
		state: "holds",
	}));
	const at = new Date(Date.now() - 2 * 86_400_000).toISOString();
	hub.db.run(
		`INSERT INTO views (id, project, question, title, body, facts, offered, written_by, saved, asked_at, made_at)
		VALUES ('booking', 'timetable', 'How does booking a seat work?', 'How a booking works', ?, ?, ?, 'Claude Opus 5.6', 1, ?, ?)`,
		`# How a booking works

Someone picks seats, has **10 minutes** to pay, and is charged an exact price [1, 2].

## While they pay

- The seat stays theirs for 10 minutes [1].
- Prices are whole cents, so nothing is rounded twice [2].
- The service answers on port 8787 [3].
- Most people pay within two minutes.

## Not in the memory

What happens to a seat when the payment fails.`,
		JSON.stringify(facts),
		JSON.stringify(pieces.map(({ id }) => id)),
		at,
		at,
	);
}

/** Answers from the facts it was given, as a model would. Everything else goes to the usual pretend model. */
export function page(call: Call): AsyncIterable<AdapterEvent> | undefined {
	if (!said(call.messages[0]).includes("from its memory, as a page")) return;
	const text = said(call.messages.at(-1));
	const at = (words: string) => new RegExp(`^\\[(\\d+)\\] .*${words}`, "m").exec(text)?.[1] ?? "999";
	const body = `# Prices and seats

A seat costs a whole number of cents [${at("whole cents")}], and is held while someone pays [${at("A seat is held")}].

- The service listens on port 9000 [${at("port 9000")}].
- <img src=x onerror=alert(1)> [click](https://example.com)`;
	return (async function* () {
		for (const word of body.split(/(?<= )/)) {
			yield { type: "text", text: word };
			await wait(8, undefined, { signal: call.signal });
		}
		yield {
			type: "done",
			stop: "end",
			usage: { input: 900, output: 80, cacheRead: 0, cacheWrite: 0 },
			message: { role: "assistant", content: [{ type: "text", text: body }] },
		};
	})();
}
