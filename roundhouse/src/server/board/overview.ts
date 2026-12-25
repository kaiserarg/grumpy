// All projects at once: what waits for a person, and what happened while they were away.
import type { Happened, Overview } from "../../shared/overview.ts";
import type { Hub } from "../hub.ts";
import { needs } from "./needs.ts";
import { projects } from "./store.ts";

const most = 200;

export function overview(hub: Hub, since: string, idle: (project: string) => string | null): Overview {
	const rows = hub.db.all<Happened>(
		`WITH ends (task, at) AS (
				SELECT task, ended_at FROM runs WHERE ended_at >= ?1
				UNION ALL SELECT task, ended_at FROM landings
					WHERE ended_at >= ?1 AND task IS NOT NULL AND state IN ('landed', 'passed', 'failed')
			), latest AS (SELECT task, max(at) AS at FROM ends GROUP BY task)
			SELECT t.id AS task, t.number, t.title, t.project, p.name AS projectName, t.state, t.stuck, latest.at,
				(SELECT count(*) FROM runs r WHERE r.task = t.id AND r.ended_at >= ?1) AS tries,
				(SELECT coalesce(sum(r.cost), 0) FROM runs r WHERE r.task = t.id AND r.ended_at >= ?1) AS cost,
				(SELECT substr(r.note, 1, 600) FROM runs r WHERE r.task = t.id AND r.result = 'done'
					ORDER BY r.ended_at DESC LIMIT 1) AS note
			FROM latest JOIN tasks t ON t.id = latest.task JOIN projects p ON p.id = t.project
			ORDER BY latest.at DESC, t.id DESC LIMIT ?2`,
		since,
		most + 1,
	);
	const sums = new Map(
		hub.db
			.all<{ project: string; cost: number }>(
				`SELECT t.project, sum(r.cost) AS cost FROM runs r JOIN tasks t ON t.id = r.task
				WHERE r.ended_at IS NULL OR r.ended_at >= ? GROUP BY t.project`,
				since,
			)
			.map((row) => [row.project, row.cost]),
	);
	const landed = new Map(
		hub.db
			.all<{ project: string; n: number }>(
				`SELECT project, count(DISTINCT task) AS n FROM landings
				WHERE state = 'landed' AND task IS NOT NULL AND ended_at >= ? GROUP BY project`,
				since,
			)
			.map((row) => [row.project, row.n]),
	);
	return {
		needs: needs(hub).map(({ key: _, ...need }) => need),
		happened: rows.slice(0, most).map((row) => ({ ...row, note: firstLine(row.note) })),
		more: rows.length > most,
		projects: projects(hub, idle).map(({ id, name, agents, counts, idle }) => ({
			id,
			name,
			agents,
			working: counts.working,
			ready: counts.ready,
			landed: landed.get(id) ?? 0,
			cost: sums.get(id) ?? 0,
			idle: agents > 0 ? idle : null,
		})),
	};
}

const firstLine = (note: string | null) =>
	note
		?.split("\n")
		.map((line) => line.replace(/^[#*\-\s]+/, "").trim())
		.find(Boolean) ?? null;
