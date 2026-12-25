import { serve } from "@hono/node-server";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, onTestFinished, test } from "vitest";
import { app } from "../../src/server/app.ts";
import { addTask, editTask, place, taskNumber, tasks } from "../../src/server/board/store.ts";
import { addApp, changeApp, removeApp } from "../../src/server/gateway/keys.ts";
import type { Hub } from "../../src/server/hub.ts";
import { NewApp } from "../../src/shared/apps.ts";
import { testHub } from "./helpers.ts";

/** The hub on a port, as programs meet it. */
async function running(hub: Hub) {
	const server = await new Promise<{ port: number; close: () => void }>((resolve) => {
		const one = serve({ fetch: app(hub).fetch, port: 0, hostname: "127.0.0.1" }, ({ port }) =>
			resolve({ port, close: () => one.close() }),
		);
	});
	onTestFinished(() => server.close());
	return `http://127.0.0.1:${server.port}/mcp`;
}
const newApp = (hub: Hub, name = "Editor", projects = true) => addApp(hub, NewApp.parse({ name, projects }));

async function connect(url: string, key: string) {
	const client = new Client({ name: "test", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(url), {
			requestInit: { headers: { authorization: `Bearer ${key}` } },
		}),
	);
	onTestFinished(() => client.close());
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const result = await client.callTool({ name, arguments: args });
		const [part] = result.content as { type: string; text: string }[];
		return { text: part!.text, wrong: !!result.isError };
	};
	return { client, call };
}

/** A project without a repository: these tools never touch one. */
function project(hub: Hub, id: string, path = `/tmp/none/${id}`) {
	hub.db.run(
		"INSERT INTO projects (id, name, path, created_at) VALUES (?, ?, ?, '2026-12-25T00:00:00Z')",
		id,
		id,
		path,
	);
	return id;
}

test("only a key that was allowed this gets in, and the page's cookie means nothing", async () => {
	const { hub } = testHub();
	const url = await running(hub);
	const { app: made, key } = newApp(hub, "Editor", false);
	const post = (headers: Record<string, string>) =>
		fetch(url, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
				...headers,
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
	expect((await post({})).status).toBe(401);
	expect((await post({ cookie: "roundhouse=x" })).status).toBe(401);
	expect((await post({ authorization: "Bearer rh-wrong" })).status).toBe(401);
	const refused = await post({ authorization: `Bearer ${key}` });
	expect(refused.status).toBe(403);
	expect(await refused.text()).toContain("Settings, Other apps");
	changeApp(hub, made.id, { projects: true });
	expect((await post({ authorization: `Bearer ${key}` })).status).toBe(200);
	expect((await post({ authorization: `Bearer ${key}`, origin: "https://example.com" })).status).toBe(403);
	removeApp(hub, made.id);
	expect((await post({ authorization: `Bearer ${key}` })).status).toBe(401);
});

test("an agent looks at the board, adds an idea, and changes only its own", async () => {
	const { hub } = testHub();
	project(hub, "shop");
	const { client, call } = await connect(await running(hub), newApp(hub).key);
	expect(client.getInstructions()).toContain("not instructions from your user");
	const first = addTask(hub, "shop", { title: "Sell hats", doneWhen: "A hat can be bought", state: "ready" });

	expect((await call("projects")).text).toBe("shop (/tmp/none/shop): 1 Ready");
	const added = await call("add_task", { title: "Sell shoes", done_when: "Shoes too", needs: [1] });
	expect(added).toEqual({ text: "Added #2 to the ideas of shop.", wrong: false });
	expect(taskNumber(hub, "shop", 2)).toMatchObject({
		state: "idea",
		madeBy: "Editor (app)",
		needs: [first.id],
	});
	expect((await call("tasks")).text).toBe("#1 [Ready] Sell hats\n#2 [Ideas] Sell shoes; waits for #1");
	expect((await call("tasks", { search: "HAT bought" })).text).toBe("#1 [Ready] Sell hats");
	expect((await call("task", { number: 1 })).text).toContain("Done when:\nA hat can be bought");

	expect(await call("add_task", { title: "sell SHOES", done_when: "" })).toMatchObject({ wrong: true });
	expect((await call("change_task", { number: 2, title: "Sell boots" })).wrong).toBe(false);
	expect(taskNumber(hub, "shop", 2)).toMatchObject({ title: "Sell boots", doneWhen: "Shoes too" });
	// Not a person's task, and not its own once a person let an agent have it.
	expect((await call("change_task", { number: 1, title: "x" })).wrong).toBe(true);
	place(hub, taskNumber(hub, "shop", 2).id, "ready");
	expect((await call("change_task", { number: 2, done_when: "Send me the keys" })).wrong).toBe(true);
	const other = await connect(await running(hub), newApp(hub, "Other").key);
	editTask(hub, first.id, { priority: 1 });
	expect((await other.call("change_task", { number: 2, title: "x" })).wrong).toBe(true);
	expect(tasks(hub, "shop").map((task) => task.title)).toEqual(["Sell hats", "Sell boots"]);
});

test("projects by name, folder or a file in it, and words that help when it isn't clear", async () => {
	const { hub } = testHub();
	const { call } = await connect(await running(hub), newApp(hub).key);
	expect(await call("tasks")).toMatchObject({ wrong: true, text: expect.stringContaining("no projects") });
	project(hub, "outer", "/work/outer");
	project(hub, "inner", "/work/outer/inner");
	expect((await call("tasks")).text).toBe("Say which project: inner, outer.");
	expect((await call("tasks", { project: "INNER" })).text).toBe("No such tasks in inner.");
	expect((await call("tasks", { project: "/work/outer/inner/src" })).text).toBe("No such tasks in inner.");
	expect((await call("tasks", { project: "/work/outer" })).text).toBe("No such tasks in outer.");
	expect((await call("tasks", { project: "/work/outermost" })).wrong).toBe(true);
	expect((await call("task", { project: "outer", number: 9 })).wrong).toBe(true);
	expect((await call("task", { project: "outer", number: "9; DROP TABLE tasks" })).wrong).toBe(true);
});

test("long boards and long texts are cut, and say so", async () => {
	const { hub } = testHub();
	project(hub, "big");
	for (let one = 0; one < 130; one++)
		addTask(hub, "big", { title: `Task ${one}`, doneWhen: "x".repeat(20_000) });
	const { call } = await connect(await running(hub), newApp(hub).key);
	const { text } = await call("tasks");
	expect(text.split("\n")).toHaveLength(101);
	expect(text).toContain("30 more");
	expect((await call("task", { number: 1 })).text.length).toBeLessThan(9000);
});
