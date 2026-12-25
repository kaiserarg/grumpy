// What waits for a person, over all projects.
import type { Hub } from "../hub.ts";
import { stoppedByPerson, waitsForPerson } from "./store.ts";

export type Need = {
	task: number;
	number: number;
	title: string;
	project: string;
	projectName: string;
	/** A command to allow, a question or a breakdown, or finished work to look at. */
	why: "yes" | "stuck" | "look";
	stuck: string | null;
	/** Changes when the same task needs something new. */
	key: string;
	since: string;
};

export function needs(hub: Hub): Need[] {
	return hub.db
		.all<
			Omit<Need, "why" | "key"> & { approval: string | null; asked: string | null; landing: number | null }
		>(
			`SELECT t.id AS task, t.number, t.title, t.project, p.name AS projectName, t.stuck, t.updated_at AS since,
				(SELECT max(l.id) FROM landings l WHERE l.task = t.id) AS landing,
				a.id AS approval, a.at AS asked
			FROM tasks t JOIN projects p ON p.id = t.project
			LEFT JOIN approvals a ON a.rowid = (SELECT max(a2.rowid) FROM approvals a2 JOIN runs r ON r.id = a2.run
				WHERE r.task = t.id AND r.ended_at IS NULL AND a2.state = 'waiting')
			WHERE ${waitsForPerson} ORDER BY p.created_at, p.id, t.number`,
		)
		.map(({ approval, asked, landing, ...row }) => {
			if (approval) return { ...row, why: "yes", key: `yes ${approval}`, since: asked ?? row.since };
			if (row.stuck) return { ...row, why: "stuck", key: `stuck ${landing} ${row.stuck}` };
			return { ...row, why: "look", key: `look ${landing}` };
		});
}

/** A person stopped it, so they know. */
export const known = (need: Need) => need.why === "stuck" && need.stuck === stoppedByPerson;
