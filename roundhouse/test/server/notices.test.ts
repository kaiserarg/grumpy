import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test } from "vitest";
import { approve } from "../../src/server/agents/approve.ts";
import { addProject, addTask, place, set, stoppedByPerson } from "../../src/server/board/store.ts";
import type { Hub } from "../../src/server/hub.ts";
import { setChoice, setPush, startNotices } from "../../src/server/notices/notices.ts";
import { hereCommand, hereMissing, pushRequest } from "../../src/server/notices/send.ts";
import { addQuota, checkQuotas } from "../../src/server/quota/quotas.ts";
import { type NoticeState, noticeChoice } from "../../src/shared/notices.ts";
import { until } from "./board.ts";
import { testApp, testHub } from "./helpers.ts";

type Got = { path: string; body: { topic: string; title: string; message: string } };
/** A pretend ntfy on this machine. `answers` are its first status codes; after them it takes everything. */
async function phone(answers: number[] = []) {
	const got: Got[] = [];
	const server = createServer(async (request, response) => {
		let text = "";
		for await (const piece of request) text += piece;
		const status = answers.shift() ?? 200;
		if (status === 200) got.push({ path: request.url!, body: JSON.parse(text) });
		response.writeHead(status, status === 302 ? { location: "/elsewhere" } : {}).end();
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	onTestFinished(() => void server.close());
	return { got, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}/our-secret-topic` };
}
async function listening(hub: Hub, answers?: number[]) {
	setChoice(hub, { ...noticeChoice, here: false });
	const to = await phone(answers);
	expect(setPush(hub, { kind: "ntfy", address: to.address })).toBeNull();
	const project = addProject(hub, "/nowhere/timetable", { target: "main", agents: 2 }).id;
	const add = (title: string) => addTask(hub, project, { title }).id;
	const start = () => startNotices(hub, { gather: 20, tries: [0, 5] });
	const quiet = () => new Promise((done) => setTimeout(done, 80));
	return { ...to, project, add, start, quiet };
}
const landed = (hub: Hub, project: string, task: number, state: string) =>
	hub.db.run(
		"INSERT INTO landings (project, task, state, created_at, ended_at) VALUES (?, ?, ?, ?, ?)",
		project,
		task,
		state,
		hub.now().toISOString(),
		hub.now().toISOString(),
	);

test("what comes together makes one notice, what waited before none, and nothing is said twice", async () => {
	const { hub } = testHub();
	const { got, add, start, quiet, project } = await listening(hub);
	const [old, one, two] = [add("Old"), add("Map view"), add("Dates")];
	add("Something else to do");
	place(hub, old, "ready", { stuck: "Which one?" });
	start();
	place(hub, one, "ready", { stuck: "Which colour? The key is hunter2" });
	landed(hub, project, two, "passed");
	place(hub, two, "review");
	await until("it arrives", () => got.length === 1);
	expect(got[0]).toEqual({
		path: "/",
		body: {
			topic: "our-secret-topic",
			title: "timetable needs you",
			message: "“Map view” is stuck.\n“Dates” is ready for you to look at.",
		},
	});
	set(hub, one, { title: "Map" });
	place(hub, one, "ready");
	await quiet();
	expect(got).toHaveLength(1);
	// Answered, and stuck on something new.
	place(hub, one, "ready", { stuck: "And which size?" });
	await until("the new question arrives", () => got.length === 2);
});

test("stopping an agent yourself is no news, a command to allow is", async () => {
	const { hub } = testHub();
	const { got, add, start, quiet } = await listening(hub);
	const [one, two] = [add("Map view"), add("Dates")];
	start();
	place(hub, one, "ready", { stuck: stoppedByPerson });
	await quiet();
	expect(got).toHaveLength(0);
	hub.db.run(
		"INSERT INTO runs (id, task, agent, worker, started_at, beat_at) VALUES ('r', ?, 'Agent 1', 'hub', '', '')",
		two,
	);
	place(hub, two, "working");
	const stop = new AbortController();
	const asked = approve(hub, { run: "r", command: "rm -rf build", signal: stop.signal });
	await until("it asks", () => got.length === 1);
	expect(got[0]!.body.message).toBe("“Dates” waits for your yes to a command.");
	stop.abort();
	await asked;
});

test("says that agents ran out of work once they did, not between two tasks", async () => {
	const { hub } = testHub();
	const { got, add, start, quiet, project } = await listening(hub);
	const [one, two] = [add("Map view"), add("Dates")];
	start();
	const land = (task: number) => {
		place(hub, task, "working");
		landed(hub, project, task, "landed");
		place(hub, task, "landed");
	};
	land(one);
	await quiet();
	expect(got).toHaveLength(0);
	land(two);
	await until("it arrives", () => got.length === 1);
	expect(got[0]!.body).toMatchObject({
		title: "timetable is done",
		message: "Agents have nothing left to do. 2 landed.",
	});
});

test("a limit that is used up is said once", async () => {
	const { hub } = testHub();
	const { got, start, quiet } = await listening(hub);
	addQuota(hub, {
		label: "Budget",
		scope: { type: "all" },
		unit: "requests",
		amount: 1,
		span: "month",
		hard: true,
		enabled: true,
		resetsAt: null,
	});
	start();
	hub.db.run(
		"INSERT INTO ledger (at, model, provider, who_type, who_id, status) VALUES (?, 'm', 'cloud', 'chat', 'c', 'ok')",
		hub.now().toISOString(),
	);
	checkQuotas(hub);
	checkQuotas(hub);
	await until("it arrives", () => got.length === 1);
	await quiet();
	expect(got).toHaveLength(1);
	expect(got[0]!.body.title).toBe("A limit stops requests");
	expect(got[0]!.body.message).toContain("“Budget” (1 request a month) is used up.");
});

test("tries again when the service is down, gives up when it says no, and never follows it elsewhere", async () => {
	for (const [answers, arrives, problem] of [
		[[503], 1, null],
		[[403], 0, /answered 403\. Is the address/],
		[[302], 0, /answered 302/],
	] as const) {
		const { hub, call } = await testApp();
		const { got, address, add, start } = await listening(hub, [...answers]);
		start();
		place(hub, add("Map view"), "ready", { stuck: "Which?" });
		const sent = await until("it is over", async () => {
			const state = (await (await call("/api/notices")).json()) as NoticeState;
			return state.push?.sent;
		});
		expect(got).toHaveLength(arrives);
		if (problem) expect(sent.problem).toMatch(problem);
		else expect(sent.problem).toBeNull();
		expect(sent.problem ?? "").not.toContain(new URL(address).pathname);
	}
});

test("the address is sealed, and no answer has it", async () => {
	const { hub, call } = await testApp();
	const { address } = await phone();
	const json = { kind: "ntfy", address };
	const answer = await call("/api/notices/push", { method: "PUT", json });
	expect(answer.status).toBe(200);
	expect(await answer.text()).not.toContain("our-secret-topic");
	expect(JSON.stringify(hub.db.all("SELECT * FROM settings"))).not.toContain("our-secret-topic");
	for (const wrong of [
		"https://ntfy.sh/",
		"file:///etc/passwd",
		"https://me:pass@ntfy.sh/topic",
		"ntfy.sh/x",
	]) {
		const refused = await call("/api/notices/push", {
			method: "PUT",
			json: { kind: "ntfy", address: wrong },
		});
		expect(refused.status, wrong).toBe(400);
	}
});

test("a key in a title doesn't leave", async () => {
	const { hub } = testHub();
	const { got, add, start } = await listening(hub);
	start();
	const secret = `sk-ant-api03-${"a1B2".repeat(10)}`;
	place(hub, add(`Use ${secret} here`), "ready", { stuck: "Which?" });
	await until("it arrives", () => got.length === 1);
	expect(got[0]!.body.message).toBe("“Use (hidden) here” is stuck.");
});

test("a title is never a script, an option, markup or a call to everyone", () => {
	const notice = { title: "--exec", text: '<b>"& do shell script "x"' };
	const [, mac] = hereCommand(notice, "darwin");
	expect(mac.slice(-3)).toEqual(["--", notice.title, notice.text]);
	expect(mac.slice(0, -3).join("\n")).not.toContain("shell");
	const [, linux] = hereCommand(notice, "linux");
	expect(linux.slice(-3)).toEqual(["--", "--exec", '&lt;b&gt;"&amp; do shell script "x"']);
	const everyone = { title: "x", text: "<!channel> @everyone" };
	expect(pushRequest({ kind: "slack", address: "https://hooks.example/x" }, everyone).body).toEqual({
		text: "x\n&lt;!channel&gt; @everyone",
	});
	expect(pushRequest({ kind: "discord", address: "https://discord.example/x" }, everyone).body).toMatchObject(
		{
			allowed_mentions: { parse: [] },
		},
	);
	// An ntfy of one's own may live in a folder.
	expect(pushRequest({ kind: "ntfy", address: "https://home.example/ntfy/topic" }, everyone).url).toBe(
		"https://home.example/ntfy",
	);
	expect(hereMissing({}, "linux")).toContain("desktop");
});

test("an export leaves the address out", async () => {
	const { hub, call } = await testApp();
	setPush(hub, { kind: "ntfy", address: "https://ntfy.sh/our-secret-topic" });
	expect(await (await call("/api/settings/export")).text()).not.toContain('"notices_push"');
});
