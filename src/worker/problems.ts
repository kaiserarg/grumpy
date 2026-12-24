import type { ProblemInput } from "../shared/problems";
import { hashToken } from "./crypto";
import { background } from "./email";

/** Reports come from anyone, so this many different ones are kept and no more. */
const MOST = 500;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Takes out what could sign someone in or say who they are: emails, ids, tokens and keys. It goes
 * word by word, because anyone may send the text, and cleverer patterns take forever on a bad one.
 */
export const scrub = (text: string) =>
	text
		.replace(/[^\s"'<>()/=,;]+/g, (word) => (/@[^@]*\.\w/.test(word) ? "[email]" : word))
		.replace(/[\w-]+/g, (word) => {
			if (UUID.test(word) || /^[0-9a-f]{16,}$/i.test(word)) return "[id]";
			return word.length >= 32 && /\d/.test(word) ? "[secret]" : word;
		});

/** An address without what comes after "?" and with "[token]" for the secret in a link. */
const scrubPlace = (place: string) =>
	scrub(
		(place.split(/[?#]/)[0] ?? "")
			.slice(0, 500)
			.replace(/\/(join|reset|confirm)\/[^/]+/, "/$1/[token]"),
	);

/** Stores a problem, or counts one more of it. */
export async function storeProblem(
	db: D1Database,
	source: "browser" | "server",
	problem: ProblemInput,
) {
	const place = scrubPlace(problem.place).slice(0, 200);
	const message = scrub(problem.message.slice(0, 2000)).slice(0, 500) || "No message";
	const stack = scrub(problem.stack.slice(0, 20_000)).slice(0, 4000);
	const now = Date.now();
	await db
		.prepare(
			`INSERT INTO problems (id, source, place, message, stack, first_at, last_at)
			 SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?6
			 WHERE ?2 = 'server' OR EXISTS (SELECT 1 FROM problems WHERE id = ?1)
			    OR (SELECT count(*) FROM problems WHERE source = 'browser') < ${MOST}
			 ON CONFLICT (id) DO UPDATE SET
				count = count + 1, last_at = ?6, stack = excluded.stack, fixed_at = NULL`,
		)
		.bind(await hashToken(`${source}\n${place}\n${message}`), source, place, message, stack, now)
		.run();
}

/** Logs an error of our own and keeps it for the business owner's page. `place` is a route or a job. */
export function reportError(db: D1Database, place: string, error: Error) {
	const { message, stack } = error;
	const { code } = error as { code?: unknown };
	console.error(JSON.stringify({ message, code, place, stack }));
	background(
		storeProblem(db, "server", {
			place,
			message: `${error.name}: ${error.message}`,
			stack: error.stack ?? "",
		}),
	);
}
