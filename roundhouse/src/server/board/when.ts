// When agents may start on a project. What is running goes on: half a task helps nobody.
import type { Project, WorkerName } from "../../shared/board.ts";
import type { LogChoice } from "../../shared/logs.ts";
import { workerNames } from "../../shared/task.ts";
import type { Hub } from "../hub.ts";
import { quotas, timeZone } from "../quota/quotas.ts";
import { clockAt } from "../quota/windows.ts";

/** Why no agent starts now, or null when one may. */
export function notNow(
	hub: Hub,
	{ id, starts }: Pick<Project, "id" | "starts">,
	worker: WorkerName,
): string | null {
	if (starts === "any") return null;
	if (starts === "spare") return nothingSpare(hub, id, worker);
	const [from, to] = starts.split("-") as [string, string];
	const now = clockAt(hub.now().getTime(), timeZone(hub));
	const inside = from < to ? now >= from && now < to : now >= from || now < to;
	return inside ? null : `They start between ${from} and ${to}.`;
}

/** Only use that would be lost: a limit that resets soon and has a lot left. Money that isn't spent isn't lost. */
function nothingSpare(hub: Hub, project: string, worker: WorkerName): string | null {
	const name = workerNames[worker];
	if (worker !== "hub" && !hub.db.setting<LogChoice>("logs", {})[worker])
		return `Whether ${name} has use to spare can't be seen, because its logs aren't read. Turn that on in Settings, Plans.`;
	const limits = quotas(hub).filter(
		({ enabled, unit, span, window, scope }) =>
			enabled &&
			unit !== "dollars" &&
			span !== "minute" &&
			window.end !== null &&
			(worker === "hub"
				? scope.type !== "source" &&
					scope.type !== "app" &&
					(scope.type !== "project" || scope.id === project)
				: scope.type === "source" && scope.id === worker),
	);
	if (!limits.length)
		return worker === "hub"
			? "No limit in tokens or requests has a time when it resets, so nothing is ever about to be lost. Add one on the Usage page."
			: `No limit on ${name} has a time when it resets, so nothing is ever about to be lost. Add one on the Usage page.`;
	// With a week and five hours on one plan, both must have room.
	if (limits.some((one) => one.spare) && (worker === "hub" || limits.every((one) => one.left > 0)))
		return null;
	return "They wait until a limit has a lot left shortly before it resets.";
}
