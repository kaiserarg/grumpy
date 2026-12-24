import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "playwright/test";
import { type Keys, seal } from "../../src/gate/envelope";
import type { Plan } from "../../src/gate/messages";
import type { OperationRecord } from "../../src/gate/records";
import { exportPublic, hashOf, newKeyPair, sign } from "../../src/gate/sign";
import { connectAgent } from "./agent";
import { apiAt, type Stage, startStage, until } from "./stage";

/**
 * The connector as people install it: `install.sh` in a container of its own, the helper as root and the
 * connector as its own user. It also tries what someone could do who has taken over that user.
 */
const run = promisify(execFile);
const root = new URL("../..", import.meta.url).pathname;
const FILE = "/srv/app/settings.txt";

let stage: Stage;
let box: Awaited<ReturnType<typeof startBox>>;
/** A workspace apart from the stage's own, which may not have room for another server. */
let gate: Stage["gate"];
let token: string;
let serverId: string;
let phone: Keys;

test.beforeAll(async () => {
	test.setTimeout(6 * 60_000);
	stage = await startStage({ say: console.log });
	const api = apiAt(stage.url);
	const { workspaceId } = await api<{ workspaceId: string }>("POST", "/auth/signup", {
		name: "Owner",
		email: "owner@example.com",
		password: stage.password,
	});
	gate = (method, path, body) => api(method, `/workspaces/${workspaceId}/gate${path}`, body);
	const agent = { name: "Agent", serverIds: null };
	token = (await gate<{ token: string }>("POST", "/agents", agent)).token;
	box = await startBox();
	const install = await box.as("root", "sh /src/connector/install/install.sh");
	expect(install, install.text).toMatchObject({ code: 0 });
	const added = await gate<{ server: { id: string }; code: string }>("POST", "/servers", {
		name: "installed",
	});
	serverId = added.server.id;
	const enrolled = await box.as("root", `airlock enroll ${stage.url} ${added.code}`);
	expect(enrolled, enrolled.text).toMatchObject({ code: 0 });
	await box.must(
		`sed -i 's|"folders": \\[\\]|"folders": ["/srv/app"]|' /etc/airlock/connector.json`,
	);
	await box.must(
		`sed -i 's|"dockerSocket": null|"dockerSocket": "/var/run/docker.sock"|' /etc/airlock/connector.json`,
	);
	await box.must(`install -d -m 755 /srv/app && echo OLD > ${FILE}`);
	await box.must(`chown 1000:1001 ${FILE} && chmod 640 ${FILE}`);

	const pair = await newKeyPair(false);
	phone = { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
	await gate("POST", "/devices", { name: "Phone", publicKey: phone.publicKey });
	await box.must(`airlock devices accept ${phone.publicKey} --name Phone --yes`);

	// What the two units for systemd do.
	await box.must("install -d -g airlock -m 750 /run/airlock");
	await box.start("0:airlock", "airlock helper");
	await until("the helper", 30, async () =>
		(await box.as("root", "airlock status")).text.includes("Helper:    running"),
	);
	await box.start("airlock", "airlock run");
	await until("the installed connector", 60, async () => {
		const { servers } = await gate<{ servers: { id: string; online: boolean }[] }>(
			"GET",
			"/servers",
		);
		return servers.some(({ id, online }) => id === serverId && online);
	});
});
test.afterAll(async () => {
	await box?.stop();
	await stage?.stop();
});

test("a file is changed and put back through the root helper", async () => {
	const before = await box.must(`cat ${FILE}; stat -c '%u:%g %a' ${FILE}`);
	expect(before).toBe("OLD\n1000:1001 640\n");
	const id = await ask("file_write", { path: FILE, content: "NEW\n" });
	expect(await box.must(`cat ${FILE}`)).toBe("OLD\n");
	expect((await approve(id)).state).toBe("done");
	expect(await box.must(`cat ${FILE}; stat -c '%u:%g %a' ${FILE}`)).toBe("NEW\n1000:1001 640\n");

	const { operation } = await gate<{ operation: OperationRecord }>(
		"POST",
		`/operations/${id}/undo`,
	);
	expect((await approve(operation.id)).state).toBe("done");
	expect(await box.must(`cat ${FILE}; stat -c '%u:%g %a' ${FILE}`)).toBe(before);
});

test("a container is stopped and started again through the root helper", async () => {
	const { stdout } = await run("docker", [
		...["run", "--detach", "--init", "--label", "airlock.testbed=true"],
		...["alpine:3.20", "sleep", "600"],
	]);
	const container = stdout.trim();
	const inspect = async (what: string) =>
		(await run("docker", ["inspect", "--format", what, container])).stdout.trim();
	try {
		const name = (await inspect("{{.Name}}")).slice(1);
		const id = await ask("container_stop", { container: name });
		expect(await inspect("{{.State.Running}}")).toBe("true");
		expect((await approve(id)).state).toBe("done");
		expect(await inspect("{{.State.Running}}")).toBe("false");
		const { operation } = await gate<{ operation: OperationRecord }>(
			"POST",
			`/operations/${id}/undo`,
		);
		expect((await approve(operation.id)).state).toBe("done");
		expect(await inspect("{{.State.Running}}")).toBe("true");
	} finally {
		await run("docker", ["rm", "--force", container]);
	}
});

test("the owner approves on the server itself, for exactly the plan that was read", async () => {
	const id = await ask("file_delete", { path: FILE });
	await waiting(id);
	const shown = await box.as("root", `airlock approve ${id}`);
	expect(shown.code).toBe(1);
	expect(shown.text).toContain(`Delete ${FILE}`);
	const hash = shown.text.match(/Plan ([0-9a-f]{64})/)?.[1] as string;
	const other = await box.as("root", `airlock approve ${id} --plan ${"0".repeat(64)}`);
	expect(other.text).toContain("Nothing was approved");
	expect(await box.must(`cat ${FILE}`)).toBe("OLD\n");
	await box.must(`airlock approve ${id} --plan ${hash}`);
	expect((await settled(id)).state).toBe("done");
	expect((await box.as("root", `test -e ${FILE}`)).code).toBe(1);
	await box.must(`echo OLD > ${FILE} && chown 1000:1001 ${FILE} && chmod 640 ${FILE}`);
});

test("whoever takes over the connector's user gets no further", async () => {
	for (const command of [
		`cat ${FILE}`,
		"ls /var/lib/airlock/helper",
		`node -e 'require("node:net").connect("/var/run/docker.sock").on("error", (e) => { console.log(e.code === "EACCES" ? "denied" : e.code); process.exit(1) }).on("connect", () => process.exit(0))'`,
		"touch /var/lib/airlock/local/x.json",
		"touch /etc/airlock/paused",
		"sh -c 'echo {} > /etc/airlock/policy.json'",
		"sh -c 'echo {} > /etc/airlock/connector.json'",
		"mv /var/lib/airlock/connector /var/lib/airlock/mine",
		"touch /opt/airlock/connector/src/x.ts",
	]) {
		const { code, text } = await box.as("airlock", command);
		expect([command, code !== 0, /denied/i.test(text)]).toEqual([command, true, true]);
	}

	// With its own key it can sign, but not as the service.
	const now = Date.now();
	const content = {
		type: "ask" as const,
		operationId: crypto.randomUUID(),
		operation: { kind: "file.delete" as const, path: FILE },
		policy: { version: 1 as const, rules: [] },
		askedBy: "Nobody",
	};
	const pair = await newKeyPair(false);
	const own = { privateKey: pair.privateKey, publicKey: await exportPublic(pair.publicKey) };
	const forged = JSON.parse(
		await seal("to-server", content, { serverId, seq: 999, now, keys: own }),
	);
	expect(await helper({ action: "plan", ask: forged, plan: null, approval: null })).toMatchObject({
		ok: false,
		message: expect.stringContaining("The signature is wrong"),
	});

	// It does have the service's real message and the helper's real plan. Without a person that isn't enough.
	const id = await ask("file_delete", { path: FILE });
	await waiting(id);
	const entry = JSON.parse(await box.must(`cat /var/lib/airlock/connector/journal/${id}.json`)) as {
		ask: unknown;
		plan: Plan;
	};
	const request = { action: "run", ask: entry.ask, plan: entry.plan, approval: null };
	expect(await helper(request)).toMatchObject({ ok: false, message: "Nobody approved this" });
	const selfMade = await sign("approval", approvalFor(id, await hashOf(entry.plan as never)), own);
	expect(await helper({ ...request, approval: selfMade })).toMatchObject({
		ok: false,
		message: expect.stringContaining("isn't one this server's owner accepted"),
	});
	const changed = { ...entry.plan, summary: "Nothing much" };
	const real = await sign("approval", approvalFor(id, await hashOf(changed as never)), phone);
	expect(await helper({ ...request, plan: changed, approval: real })).toMatchObject({
		ok: false,
		message: "The helper didn't make this plan",
	});
	expect(await box.must(`cat ${FILE}`)).toBe("OLD\n");
	await gate("POST", `/operations/${id}/deny`);
});

/** Asks as an agent, and gives the operation's id. */
async function ask(tool: string, input: object) {
	const agent = await connectAgent(stage.url, token);
	try {
		const { text } = await agent.call(tool, { server: "installed", ...input });
		const id = text.match(/Operation: (\S+)/)?.[1];
		expect(id, text).toBeTruthy();
		return id as string;
	} finally {
		await agent.close();
	}
}

const operation = async (id: string) =>
	(await gate<{ operation: OperationRecord }>("GET", `/operations/${id}`)).operation;

async function waiting(id: string) {
	await expect.poll(async () => (await operation(id)).state).toBe("waiting");
	return operation(id);
}
async function settled(id: string) {
	await expect.poll(async () => (await operation(id)).state).not.toMatch(/sent|waiting|approved/);
	return operation(id);
}

const approvalFor = (operationId: string, planHash: string) => ({
	v: 1,
	operationId,
	serverId,
	planHash,
	issuedAt: Date.now(),
	expiresAt: Date.now() + 60_000,
	nonce: crypto.randomUUID(),
});

/** Approves as the phone would, by the hash of the plan it was given. */
async function approve(id: string) {
	const { plan } = await waiting(id);
	const approval = await sign("approval", approvalFor(id, await hashOf(plan as never)), phone);
	await gate("POST", `/operations/${id}/approve`, { approval });
	return settled(id);
}

/** Puts one question to the helper's socket, as the connector's user. */
async function helper(request: object) {
	const code = `
		const socket = require("node:net").connect("/run/airlock/helper.sock");
		socket.write(Buffer.from(process.argv[1], "base64").toString() + "\\n");
		socket.pipe(process.stdout);`;
	const question = Buffer.from(JSON.stringify(request)).toString("base64");
	const { stdout } = await run("docker", [
		...["exec", "--user", "airlock", box.id, "node", "-e", code, question],
	]);
	return JSON.parse(stdout) as { ok: boolean; message?: string };
}

/** A container of its own with a copy of the source in /src. It shares the machine's network, to reach the app. */
async function startBox() {
	const proxy = process.env.HTTPS_PROXY ?? "";
	const authorities = process.env.NODE_EXTRA_CA_CERTS;
	const { stdout } = await run("docker", [
		...["run", "--detach", "--rm", "--init", "--label", "airlock.testbed=true"],
		...["--network", "host", "--volume", `${root}:/copy:ro`],
		...["--volume", "/var/run/docker.sock:/var/run/docker.sock"],
		// Only for npm, where the machine has a proxy.
		...["--env", `HTTPS_PROXY=${proxy}`],
		...(authorities
			? [
					...["--volume", `${authorities}:/authorities.pem:ro`],
					...["--env", "NODE_EXTRA_CA_CERTS=/authorities.pem"],
				]
			: []),
		...["node:22-slim", "sleep", "infinity"],
	]);
	const id = stdout.trim();
	const as = async (user: string, command: string) => {
		const args = ["exec", "--user", user, id, "sh", "-c", `umask 022; ${command}`];
		return run("docker", args).then(
			({ stdout, stderr }) => ({ code: 0, text: stdout + stderr }),
			(error) => ({ code: Number(error.code), text: `${error.stdout}${error.stderr}` }),
		);
	};
	const must = async (command: string) => {
		const { code, text } = await as("root", command);
		if (code !== 0) throw new Error(`${command}: ${text}`);
		return text;
	};
	await must("mkdir /src && cd /copy && cp -R connector src package.json /src/");
	return {
		id,
		as,
		must,
		start: (user: string, command: string) =>
			run("docker", ["exec", "--detach", "--user", user, id, "sh", "-c", `exec ${command}`]),
		stop: () => run("docker", ["rm", "--force", id]),
	};
}
