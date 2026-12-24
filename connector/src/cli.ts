#!/usr/bin/env node
import { existsSync } from "node:fs";
import { lstat, mkdir, readdir, unlink } from "node:fs/promises";
import { connect } from "node:net";
import { hostname } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import type { Json } from "../../src/gate/canonical.ts";
import { planSchema } from "../../src/gate/envelope.ts";
import { policyHash, policyProblems } from "../../src/gate/evaluate.ts";
import { matchesPath, normalizePath } from "../../src/gate/paths.ts";
import { PROTECTED_PATHS } from "../../src/gate/policy.ts";
import { hashOf, importPublic, keyId } from "../../src/gate/sign.ts";
import { product } from "../../src/shared/product.ts";
import { databaseProblems } from "./db/check.ts";
import { enroll, writeSettings } from "./enroll.ts";
import { Refusal } from "./executor.ts";
import { fileExecutors } from "./files.ts";
import { type HelperOptions, serveHelper } from "./helper.ts";
import { helperClient } from "./helper-client.ts";
import { readEntry } from "./journal.ts";
import { approveLocally, folders, isPaused, writeWhole } from "./local.ts";
import { startConnector, VERSION } from "./main.ts";
import { executors } from "./registry.ts";
import { restorePointsIn } from "./restore.ts";
import { readPolicy, readSettings } from "./settings.ts";
import { addDatabase, asker, dockerOff, dockerOn, removeDatabase } from "./setup.ts";
import { grouped, plain, planLines } from "./show.ts";

const HELP = `airlock ${VERSION}: lets AI agents ask for things on this server, and you decide.
Early preview: do not use on production until an outside security review.

  enroll URL CODE [--replace]     connect this server to a workspace, with the code the app shows
  run [--in-process]              the connector. Runs as its own user, started by the system
  helper                          the part that needs root. Started by the system
  status                          what is set up, and what is running
  pause, resume                   stop everything at once, and go on
  folders list                    folders agents may be let into
  folders add PATH                let agents into a folder, if it is safe to
  folders remove PATH             take that back
  databases list                  databases agents may use
  databases add NAME              let agents into a database. Asks for the address and passwords
  databases remove NAME           take that back
  docker on [SOCKET], docker off  let agents see containers, and ask to start and stop them
  devices list                    phones that may approve changes on this server
  devices accept KEY --name NAME  accept a phone, once its key's short name matches
  devices remove KEY              stop trusting a phone, by its key or its short name
  approve ID [--plan HASH]        read a waiting operation and approve it here, on the server
  policy check                    look for mistakes in this server's rules

AIRLOCK_CONFIG and AIRLOCK_STATE name other folders than /etc/airlock and /var/lib/airlock.
Exit codes: 0 fine, 1 it didn't work, 2 the command isn't one of these.`;

/** Something the person can mend, said without a stack trace. */
class Problem extends Error {
	code: number;
	constructor(message: string, code = 1) {
		super(message);
		this.code = code;
	}
}
const wrong = (message: string) => new Problem(`${message}\nSee: airlock --help`, 2);

const at = folders();
const me = process.getuid?.() ?? 0;
const say = (...lines: string[]) => console.log(lines.join("\n"));
/** For the system's log. One event is one line, whatever is in it. */
const log = (line: string) => console.log(plain(line));

/** With the usual folders, the owner's commands need root. In folders for trying it out they don't. */
function needOwner() {
	const trying = process.env.AIRLOCK_CONFIG && process.env.AIRLOCK_STATE;
	if (me !== 0 && !trying) throw new Problem("Run this as root, for example with sudo");
}

/** Makes the folders. The connector's own belongs to whoever the installer made it for. */
async function makeFolders() {
	await mkdir(at.config, { recursive: true, mode: 0o755 });
	await mkdir(at.state, { recursive: true, mode: 0o755 });
	await mkdir(at.connector, { recursive: true, mode: 0o700 });
	await mkdir(at.local, { recursive: true, mode: 0o755 });
	await mkdir(at.helper, { recursive: true, mode: 0o700 });
}

async function enrollCommand([url, code]: string[], replace: boolean) {
	if (!url || !code) throw wrong("Give the address and the code that the app shows");
	needOwner();
	await makeFolders();
	const { serverName, workspaceKeyId } = await enroll({
		service: url,
		code,
		hostname: hostname(),
		at,
		replace,
	});
	if (!existsSync(at.policyFile)) {
		// No rules of its own means the defaults: looking runs, changes wait for a person.
		await writeWhole(at.policyFile, '{\n\t"version": 1,\n\t"rules": []\n}\n', 0o644);
	}
	say(
		`Connected as "${plain(serverName)}".`,
		`The workspace's key is ${grouped(workspaceKeyId)}. From now on only messages signed with it count.`,
		"",
		"Agents can't get into anything yet. Let them into what they need:",
		"  airlock folders add /srv/shop",
		"  airlock databases add shop",
		"  airlock docker on",
		`This server's own rules are in ${at.policyFile}. Nothing from the network can change them.`,
		"Then start it: systemctl enable --now airlock-helper airlock",
	);
}

const untilStopped = () =>
	new Promise<void>((resolve) => {
		process.once("SIGTERM", resolve);
		process.once("SIGINT", resolve);
	});

async function run(inProcess: boolean) {
	if (!inProcess) {
		if (me === 0) {
			throw new Problem(
				"The connector must not run as root. Let the system start it, or add --in-process to try it out",
			);
		}
		const connector = await startConnector({ folders: at, helper: helperClient(at.socket), log });
		await untilStopped();
		return connector.stop();
	}
	say(
		"Everything in one process: for tests only. Nothing separates the connector from root's work.",
	);
	const { folders: open } = await readSettings(at.config);
	const helper = await serveHelper(
		{
			at,
			trust: me,
			// Whoever tries this out owns the folders it may change, and what is above them isn't checked.
			executors: { ...executors, ...fileExecutors({ uids: [0, me], from: open[0] ?? "/" }) },
		} satisfies HelperOptions,
		log,
	);
	try {
		const connector = await startConnector({
			folders: at,
			helper: helperClient(at.socket),
			trust: me,
			log,
		});
		await untilStopped();
		await connector.stop();
	} finally {
		helper.close();
	}
}

async function helper() {
	if (me !== 0) throw new Problem("The helper needs root. Let the system start it");
	const server = await serveHelper({ at, executors }, log);
	log(`${product.name} helper ${VERSION} listens on ${at.socket}`);
	await untilStopped();
	// What is running is finished first. The system gives it time before it stops it by force.
	await new Promise((resolve) => server.close(resolve));
}

/** Whether something listens there. A crash leaves the file behind, so that alone says nothing. */
const answers = (path: string) =>
	new Promise<string>((resolve) => {
		const probe = connect(path, () => {
			probe.destroy();
			resolve("running");
		});
		probe.on("error", (error: NodeJS.ErrnoException) =>
			resolve(error.code === "EACCES" ? "unknown, ask as root" : "not running"),
		);
	});

async function status() {
	const settings = await readSettings(at.config);
	const { policy, problem } = await readPolicy(at.config);
	const connector = await answers(join(settings.stateFolder, "lock.sock"));
	const helper = await answers(at.socket);
	say(
		`Service:   ${plain(settings.service)}`,
		`Server:    ${plain(settings.serverId)}`,
		`State:     ${isPaused(at) ? "PAUSED. Nothing runs until: airlock resume" : "not paused"}`,
		`Connector: ${connector}`,
		`Helper:    ${helper}`,
		problem
			? `Rules:     nothing is allowed, because ${plain(problem)}`
			: `Rules:     ${policy.rules.length} of this server's own (${(await policyHash(policy)).slice(0, 12)})`,
		`Folders:   ${settings.folders.map(plain).join(", ") || "none"}`,
		`Databases: ${Object.keys(settings.databases).map(plain).join(", ") || "none"}`,
		`Docker:    ${settings.dockerSocket ? plain(settings.dockerSocket) : "off"}`,
		`Phones:    ${settings.devices.map(({ name }) => plain(name)).join(", ") || "none"}`,
	);
	const problems = await databaseProblems(settings.databases);
	if (problems.length)
		say("To mend in the databases:", ...problems.map((line) => `  ${plain(line)}`));
	const waiting: string[] = [];
	for (const file of await readdir(join(settings.stateFolder, "journal")).catch(() => [])) {
		if (!file.endsWith(".json")) continue;
		const entry = await readEntry(join(settings.stateFolder, "journal"), file.slice(0, -5));
		if (entry?.state === "waiting" && entry.plan) {
			const { summary, decision } = entry.plan;
			const how = decision.critical ? "needs airlock approve" : "a phone is enough";
			waiting.push(`  ${plain(entry.operationId)}  ${plain(summary)} (${how})`);
		}
	}
	if (waiting.length) say("Waiting for a person:", ...waiting);
}

/** What agents may be let into at all. The folder has to be one that the file operations accept. */
async function foldersCommand([action, given]: string[]) {
	const listing = action === "list";
	if (!listing && ((action !== "add" && action !== "remove") || !given)) {
		throw wrong("Use: folders list, folders add PATH, or folders remove PATH");
	}
	const settings = await readSettings(at.config);
	if (listing || !given) {
		return say(...(settings.folders.length ? settings.folders.map(plain) : ["None yet."]));
	}
	needOwner();
	const path = normalizePath(given.length > 1 ? given.replace(/\/+$/, "") : given);
	if (!path) throw new Problem('Give the full path, without "..", "." or hidden characters');
	const others = settings.folders.filter((folder) => folder !== path);
	if (action === "remove") {
		if (others.length === settings.folders.length)
			throw new Problem("That folder isn't on the list");
		await writeSettings(at, { ...settings, folders: others });
		return say(`Removed. Agents can't get into ${plain(path)} from now on.`);
	}
	if (others.length < settings.folders.length)
		throw new Problem("That folder is on the list already");
	if (path === "/") throw new Problem("That is the whole server. Name the folders agents need");
	if (PROTECTED_PATHS.some((pattern) => matchesPath(pattern, path))) {
		throw new Problem(`${plain(path)} is protected. No rule and no approval opens it`);
	}
	// In folders for trying it out, the person who tries it counts as the owner.
	const trying = Boolean(process.env.AIRLOCK_CONFIG && process.env.AIRLOCK_STATE);
	const look = fileExecutors(trying ? { uids: [0, me], from: path } : undefined)["file.list"];
	try {
		await look(
			{ kind: "file.list", path },
			{
				operationId: "check",
				settings: { ...settings, folders: [path] },
				restorePoints: restorePointsIn(at.helper),
				signal: AbortSignal.timeout(10_000),
			},
		);
	} catch (error) {
		if (!(error instanceof Refusal)) throw error;
		throw new Problem(
			`${error.message}\nThe folder wasn't added. docs/files.md in the source says what is needed.`,
		);
	}
	await writeSettings(at, { ...settings, folders: [...others, path] });
	say(
		`Added. Agents can read what is in ${plain(path)}, and ask to change it.`,
		"Hiding passwords in files is best effort. To keep a file out altogether, add a rule to",
		`${at.policyFile}: { "id": "no-env", "outcome": "never", "paths": [${JSON.stringify(plain(`${path}/.env`))}] }`,
	);
}

async function databasesCommand([action, name]: string[]) {
	const listing = action === "list";
	if (!listing && ((action !== "add" && action !== "remove") || !name)) {
		throw wrong("Use: databases list, databases add NAME, or databases remove NAME");
	}
	const settings = await readSettings(at.config);
	if (listing || !name) {
		const names = Object.keys(settings.databases);
		return say(...(names.length ? names.map(plain) : ["None yet."]));
	}
	needOwner();
	if (action === "remove") return removeDatabase(name, { at, settings, say });
	const { ask, close } = asker();
	try {
		await addDatabase(name, { at, settings, say, ask });
	} finally {
		close();
	}
}

async function dockerCommand([action, socket = "/var/run/docker.sock"]: string[]) {
	if (action !== "on" && action !== "off") throw wrong("Use: docker on, or docker off");
	needOwner();
	const settings = await readSettings(at.config);
	if (action === "on") return dockerOn(socket, { at, settings, say });
	return dockerOff({ at, settings, say });
}

async function pause(on: boolean) {
	needOwner();
	if (on) {
		await writeWhole(at.pausedFile, "", 0o644);
		say("Paused. Nothing new starts. A change that is already running is finished first.");
	} else {
		await unlink(at.pausedFile).catch((error: NodeJS.ErrnoException) => {
			if (error.code !== "ENOENT") throw error;
		});
		say("Going on. Rules and approvals work as before.");
	}
}

/** Goes on only if a person types `word`. Scripts have to say so with a flag instead. */
async function confirm(question: string, word: string, flag: string) {
	if (!process.stdin.isTTY) {
		throw new Problem(`Nobody is here to answer. Read this first, then add ${flag}`);
	}
	const ask = createInterface({ input: process.stdin, output: process.stdout });
	const answer = await ask.question(`\n${question}`);
	ask.close();
	if (answer.trim().toLowerCase() !== word) throw new Problem("Nothing was changed");
}

async function devices([action, given]: string[], name: string | undefined, yes: boolean) {
	const listing = action === "list";
	if (!listing && ((action !== "accept" && action !== "remove") || !given)) {
		throw wrong("Use: devices list, devices accept KEY --name NAME, or devices remove KEY");
	}
	const settings = await readSettings(at.config);
	if (listing || !given) {
		for (const { key, name } of settings.devices) say(`${grouped(key)}  ${plain(name)}`);
		if (!settings.devices.length) say("No phone can approve anything on this server yet.");
		return;
	}
	needOwner();
	if (action === "accept") {
		if (!name?.trim() || name.length > 60) throw wrong("Give the phone a name with --name");
		if (!(await importPublic(given).catch(() => null))) {
			throw new Problem("That isn't a phone's key. Copy the whole key that the app shows");
		}
		const key = await keyId(given);
		if (settings.devices.some((device) => device.key === key)) {
			throw new Problem("This server already accepts that phone");
		}
		const device = { key, publicKey: given, name: name.trim() };
		say(`"${plain(device.name)}" has the key ${grouped(key)}`);
		// The key came through the website, so only the phone itself can say that it's the right one.
		if (!yes) await confirm("Does the phone itself show the same? Type yes: ", "yes", "--yes");
		await writeSettings(at, { ...settings, devices: [...settings.devices, device] });
		return say("Accepted. It can approve changes on this server from now on.");
	}
	const short = given.replaceAll(/\s/g, "");
	const kept = settings.devices.filter(
		({ key, publicKey }) => key !== short && publicKey !== given,
	);
	if (kept.length === settings.devices.length) throw new Problem("No accepted phone has that key");
	await writeSettings(at, { ...settings, devices: kept });
	say("Removed. Its approvals don't count from now on.");
}

/**
 * Shows the plan the connector wrote down and approves its hash. The hash is worked out from what is shown,
 * and the root helper compares it with the plan it made, so a false one gets nothing done.
 */
async function approve([operationId]: string[], expected: string | undefined) {
	if (!operationId) throw wrong("Give the operation's id, as the app or airlock status shows it");
	needOwner();
	const settings = await readSettings(at.config);
	const entry = await readEntry(join(settings.stateFolder, "journal"), operationId);
	if (entry?.state !== "waiting" || !entry.plan) {
		throw new Problem("No operation with that id is waiting on this server");
	}
	const plan = planSchema.parse(entry.plan);
	if (plan.operationId !== operationId || plan.serverId !== settings.serverId) {
		throw new Problem(
			"What is written down for that id is for something else. Nothing was approved",
		);
	}
	const planHash = await hashOf(plan as unknown as Json);
	say(...planLines(plan), "", `Plan ${planHash}`);
	if (expected !== undefined) {
		if (expected !== planHash)
			throw new Problem("The plan isn't the one you named. Nothing was approved");
	} else {
		await confirm("Type approve to let it happen: ", "approve", "--plan and the hash");
	}
	await approveLocally(at, { operationId, planHash, now: Date.now() });
	say("Approved for five minutes. The connector starts it within a second or two.");
}

async function policyCheck() {
	const { policy, problem } = await readPolicy(at.config);
	if (problem) throw new Problem(`${problem}\nUntil that is mended, nothing at all is allowed.`);
	const found = await lstat(at.policyFile);
	const problems = policyProblems(policy);
	if (found.uid !== 0 && !process.env.AIRLOCK_CONFIG) {
		problems.push(`${at.policyFile} doesn't belong to root`);
	}
	if (found.mode & 0o022) problems.push(`Others than its owner can write to ${at.policyFile}`);
	if (problems.length) throw new Problem(problems.map(plain).join("\n"));
	say(`${policy.rules.length} rules, and nothing wrong with them.`);
}

async function main() {
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse();
	} catch (error) {
		throw wrong((error as Error).message);
	}
	const { values, positionals } = parsed;
	const [command, ...rest] = positionals;
	if (values.version) return say(VERSION);
	if (values.help || command === "help") return say(HELP);
	if (command === "enroll") return enrollCommand(rest, values.replace ?? false);
	if (command === "run") return run(values["in-process"] ?? false);
	if (command === "helper") return helper();
	if (command === "status") return status();
	if (command === "pause" || command === "resume") return pause(command === "pause");
	if (command === "folders") return foldersCommand(rest);
	if (command === "databases") return databasesCommand(rest);
	if (command === "docker") return dockerCommand(rest);
	if (command === "devices") return devices(rest, values.name, values.yes ?? false);
	if (command === "approve") return approve(rest, values.plan);
	if (command === "policy" && rest[0] === "check") return policyCheck();
	throw wrong(command ? `There is no command "${plain(command)}"` : "Say what to do");
}

const parse = () =>
	parseArgs({
		allowPositionals: true,
		options: {
			help: { type: "boolean", short: "h" },
			version: { type: "boolean" },
			replace: { type: "boolean" },
			"in-process": { type: "boolean" },
			name: { type: "string" },
			plan: { type: "string" },
			yes: { type: "boolean" },
		},
	});

try {
	await main();
	process.exit(0);
} catch (error) {
	const message = error instanceof Error ? error.message : "It didn't work";
	console.error(message.split("\n").map(plain).join("\n"));
	process.exit(error instanceof Problem ? error.code : 1);
}
