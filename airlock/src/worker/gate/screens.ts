import { background } from "../email";
import { gateOf } from "./stub";

/**
 * Closes a person's live connections, for when a session of theirs ends. Screens that are still signed in
 * connect again by themselves. Doesn't hold up the answer: a connection ends within an hour anyway.
 */
export const closeScreens = (db: D1Database, personId: string) =>
	background(
		(async () => {
			const { results } = await db
				.prepare("SELECT workspace_id AS id FROM members WHERE user_id = ?")
				.bind(personId)
				.all<{ id: string }>();
			await Promise.all(results.map(({ id }) => gateOf(id).dropPerson(personId)));
		})(),
	);
