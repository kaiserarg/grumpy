import { expect, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { kindFor } from "../../src/server/router/corrections.ts";
import { feedback } from "../../src/server/router/learn.ts";
import type { Decision, Kind } from "../../src/shared/llm.ts";
import type { Previewed, Routing } from "../../src/shared/routing.ts";
import { until } from "./board.ts";
import { addModel, busy, collect, testApp, user } from "./helpers.ts";

const routed = async (
	hub: Parameters<typeof dispatch>[0],
	text: string,
	more: object = {},
): Promise<Decision> => {
	const { all } = await collect(
		dispatch(hub, { model: "auto", messages: [user(text)], who: { type: "chat", id: "c" }, ...more }),
	);
	const event = all.find((one) => one.type === "routed");
	if (!event) throw new Error(JSON.stringify(all.at(-1)));
	return event.decision;
};
async function setup() {
	const app = await testApp();
	const preview = async (json: object) => {
		const answer = await app.call("/api/routing/preview", { json });
		return (await answer.json()) as Previewed;
	};
	const correct = (json: object) => app.call("/api/routing/corrections", { json });
	const overview = async () => (await (await app.call("/api/routing")).json()) as Routing;
	return { ...app, preview, correct, overview };
}

test("said once, it holds for that request and ones like it, and nothing else", async () => {
	const { hub, call, preview, correct, overview } = await setup();
	addModel(hub, "cloud/good");
	const before = await preview({ text: "Tell me about our quarterly churn numbers" });
	expect(before.kind).not.toBe("hard");
	expect((await correct({ text: "Tell me about our quarterly churn numbers", kind: "hard" })).status).toBe(
		200,
	);
	const kindOf = async (text: string) => (await routed(hub, text)).kind;
	expect(await kindOf("tell me about our  quarterly churn numbers")).toBe("hard");
	expect(await kindOf("Tell me about our quarterly churn numbers again")).toBe("hard");
	expect((await routed(hub, "Tell me about our quarterly churn numbers")).because).toBe(
		"You said that “tell me about our quarterly churn numbers” is hard reasoning.",
	);
	expect(await kindOf("tell me about our cat")).toBe("quick");
	expect(await kindOf("what is churn")).toBe("quick");
	// Said again, the last word counts. Taken back, it is as it was.
	await correct({ text: "Tell me about our quarterly churn numbers", kind: "extract" });
	expect(await kindOf("Tell me about our quarterly churn numbers")).toBe("extract");
	const [only, ...rest] = (await overview()).corrections;
	expect(rest).toEqual([]);
	expect(only).toMatchObject({ kind: "extract" });
	expect((await call(`/api/routing/corrections/${only!.id}`, { method: "DELETE" })).status).toBe(200);
	expect(await kindOf("Tell me about our quarterly churn numbers")).toBe(before.kind);
});

test("a short order is only known by all of its words", async () => {
	const { hub, correct } = await setup();
	addModel(hub, "cloud/good");
	await correct({ text: "Fix this: the soup is too salty", kind: "quick" });
	expect((await routed(hub, "Fix this:\n```js\nlet a = ;\n```")).kind).toBe("code");
	expect((await routed(hub, "Fix this: the soup is too salty")).kind).toBe("quick");
});

test("a follow-up goes with the corrected kind of what it follows", async () => {
	const { hub, correct } = await setup();
	addModel(hub, "cloud/good");
	await correct({ text: "Look at the seating for the gala dinner", kind: "hard" });
	const messages = [
		user("Look at the seating for the gala dinner"),
		{ role: "assistant" as const, content: [{ type: "text" as const, text: "Done." }] },
		user("now the same again"),
	];
	const { kind, because } = await routed(hub, "", { messages });
	expect([kind, because]).toEqual(["hard", "Read as hard reasoning, like the message before it."]);
});

test("correcting an answer in Chat moves what was thought of it, and the ledger's row", async () => {
	const { hub, call, correct } = await setup();
	addModel(hub, "cloud/good");
	const started = await call("/api/chat", { json: { text: "Tell me about our quarterly churn numbers" } });
	const { id } = (await started.json()) as { id: string };
	const answer = await until("it answered", () =>
		hub.db.get<{ id: number; ledger: number }>(
			"SELECT id, ledger FROM messages WHERE conversation = ? AND state = 'done' AND ledger IS NOT NULL",
			id,
		),
	);
	const was = hub.db.get<{ kind: Kind }>("SELECT kind FROM ledger WHERE id = ?", answer.ledger)!.kind;
	feedback(hub, answer.ledger, "up");
	expect((await correct({ ledger: answer.ledger, kind: "hard" })).status).toBe(200);
	expect(hub.db.all("SELECT kind, good FROM route_stats WHERE good > 0")).toEqual([
		{ kind: "hard", good: expect.closeTo(1) },
	]);
	expect(hub.db.get("SELECT kind FROM ledger WHERE id = ?", answer.ledger)).toEqual({ kind: "hard" });
	expect(was).not.toBe("hard");
	// Taken back, it leaves the kind it was moved to.
	feedback(hub, answer.ledger, "none");
	expect(hub.db.all("SELECT kind FROM route_stats WHERE good > 0.01")).toEqual([]);
	// What a program asked isn't kept.
	await routed(hub, "hello", { who: { type: "app", id: "x" } });
	const last = hub.db.get<{ id: number }>("SELECT max(id) AS id FROM ledger")!.id;
	expect((await correct({ ledger: last, kind: "hard" })).status).toBe(409);
});

test("a model chosen for a kind goes first, says so, and steps aside when it can't", async () => {
	const { hub, call, overview, preview } = await setup();
	addModel(hub, "cloud/big", { tier: 3 });
	addModel(hub, "cloud/small", { tier: 1, tools: false, context: 20_000 });
	const pick = (kind: string, model: string | null) =>
		call(`/api/routing/kinds/${kind}`, { method: "PUT", json: { model } });
	const ask = "Prove that the square root of 3 is irrational";
	expect((await preview({ text: ask })).chosen).toBe("cloud/big");
	expect((await pick("hard", "cloud/small")).status).toBe(200);
	expect(await preview({ text: ask })).toMatchObject({
		chosen: "cloud/small",
		why: "You chose it for hard reasoning.",
	});
	expect((await overview()).kinds.find((one) => one.kind === "hard")).toMatchObject({
		pick: "cloud/small",
		now: "cloud/small",
	});
	const closed = await preview({ text: ask, images: true });
	expect(closed.why).not.toMatch(/You chose/);
	// Private wins over a choice, and nothing is sent to the cloud for it.
	addModel(hub, "home/own", { tier: 1 });
	expect(await preview({ text: ask, private: true })).toMatchObject({
		chosen: "home/own",
		why: expect.stringMatching(
			/^cloud\/small, your choice for hard reasoning, can't take this: it runs in the cloud/,
		),
	});
	expect((await pick("agent", "cloud/small")).status).toBe(400);
	expect((await pick("hard", "cloud/none")).status).toBe(400);
	expect((await pick("nonsense", null)).status).toBe(404);
	expect((await pick("hard", null)).status).toBe(200);
	expect((await preview({ text: ask })).chosen).toBe("cloud/big");
});

test("a dry run goes by the mode and rules of who asks, and sends nothing", async () => {
	const { hub, calls, call, preview } = await setup();
	addModel(hub, "cloud/big", { tier: 3 });
	addModel(hub, "home/own", { tier: 1 });
	hub.db.run(
		"INSERT INTO projects (id, name, path, mode, created_at) VALUES ('p', 'P', '/p', 'local', '2026-01-01')",
	);
	const made = await call("/api/apps", { json: { name: "Notes", private: true } });
	const { app } = (await made.json()) as { app: { id: string } };
	const text = "Prove that the square root of 3 is irrational";
	expect(await preview({ text })).toMatchObject({ mode: "auto", chosen: "cloud/big" });
	expect(await preview({ text, for: { type: "project", id: "p" } })).toMatchObject({
		mode: "local",
		chosen: "home/own",
	});
	expect(await preview({ text, for: { type: "app", id: app.id } })).toMatchObject({
		mode: "auto",
		chosen: "home/own",
	});
	const gone = await call("/api/routing/preview", { json: { text, for: { type: "app", id: "gone" } } });
	expect(gone.status).toBe(404);
	expect(calls).toHaveLength(0);
	expect(hub.db.get("SELECT count(*) AS n FROM ledger")).toEqual({ n: 0 });
});

test("500 corrections don't slow a request down", async () => {
	const { hub, correct } = await setup();
	addModel(hub, "cloud/good");
	for (let at = 0; at < 510; at++)
		await correct({
			text: `Question ${at} about ${"some long subject ".repeat(20)} number ${at}`,
			kind: "hard",
		});
	expect(hub.db.get("SELECT count(*) AS n FROM route_corrections")).toEqual({ n: 500 });
	const request = {
		model: "auto",
		messages: [user("What about a long subject that is new?")],
		who: { type: "chat", id: "c" },
	} as const;
	kindFor(hub, { ...request, messages: [...request.messages] });
	expect(busy(() => kindFor(hub, { ...request, messages: [...request.messages] }))).toBeLessThan(40);
});
