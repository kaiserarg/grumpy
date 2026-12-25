// Tells a person who isn't looking: a task needs them, agents ran out of work, a limit is used up.
// It listens to what the rest of the hub says anyway, so nothing else has to know about it.
import { setTimeout as wait } from "node:timers/promises";
import {
	type NoticeChoice,
	type NoticeState,
	noticeChoice,
	type PushAddress,
	type PushKind,
	type Sent,
} from "../../shared/notices.ts";
import { addressProblem } from "../../shared/push.ts";
import { known, type Need, needs } from "../board/needs.ts";
import { projects } from "../board/store.ts";
import type { Hub } from "../hub.ts";
import { withoutSecrets } from "../redact.ts";
import { hereMissing, type Notice, push, showHere, Unreachable } from "./send.ts";

type Kept = { kind: PushKind; host: string; sealed: string };
const about = "notices";

export const choiceOf = (hub: Hub): NoticeChoice => ({
	...noticeChoice,
	...hub.db.setting<Partial<NoticeChoice>>("notices", {}),
});
const kept = (hub: Hub) => hub.db.setting<Kept | null>("notices_push", null);

export function noticeState(hub: Hub): NoticeState {
	const to = kept(hub);
	return {
		choice: choiceOf(hub),
		hereMissing: hereMissing(),
		hereSent: hub.db.setting<Sent | null>("notices_here_sent", null),
		push: to && {
			kind: to.kind,
			host: to.host,
			sent: hub.db.setting<Sent | null>("notices_push_sent", null),
		},
	};
}

export function setChoice(hub: Hub, choice: NoticeChoice) {
	hub.db.set("notices", choice);
	hub.bus.tell("notices");
}
/** Keeps the address. Gives back what is wrong with it, if anything is. */
export function setPush(hub: Hub, to: PushAddress | null): string | null {
	const problem = to && addressProblem(to);
	if (problem) return problem;
	const now: Kept | null = to && {
		kind: to.kind,
		host: new URL(to.address).host,
		sealed: hub.secrets.seal(to.address, about),
	};
	hub.db.set("notices_push", now);
	hub.db.set("notices_push_sent", null);
	hub.bus.tell("notices");
	return null;
}

const pauses = [0, 5_000, 60_000];

/** To every place that is on. A place that fails says so on the settings page, and doesn't hold up the other. */
export async function send(hub: Hub, notice: Notice, tries = pauses) {
	const clean = { title: withoutSecrets(notice.title), text: withoutSecrets(notice.text) };
	const to = kept(hub);
	const place = async (name: string, work: () => Promise<void>) => {
		let problem: string | null = null;
		for (const pause of tries) {
			try {
				await wait(pause, undefined, { signal: hub.closing, ref: false });
				await work();
				problem = null;
				break;
			} catch (error) {
				if (hub.closing.aborted) return;
				problem = error instanceof Error ? error.message : String(error);
				if (!(error instanceof Unreachable)) break;
			}
		}
		if (hub.closing.aborted) return;
		// The address may have been changed while this was on its way.
		if (name === "push" && kept(hub)?.sealed !== to?.sealed) return;
		hub.db.set(`notices_${name}_sent`, { at: hub.now().toISOString(), problem } satisfies Sent);
		hub.bus.tell("notices");
	};
	await Promise.all([
		choiceOf(hub).here && !hereMissing() && place("here", () => showHere(clean, hub.closing)),
		to &&
			place("push", () =>
				push({ kind: to.kind, address: hub.secrets.open(to.sealed, about) }, clean, hub.closing),
			),
	]);
}

const said: Record<Need["why"], string> = {
	yes: "waits for your yes to a command.",
	stuck: "is stuck.",
	look: "is ready for you to look at.",
};
const shown = 3;

/** The words for one project. Only names and titles: what an agent wrote stays here. */
export function wording(
	name: string,
	fresh: Need[],
	done: { landed: number; waiting: number } | null,
): Notice {
	const lines = fresh.slice(0, shown).map((need) => `“${need.title}” ${said[need.why]}`);
	if (fresh.length > shown) lines.push(`And ${fresh.length - shown} more.`);
	if (done) {
		const { landed, waiting } = done;
		const sums = [
			landed && `${landed} landed`,
			waiting && `${waiting} ${waiting === 1 ? "waits" : "wait"} for you`,
		];
		const sum = sums.filter(Boolean).join(", ");
		lines.push(`Agents have nothing left to do.${sum ? ` ${sum[0]!.toUpperCase()}${sum.slice(1)}.` : ""}`);
	}
	return { title: fresh.length ? `${name} needs you` : `${name} is done`, text: lines.join("\n") };
}

/** Listens from now on. What already waited isn't news. */
export function startNotices(hub: Hub, { gather = 1_500, tries = pauses } = {}) {
	const seen = new Map(needs(hub).map((need) => [need.task, need.key]));
	/** Since when agents are at work on a project. */
	const busy = new Map<string, string>();
	let timer: NodeJS.Timeout | null = null;

	const working = (project: string) =>
		!!hub.db.get(
			`SELECT 1 FROM tasks t WHERE t.project = ? AND (t.state = 'working' OR (t.state = 'review' AND EXISTS
				(SELECT 1 FROM landings l WHERE l.task = t.id AND l.state IN ('waiting', 'checking'))))`,
			project,
		);
	/** One that only waits for its next try counts: an agent will take it without anyone doing anything. */
	const more = (project: string) =>
		!!hub.db.get(
			`SELECT 1 FROM tasks t WHERE t.project = ? AND t.state = 'ready' AND t.stuck IS NULL AND NOT EXISTS
				(SELECT 1 FROM task_needs n JOIN tasks w ON w.id = n.needs WHERE n.task = t.id AND w.state <> 'landed')`,
			project,
		);

	const look = () => {
		timer = null;
		const choice = choiceOf(hub);
		const now = needs(hub);
		const fresh = now.filter((need) => seen.get(need.task) !== need.key && !known(need));
		seen.clear();
		for (const need of now) seen.set(need.task, need.key);
		for (const { id, name, agents, needsYou } of projects(hub)) {
			let done: Parameters<typeof wording>[2] = null;
			if (working(id)) {
				if (!busy.has(id)) busy.set(id, hub.now().toISOString());
			} else if (busy.has(id) && !more(id)) {
				const { n } = hub.db.get<{ n: number }>(
					"SELECT count(*) AS n FROM landings WHERE project = ? AND task IS NOT NULL AND state = 'landed' AND ended_at >= ?",
					id,
					busy.get(id)!,
				)!;
				// With no places, a person turned it off, and that is no news to them.
				if (agents > 0 && choice.done) done = { landed: n, waiting: needsYou };
				busy.delete(id);
			}
			const mine = choice.needs ? fresh.filter((need) => need.project === id) : [];
			if (mine.length || done) void send(hub, wording(name, mine, done), tries).catch(oops);
		}
	};
	const oops = (error: unknown) => {
		if (!hub.closing.aborted) console.error("Notices:", error);
	};
	const stop = hub.bus.listen(({ topic, data }) => {
		if (hub.closing.aborted) return;
		if (topic === "quotas") {
			const { warning, hard } = (data ?? {}) as { warning?: string; hard?: boolean };
			if (warning && choiceOf(hub).limits)
				void send(
					hub,
					{ title: hard ? "A limit stops requests" : "A limit is reached", text: warning },
					tries,
				).catch(oops);
			return;
		}
		if (topic === "tasks" || topic === "landings" || topic === "approvals") {
			// Noted at once: a quick run would be over before the look.
			const { project } = (data ?? {}) as { project?: string };
			if (project && !busy.has(project) && working(project)) busy.set(project, hub.now().toISOString());
			// Things come in bursts, such as five tasks that finish together. They make one notice.
			timer ??= setTimeout(() => {
				try {
					look();
				} catch (error) {
					oops(error);
				}
			}, gather);
			timer.unref();
		}
	});
	hub.onClose(() => {
		stop();
		if (timer) clearTimeout(timer);
	});
}
