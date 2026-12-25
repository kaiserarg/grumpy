import { expect, test } from "vitest";
import { dispatch } from "../../src/server/dispatch.ts";
import { addModel, collect, testHub, user } from "./helpers.ts";

const who = { type: "chat", id: "c1" } as const;

test("streams an answer and writes down what it cost", async () => {
	const { hub } = testHub();
	addModel(hub, "cloud/good");
	const { text, last } = await collect(dispatch(hub, { model: "auto", messages: [user("hello")], who }));
	expect(text).toBe("good heard: hello");
	expect(last).toMatchObject({ type: "done", model: "cloud/good", cost: (10 * 1 + 5 * 5) / 1e6 });
	expect(hub.db.get("SELECT status, input, output, who_id FROM ledger")).toEqual({
		status: "ok",
		input: 10,
		output: 5,
		who_id: "c1",
	});
});

test("moves to the next model when one fails before writing", async () => {
	const { hub } = testHub();
	addModel(hub, "cloud/flaky", { tier: 3 });
	addModel(hub, "cloud/good", { tier: 1 });
	const { all, last } = await collect(
		dispatch(hub, { model: "auto", messages: [user("fail:overloaded")], who }),
	);
	expect(all.find((event) => event.type === "switched")).toMatchObject({
		from: "cloud/flaky",
		to: "cloud/good",
	});
	expect(last).toMatchObject({ type: "done", model: "cloud/good" });
	expect(hub.db.all("SELECT status FROM ledger ORDER BY id")).toEqual([
		{ status: "error" },
		{ status: "ok" },
	]);
});

test("a named model is not swapped for another", async () => {
	const { hub } = testHub();
	addModel(hub, "cloud/flaky");
	addModel(hub, "cloud/good");
	const { last } = await collect(
		dispatch(hub, { model: "cloud/flaky", messages: [user("fail:timeout")], who }),
	);
	expect(last).toMatchObject({ type: "error", code: "timeout" });
});

test("stops when asked", async () => {
	const { hub } = testHub();
	addModel(hub, "cloud/good");
	const stop = new AbortController();
	setTimeout(() => stop.abort(), 60);
	const { last } = await collect(
		dispatch(hub, { model: "auto", messages: [user("slow")], who, signal: stop.signal }),
	);
	expect(last).toMatchObject({ type: "error", code: "stopped" });
});

test("says so when there is no model", async () => {
	const { hub } = testHub();
	const { last } = await collect(dispatch(hub, { model: "auto", messages: [user("hi")], who }));
	expect(last).toMatchObject({ type: "error", code: "no_model" });
});
