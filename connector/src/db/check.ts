import type { Settings } from "../executor.ts";
import { withClient } from "./connect.ts";
import { checkReadingRole } from "./read.ts";

/** Tries both roles of every database, and says in words for the owner what is wrong. Changes nothing. */
export async function databaseProblems(databases: Settings["databases"]): Promise<string[]> {
	const found = await Promise.all(
		Object.entries(databases).map(async ([name, { readUrl, writeUrl }]) => [
			...(await reading(name, readUrl)),
			...(await writing(name, writeUrl)),
		]),
	);
	return found.flat();
}

async function reading(name: string, url: string) {
	try {
		const problems = await checkReadingRole(url);
		return problems.length
			? [
					`${name}: readUrl's role can do more than read, so reads are refused. It ${problems.join("; it ")}`,
				]
			: [];
	} catch (error) {
		return [`${name}: readUrl doesn't work. ${why(error)}`];
	}
}

async function writing(name: string, url: string) {
	try {
		await withClient(url, { seconds: 10 }, (client) => client.query("SELECT 1"));
		return [];
	} catch (error) {
		return [`${name}: writeUrl doesn't work. ${why(error)}`];
	}
}

/** Never repeats the address, because the password is in it. */
function why(error: unknown) {
	const message = error instanceof Error ? error.message : "";
	if (message.includes("(28P01)")) return "The database didn't accept the name or password";
	if (message.includes("(3D000)")) return "There is no database with that name";
	return /^(Couldn't connect|Stopped)/.test(message)
		? message
		: "It isn't an address such as postgres://name:password@127.0.0.1/shop";
}
