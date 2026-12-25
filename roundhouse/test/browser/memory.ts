// A small project with a past, for the board and the Memory page: branches, a merge, a revert, and what agents learned on the way.
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { type By, type Crosstie, open, type Piece, type RememberInput } from "crosstie";
import { Git } from "../../../crosstie/src/git.ts";
import { Ledger } from "../../../crosstie/src/ledger.ts";

const server = (port: number, extra = "") => `import { book } from "./book.ts";

export const port = ${port};

export function start(handlers: Map<string, typeof book>) {
	handlers.set("POST /bookings", book);
	return handlers;
}
${extra}`;
const book = (hold: number, check = "") => `import { price } from "../price/price.ts";
import { save } from "../store/db.ts";

/** Seats are held this many minutes while someone pays. */
export const holdMinutes = ${hold};

export function book(crossing: string, seats: number) {
${check}	const total = price(crossing, seats);
	return save({ crossing, seats, total, until: Date.now() + holdMinutes * 60_000 });
}
`;
const price = (body: string) => `const perSeat = 1450;

/** In cents, so nothing is ever rounded twice. */
export function price(crossing: string, seats: number) {
${body}
}
`;
const db = (journal: string) => `import { DatabaseSync } from "node:sqlite";

export function openDb(path: string) {
	const db = new DatabaseSync(path);
	db.exec("PRAGMA journal_mode = ${journal}");
	return db;
}

export function save(row: Record<string, unknown>) {
	return { id: crypto.randomUUID(), ...row };
}
`;
const search = (limit: number) => `/** Crossings on a day, the next one first. */
export function search(day: string, limit = ${limit}) {
	return crossings.filter((one) => one.day === day).slice(0, limit);
}
export const crossings: { day: string; at: string }[] = [];
`;

const exported = `import { crossings } from "./search.ts";

const quoted = (text: string) => (/[",\\r\\n]/.test(text) ? \`"\${text.replaceAll('"', '""')}"\` : text);

/** One line for each crossing, as spreadsheets read it. */
export function toCsv(rows = crossings): string {
	return ["day,at", ...rows.map((row) => [row.day, row.at].map(quoted).join(","))].join("\\r\\n");
}
`;
const exportTest = `import assert from "node:assert/strict";
import { test } from "node:test";
import { toCsv } from "../src/search/export.ts";

test("a comma stays inside its field", () => {
	assert.equal(toCsv([{ day: "2026-05-01", at: "9,30" }]), 'day,at\\r\\n2026-05-01,"9,30"');
});
`;
const upload = `/** Sends again what was cut off, a little later each time. */
export async function upload(send: () => Promise<Response>, tries = 4): Promise<Response> {
	for (let n = 1; ; n++) {
		const answer = await send().catch((error) => {
			if (n === tries) throw error;
			return null;
		});
		if (answer && (answer.status < 500 || n === tries)) return answer;
		await new Promise((go) => setTimeout(go, 250 * 2 ** n));
	}
}
`;

/** Where it is, and the commits that tasks on the board are about, by their first line. */
export type Sample = { path: string; commits: Record<string, { sha: string; at: string }> };

/** Made in a process of its own, because it turns the clock back. Takes seconds, so once is enough for all hubs. */
export async function makeSample(): Promise<Sample> {
	const path = join(mkdtempSync(join(tmpdir(), "roundhouse-sample-")), "timetable");
	mkdirSync(path);
	const { stdout } = await promisify(execFile)(process.execPath, [import.meta.filename, path]);
	return { path, commits: JSON.parse(stdout) };
}
/** A copied folder shares the memory of the first. This gives the copy one of its own, with the same in it. */
export async function ownMemory(sample: Sample, copy: string): Promise<Piece[]> {
	const at = async <T>(path: string, work: (ledger: Ledger) => Promise<T> | T): Promise<T> => {
		const git = await Git.open(path);
		const ledger = await Ledger.open(git);
		try {
			return await work(ledger);
		} finally {
			ledger.close();
			git.close();
		}
	};
	const lines = await at(sample.path, (ledger) => ledger.lines());
	rmSync(join(copy, ".git", "crosstie", "id"));
	await at(copy, (ledger) =>
		ledger.import(lines.map((line) => JSON.stringify({ ...JSON.parse(line), repo: undefined }))),
	);
	return lines.map((line) => JSON.parse(line)).filter((event) => event.t === "piece");
}
if (process.argv[1] === import.meta.filename) await make(process.argv[2]!);

async function make(root: string): Promise<void> {
	let clock = Date.now() - 74 * 3_600_000;
	const git = (...args: string[]) =>
		execFileSync("git", ["-c", "user.name=Sam", "-c", "user.email=sam@example.com", ...args], {
			cwd: root,
			encoding: "utf8",
			stdio: "pipe",
			env: {
				...process.env,
				GIT_AUTHOR_DATE: new Date(clock).toISOString(),
				GIT_COMMITTER_DATE: new Date(clock).toISOString(),
			},
		}).trim();
	const later = (hours: number) => {
		clock += hours * 3_600_000;
	};
	const commits: Sample["commits"] = {};
	const note = (subject: string) => {
		const sha = git("rev-parse", "HEAD");
		commits[subject] = { sha, at: new Date(clock).toISOString() };
		return sha;
	};
	const commit = (subject: string, files: Record<string, string>) => {
		later(5);
		for (const [path, text] of Object.entries(files)) {
			mkdirSync(dirname(join(root, path)), { recursive: true });
			writeFileSync(join(root, path), text);
		}
		git("add", "-A");
		git("commit", "-qm", subject);
		return note(subject);
	};
	const agent = (n: number, run: string, task: string): By => ({
		agent: `Agent ${n}`,
		model: n === 1 ? "Claude Opus 5.6" : "Qwen3 1.7B",
		run,
		task,
		trust: "agent",
	});
	const you: By = { agent: "You", trust: "person" };

	git("init", "-q", "-b", "main");
	// Pieces say when they were learned, so they have to be learned back then.
	Date.now = () => clock;
	let memory: Crosstie | undefined;
	try {
		commit("Start the ferry booking service", {
			"README.md": "# Ferry\n\nBook a seat on the ferry.\n",
			"src/server/server.ts": server(8787),
			"src/booking/book.ts": book(10),
			"src/price/price.ts": price("\treturn seats * perSeat;"),
			"src/store/db.ts": db("DELETE"),
			"package.json": '{\n\t"name": "ferry",\n\t"type": "module",\n\t"engines": { "node": ">=22" }\n}\n',
		});
		const opened = await open(root);
		memory = opened;
		const learn = async (input: RememberInput) => {
			later(0.1);
			return (await opened.remember(input)).piece.id;
		};
		const first = agent(1, "run-7f3a10", "1");
		const second = agent(2, "run-91bc42", "3");

		const cents = await learn({
			kind: "decision",
			claim: "Prices are whole cents everywhere, never floating point euros.",
			why: "Two seats at 14.50 came out as 28.999999 in the first version of the receipt.",
			ties: ["src/price/price.ts#price"],
			by: you,
		});
		await learn({
			kind: "fact",
			claim: "The booking service listens on port 8787.",
			slot: "server.port",
			value: "8787",
			ties: ["src/server/server.ts#port"],
			by: first,
		});
		await learn({
			kind: "howto",
			claim: "Node runs the TypeScript files directly, so there is no build step.",
			ties: ["package.json"],
			by: first,
		});
		const hold = await learn({
			kind: "fact",
			claim: "A seat is held for 10 minutes while someone pays.",
			ties: ["src/booking/book.ts#holdMinutes"],
			proof: "grep -q 'holdMinutes = 10' src/booking/book.ts",
			by: first,
		});
		await learn({
			kind: "rule",
			claim: "The payment page must finish within the 10 minutes that a seat is held.",
			from: [hold],
			by: you,
		});
		commit("Lock the database less", { "src/store/db.ts": db("WAL") });
		const wal = await learn({
			kind: "decision",
			claim: "The database uses write-ahead logging, so readers never wait for a booking.",
			ties: ["src/store/db.ts#openDb"],
			by: first,
		});
		const readers = await learn({
			kind: "fact",
			claim: "Search may read the database while a booking is being written.",
			from: [wal],
			by: second,
		});
		await learn({
			kind: "failed",
			claim: "Opening one database connection per request made bookings four times slower.",
			why: "Measured with 200 requests at once. One shared connection stayed under 3 ms.",
			ties: ["src/store/db.ts"],
			by: second,
		});

		git("switch", "-qc", "search");
		commit("Search crossings by day", { "src/search/search.ts": search(20) });
		const limit = await learn({
			kind: "fact",
			claim: "Search gives at most 20 crossings.",
			ties: ["src/search/search.ts#search"],
			by: second,
		});
		await learn({
			kind: "fact",
			claim: "The day view fits on one screen, because search never gives more than 20 rows.",
			from: [limit, readers],
			by: second,
		});
		commit("Write down how days are written", {
			"docs/dates.md": "# Dates\n\nAlways YYYY-MM-DD, in local time.\n",
		});
		await learn({
			kind: "rule",
			claim: "Days are written as YYYY-MM-DD in the ferry's own time zone.",
			ties: ["docs/dates.md"],
			by: you,
		});

		git("switch", "-q", "main");
		commit("Refuse a booking without seats", {
			"src/booking/book.ts": book(10, '\tif (seats < 1) throw new Error("Choose at least one seat.");\n'),
		});
		await learn({
			kind: "fact",
			claim: "Booking zero seats is refused with a message for the person.",
			ties: ["src/booking/book.ts#book"],
			by: first,
		});
		later(4);
		git("merge", "-q", "--no-ff", "-m", "Merge search", "search");
		const discount = commit("Give groups of ten a discount", {
			"src/price/price.ts": price(
				"\tconst total = seats * perSeat;\n\treturn seats >= 10 ? Math.round(total * 0.9) : total;",
			),
		});
		await opened.confirm(cents, first);
		const group = await learn({
			kind: "fact",
			claim: "Groups of ten or more pay 90 percent.",
			ties: ["src/price/price.ts#price"],
			by: first,
		});
		await learn({
			kind: "fact",
			claim: "A school class of 25 pays 326.25 euros.",
			from: [group, cents],
			by: second,
		});
		commit("Move to port 9000", { "src/server/server.ts": server(9000) });
		const moved = await learn({
			kind: "fact",
			claim: "The booking service listens on port 9000.",
			slot: "server.port",
			value: "9000",
			ties: ["src/server/server.ts#port"],
			by: second,
		});
		await learn({
			kind: "howto",
			claim: "The proxy on the test machine forwards /api to port 9000.",
			from: [moved],
			by: second,
		});
		const wrong = await learn({
			kind: "fact",
			claim: "Bookings are kept for 30 days and then deleted.",
			ties: ["src/store/db.ts#save"],
			by: second,
		});
		later(3);
		git("revert", "--no-edit", discount);
		await opened.refute(wrong, "Nothing deletes bookings. The 30 days are in the receipts, not here.", you);
		commit("Hold seats for 15 minutes", {
			"src/booking/book.ts": book(15, '\tif (seats < 1) throw new Error("Choose at least one seat.");\n'),
		});
		commit("Say hello on the front page", {
			"src/server/server.ts": server(9000, '\nexport const greeting = "Where to?";\n'),
		});
		await learn({
			kind: "question",
			claim: "Should the greeting on the front page follow the browser's language?",
			ties: ["src/server/server.ts#greeting"],
			by: first,
		});

		// What agents have ready for a person to look at.
		clock = Date.now() - 50 * 60_000 - 5 * 3_600_000;
		git("switch", "-qc", "task/4-export-the-timetable-as-csv");
		commit("Export the timetable as CSV", {
			"src/search/export.ts": exported,
			"test/export.test.ts": exportTest,
		});
		git("switch", "-qc", "task/5-retry-uploads-that-were-cut-off", "main");
		commit("Retry uploads that were cut off", { "src/store/upload.ts": upload });
		git("switch", "-q", "main");
	} finally {
		memory?.close();
	}
	process.stdout.write(JSON.stringify(commits));
}
