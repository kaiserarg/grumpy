import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Operation } from "../../src/gate/operations.ts";
import { keyId } from "../../src/gate/sign.ts";
import type { Waits } from "../src/connection.ts";
import { newServerKey, writeOwn } from "../src/keys.ts";
import { folders } from "../src/local.ts";
import { lockFolder, startConnector } from "../src/main.ts";
import { runnerFor } from "../src/registry.ts";
import { newReplay } from "../src/replay.ts";
import { fakeService } from "./fake-service.ts";
import { fakeExecutors } from "./fakes.ts";
import { approvalOf, newKeys, rules } from "./service.ts";

const write: Operation = { kind: "file.write", path: "/srv/a", content: "new" };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const clean of cleanup.splice(0).reverse()) await clean();
});

const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 10 });

/** An enrolled server with files in memory, and a service that it is connected to. */
async function enrolled(waits: Partial<Waits> = {}) {
	const service = await fakeService("server1");
	cleanup.push(service.stop);
	const root = await mkdtemp(join(tmpdir(), "airlock-test-"));
	const at = folders({ AIRLOCK_CONFIG: join(root, "etc"), AIRLOCK_STATE: join(root, "var") });
	await mkdir(at.config, { recursive: true });
	await mkdir(at.connector, { recursive: true });
	const phone = await newKeys();
	const settings = {
		serverId: "server1",
		service: service.url,
		workspaceKey: service.keys.publicKey,
		devices: [{ key: await keyId(phone.publicKey), publicKey: phone.publicKey, name: "Phone" }],
		stateFolder: at.connector,
	};
	await writeFile(at.settingsFile, JSON.stringify(settings));
	await writeFile(at.policyFile, JSON.stringify(rules()));
	const key = await newServerKey();
	await writeOwn(at.connector, "key.json", key.text);
	await newReplay(at.connector);
	service.connectorKey = key.publicKey;

	const { files, executors, log } = fakeExecutors(new Map([["/srv/a", "old"]]));
	const runner = runnerFor(executors);
	const lines: string[] = [];
	const start = async () => {
		const connector = await startConnector({
			folders: at,
			helper: runner,
			local: runner,
			trust: process.getuid?.() ?? 0,
			log: (line) => lines.push(line),
			waits: { first: 20, longest: 50, refused: 50, ...waits },
		});
		cleanup.push(connector.stop);
		return connector;
	};
	return { service, root, at, phone, files, log, lines, start };
}
const ask = (operationId: string, operation: Operation) =>
	({ type: "ask", operationId, operation, policy: rules(), askedBy: "Agent" }) as const;

describe("the connection", () => {
	test("proves who it is, says what it is, and takes a change from question to result", async () => {
		const t = await enrolled();
		await t.start();
		await until(() => expect(t.service.messages[0]).toMatchObject({ type: "about" }));
		await t.service.send(ask("op1", write));
		await until(() => expect(t.service.answers()).toHaveLength(1));
		const waiting = t.service.answers()[0]?.answer;
		if (waiting?.state !== "waiting") throw new Error("It should wait");
		const approval = await approvalOf(waiting.plan, t.phone, Date.now());
		await t.service.send({ type: "approved", operationId: "op1", approval });
		await until(() => expect(t.service.answers()[1]?.answer).toMatchObject({ state: "done" }));
		expect(t.files.get("/srv/a")).toBe("new");
	});

	test("tells its time, and writes down why the service hung up, on one line", async () => {
		const t = await enrolled();
		const { connected } = await t.start();
		expect(connected).toBe(false);
		await until(() => expect(t.service.socket).not.toBeNull());
		t.service.socket?.close(4004, "This server's clock is 60 s ahead\nConnected");
		await until(() => expect(t.lines.join()).toContain("clock is 60 s ahead"));
		expect(t.lines.filter((line) => line.includes("\n"))).toEqual([]);
	});

	test("30: cut off after the change and before the reply, it reports and doesn't run again", async () => {
		const t = await enrolled();
		const first = await t.start();
		await until(() => expect(first.connected).toBe(true));
		await t.service.send(ask("op1", write));
		await until(() => expect(t.service.answers()).toHaveLength(1));
		const waiting = t.service.answers()[0]?.answer;
		if (waiting?.state !== "waiting") throw new Error("It should wait");
		const approval = await approvalOf(waiting.plan, t.phone, Date.now());

		t.service.confirm = false;
		const approved = { type: "approved", operationId: "op1", approval } as const;
		await t.service.send(approved);
		await until(() => expect(t.log.runs).toBe(1));
		await until(() => expect(t.service.answers()).toHaveLength(2));
		t.service.socket?.cut();
		// Reconnecting offers it again, and so does a new process.
		await until(() => expect(t.service.answers().length).toBeGreaterThanOrEqual(3));
		await first.stop();
		const before = t.service.answers().length;
		await t.start();
		await until(() => expect(t.service.answers().length).toBeGreaterThan(before));
		t.service.confirm = true;
		await t.service.send(approved);
		await until(() => expect(t.service.answers().length).toBeGreaterThan(before + 1));
		const done = t.service.answers().slice(1);
		expect(new Set(done.map(({ answerId }) => answerId)).size).toBe(1);
		expect(done.every(({ answer }) => answer.state === "done")).toBe(true);
		expect(t.log.runs).toBe(1);
	});

	test("30: killed in the middle of a change, the next process reports it and doesn't run it", async () => {
		const t = await enrolled();
		const marks = join(t.root, "marks");
		const child = new URL("./crash-child.ts", import.meta.url).pathname;
		const start = () => {
			const running = spawn(process.execPath, [child, marks, t.root], { stdio: "ignore" });
			const kill = async () => {
				if (running.exitCode !== null || running.signalCode !== null) return;
				const gone = once(running, "exit");
				running.kill("SIGKILL");
				await gone;
			};
			cleanup.push(kill);
			return kill;
		};
		const kill = start();
		await until(() => expect(t.service.messages).toHaveLength(1));
		await t.service.send(ask("op1", write));
		await until(() => expect(t.service.answers()).toHaveLength(1));
		const waiting = t.service.answers()[0]?.answer;
		if (waiting?.state !== "waiting") throw new Error("It should wait");
		const approval = await approvalOf(waiting.plan, t.phone, Date.now());
		const approved = { type: "approved", operationId: "op1", approval } as const;
		await t.service.send(approved);
		await vi.waitFor(async () => expect(await readFile(marks, "utf8")).toBe("ran\n"), 10_000);
		await kill();

		start();
		await until(() => expect(t.service.answers()).toHaveLength(2));
		expect(t.service.answers()[1]?.answer).toMatchObject({
			state: "failed",
			message: expect.stringMatching(/may have happened/),
		});
		// The service missed the answer and passes on the approval once more.
		await t.service.send(approved);
		await until(() => expect(t.service.answers()).toHaveLength(3));
		expect(await readFile(marks, "utf8")).toBe("ran\n");
	});

	test("a repeated, forged or misaddressed message is dropped, and the next one still works", async () => {
		const t = await enrolled();
		await t.start();
		await until(() => expect(t.service.messages).toHaveLength(1));
		const text = await t.service.send(ask("op1", write));
		await until(() => expect(t.service.answers()).toHaveLength(1));
		t.service.socket?.send(text);
		await t.service.send(ask("op2", write), await newKeys());
		t.service.socket?.send("not json");
		await t.service.send(ask("op3", write));
		await until(() => expect(t.service.answers()).toHaveLength(2));
		expect(t.service.answers().map(({ operationId }) => operationId)).toEqual(["op1", "op3"]);
		expect(t.lines.filter((line) => line.startsWith("Refused a message"))).toHaveLength(3);
		expect(t.service.connections).toBe(1);
	});

	test("tells an impostor nothing", async () => {
		const t = await enrolled();
		t.service.welcomeKeys = await newKeys();
		const connector = await t.start();
		await until(() => expect(t.service.connections).toBeGreaterThan(2));
		expect(connector.connected).toBe(false);
		expect(t.service.messages).toEqual([]);
		expect(t.service.badHellos).toBe(0);
	});

	test("comes back when the service goes silent without closing", async () => {
		const t = await enrolled({ ping: 20, silence: 100 });
		const connector = await t.start();
		await until(() => expect(connector.connected).toBe(true));
		t.service.alive = false;
		await until(() => expect(t.service.connections).toBeGreaterThan(1));
		t.service.alive = true;
		await until(() => expect(connector.connected).toBe(true));
	});

	test("says so when the rules on the server change, and allows nothing when they are broken", async () => {
		const t = await enrolled({ about: 20 });
		await t.start();
		await until(() => expect(t.service.messages).toHaveLength(1));
		await writeFile(t.at.policyFile, "{ broken");
		await until(() => expect(t.service.messages).toHaveLength(2));
		expect(t.service.messages[1]).toMatchObject({
			about: { policy: { rules: [{ outcome: "never" }] } },
		});
		await t.service.send(ask("op1", { kind: "file.read", path: "/srv/a", offset: 0, length: 9 }));
		await until(() => expect(t.service.answers()[0]?.answer.state).toBe("refused"));
	});

	test("two processes can't share a folder, and a crash leaves no lock", async () => {
		const t = await enrolled();
		const first = await t.start();
		await expect(t.start()).rejects.toThrow(/already running/);
		await first.stop();
		// What a killed process leaves behind: a socket file that nobody listens on.
		await writeFile(join(t.at.connector, "lock.sock"), "");
		const unlock = await lockFolder(t.at.connector);
		await unlock();
	});
});
