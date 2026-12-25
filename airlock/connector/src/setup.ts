import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { databaseProblems } from "./db/check.ts";
import { dockerAt } from "./docker.ts";
import { writeSettings } from "./enroll.ts";
import type { Settings } from "./executor.ts";
import type { Folders } from "./local.ts";
import { plain } from "./show.ts";

/**
 * `airlock databases` and `airlock docker`: what an owner would otherwise write into connector.json by
 * hand. Everything is tried before it is saved. Nothing here ever prints a password.
 */
type Say = (...lines: string[]) => void;
type Ask = (question: string, options?: { usual?: string; hidden?: boolean }) => Promise<string>;

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export async function addDatabase(
	name: string,
	{ at, settings, say, ask }: { at: Folders; settings: Settings; say: Say; ask: Ask },
) {
	if (!NAME.test(name)) {
		throw new Error("Agents use this name. Take small letters, digits, - and _, such as shop");
	}
	if (Object.hasOwn(settings.databases, name)) {
		throw new Error(
			`There is a database called ${name} already. First: airlock databases remove ${name}`,
		);
	}
	say(
		"Only Postgres, with two roles: one that can only read, and one for changes.",
		"The README has the SQL that makes them. Passwords stay on this server.",
		"",
	);
	const place = await ask("Where is it?", { usual: `127.0.0.1:5432/${name}` });
	const readUrl = addressOf(
		place,
		await ask("The role that reads", { usual: "airlock_read" }),
		await ask("Its password", { hidden: true }),
	);
	const writeUrl = addressOf(
		place,
		await ask("The role that changes", { usual: "airlock_write" }),
		await ask("Its password", { hidden: true }),
	);
	const added = { [name]: { readUrl, writeUrl } };
	const problems = await databaseProblems(added);
	if (problems.length) {
		throw new Error(["This doesn't work yet, so nothing was saved.", ...problems].join("\n"));
	}
	await writeSettings(at, { ...settings, databases: { ...settings.databases, ...added } });
	say(
		"",
		`Added. Both roles work. Agents can read what ${name} lets the reading role read,`,
		"and ask for changes, which wait for a person unless a rule says otherwise.",
	);
}

/** Builds the address, so that nobody has to know which characters of a password need a % code. */
export function addressOf(place: string, role: string, password: string) {
	const wrong = "Give the place as host:port/database, such as 127.0.0.1:5432/shop";
	const plainPlace = place.replace(/^postgres(?:ql)?:\/\//, "");
	if (plainPlace.includes("@")) throw new Error(`${wrong}. The role and password come next`);
	let url: URL;
	try {
		url = new URL(`postgres://${plainPlace}`);
	} catch {
		throw new Error(wrong);
	}
	if (!url.hostname || url.pathname.length < 2) throw new Error(wrong);
	if (!role || !password) throw new Error("A role needs a name and a password");
	return `postgres://${encodeURIComponent(role)}:${encodeURIComponent(password)}@${url.host}${url.pathname}${url.search}`;
}

export async function removeDatabase(
	name: string,
	{ at, settings, say }: { at: Folders; settings: Settings; say: Say },
) {
	if (!Object.hasOwn(settings.databases, name))
		throw new Error("There is no database with that name");
	const { [name]: _, ...databases } = settings.databases;
	await writeSettings(at, { ...settings, databases });
	say(
		`Removed. Agents can't use ${plain(name)} from now on. Its roles still exist in the database.`,
	);
}

export async function dockerOn(
	socket: string,
	{ at, settings, say }: { at: Folders; settings: Settings; say: Say },
) {
	if (!socket.startsWith("/")) throw new Error("Give the full path of Docker's socket");
	const containers = await dockerAt(socket, AbortSignal.timeout(10_000)).list();
	await writeSettings(at, { ...settings, dockerSocket: socket });
	say(
		`On. Agents can look at all ${containers.length} containers and their logs, and ask to start, stop or restart one.`,
		"They get the names of environment variables, never the values. Hiding secrets in logs is best effort.",
		`To keep one out, add a rule to ${at.policyFile}:`,
		'{ "id": "no-db", "outcome": "never", "containers": ["NAME"] }',
	);
}

export async function dockerOff({
	at,
	settings,
	say,
}: {
	at: Folders;
	settings: Settings;
	say: Say;
}) {
	await writeSettings(at, { ...settings, dockerSocket: null });
	say("Off. Agents can't see or touch containers from now on.");
}

/** Asks one thing after the other, from a person or from a file. Passwords aren't shown while typing. */
export function asker(): { ask: Ask; close: () => void } {
	const { stdin, stdout } = process;
	const person = stdin.isTTY === true;
	let silent = false;
	const echo = new Writable({
		write: (chunk, _encoding, done) => {
			if (!silent) stdout.write(chunk);
			done();
		},
	});
	// Without a history, because the arrow up would show the password at the next question.
	const input = createInterface({
		input: stdin,
		historySize: 0,
		...(person && { output: echo, terminal: true }),
	});
	const lines = input[Symbol.asyncIterator]();
	// Ctrl+C at a question means no.
	input.on("SIGINT", () => {
		stdout.write("\n");
		process.exit(1);
	});
	const ask: Ask = async (question, { usual, hidden = false } = {}) => {
		const shown = `${question}${usual ? ` [${usual}]` : ""}: `;
		// The line editor writes the question again when something is deleted, so it has to know it.
		if (person && !hidden) {
			input.setPrompt(shown);
			input.prompt();
		} else if (person) stdout.write(shown);
		silent = hidden;
		const { value, done } = await lines.next();
		silent = false;
		if (person && hidden) stdout.write("\n");
		if (done) throw new Error("Nobody answered, so nothing was saved");
		return (hidden ? value : value.trim()) || usual || "";
	};
	return { ask, close: () => input.close() };
}
