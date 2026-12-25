import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Diff, Landing, Step, StepRow, TaskDetail } from "../../../shared/board.ts";
import type { LiveEvent } from "../../../shared/live.ts";
import { api, queries, read, useEvents, useLive } from "../../lib/data.ts";
import { say } from "../../ui/index.tsx";
import { fold, plain } from "./steps.ts";

/** For addresses with a question mark, which the typed client only knows when the server checks them. */
const get = <T>(path: string) =>
	read(fetch(path) as Promise<Response & { json(): Promise<T> }>) as Promise<T>;

export function useTask(project: string, number: string) {
	const key = ["board", project, "task", number];
	const detail = useLive<TaskDetail>(key, ["tasks", "approvals"], () =>
		read(api.board.projects[":project"].tasks[":number"].$get({ param: { project, number } })),
	);
	const name = key.join("/");
	useEvents(
		useCallback(
			(event: LiveEvent) => {
				// Events with text are output, and there are many. The rest say that a landing moved on.
				const { text, ended } = (event.data ?? {}) as { text?: string; ended?: string };
				if ((event.topic === "landings" && text === undefined) || (event.topic === "runs" && ended)) {
					void queries.invalidateQueries({ queryKey: name.split("/") });
				}
			},
			[name],
		),
	);
	return detail;
}
/** The project with all its tasks, for the names of the ones this task waits for. */
export const useProject = (project: string) =>
	useLive(["board", project], ["projects", "tasks"], () =>
		read(api.board.projects[":project"].$get({ param: { project } })),
	);
export const useApprovals = () =>
	useLive(["approvals"], ["approvals", "runs"], () => read(api.approvals.$get()));

type RunData = { id: number; run: string; at: string; step?: Step };

/** Everything a run wrote, and what it is writing now. `again` changes when something may have been missed. */
export function useSteps(run: string | null, again: number) {
	const [rows, setRows] = useState<StepRow[]>([]);
	const [writing, setWriting] = useState<Record<string, string>>({});
	const [state, setState] = useState<"loading" | "ready" | Error>("loading");
	const have = useRef(new Map<number, StepRow>());
	const live = useRef<Record<string, string>>({});
	/** Read from the server without a gap up to here. Events that came since are in `have` too. */
	const upTo = useRef(0);
	const frame = useRef(0);

	const show = useCallback(() => {
		// A model writes faster than anyone reads: once a frame is enough.
		cancelAnimationFrame(frame.current);
		frame.current = requestAnimationFrame(() => {
			setRows([...have.current.values()].sort((a, b) => a.id - b.id));
			setWriting({ ...live.current });
		});
	}, []);

	useEffect(() => {
		have.current = new Map();
		live.current = {};
		upTo.current = 0;
		setRows([]);
		setWriting({});
		setState("loading");
	}, [run]);

	useEffect(() => {
		if (!run) return;
		let over = false;
		(async () => {
			for (let more = true; more && !over; ) {
				const got: { steps: StepRow[]; more: boolean } = await get(
					`/api/board/runs/${encodeURIComponent(run)}/steps?after=${upTo.current}&limit=2000`,
				);
				if (over) return;
				for (const row of got.steps) have.current.set(row.id, row);
				upTo.current = got.steps.at(-1)?.id ?? upTo.current;
				more = got.more;
				show();
			}
			if (!over) setState("ready");
		})().catch((error: Error) => !over && setState(error));
		return () => {
			over = true;
		};
	}, [run, again, show]);

	useEvents(
		useCallback(
			(event: LiveEvent) => {
				if (event.topic !== "runs" || event.id !== run) return;
				const { id, at, step } = event.data as RunData;
				if (!step) return;
				if (step.type === "delta") {
					live.current[step.of] = (live.current[step.of] ?? "") + step.text;
				} else {
					delete live.current[step.type === "tool_done" ? step.id : step.type];
					have.current.set(id, { id, run: event.id, at, step });
				}
				show();
			},
			[run, show],
		),
	);
	useEffect(() => () => cancelAnimationFrame(frame.current), []);
	const items = useMemo(() => fold(rows), [rows]);
	return { items, writing, state };
}

export const useDiff = (task: number) =>
	useLive<Diff>(["board", "diff", task], ["tasks"], () => get(`/api/board/tasks/${task}/diff`));
export const fileDiff = (task: number, file: string) =>
	get<Diff>(`/api/board/tasks/${task}/diff?file=${encodeURIComponent(file)}`);

/** A landing's output, growing while the checks run. */
export function useOutput(landing: Landing) {
	const [text, setText] = useState<string | null>(null);
	const { id, state } = landing;
	useEffect(() => {
		let over = false;
		get<{ output: string | null }>(`/api/board/landings/${id}`).then(
			({ output }) => !over && setText(output ?? ""),
			(error: Error) => !over && setText(error.message),
		);
		return () => {
			over = true;
		};
	}, [id, state]);
	useEvents(
		useCallback(
			(event: LiveEvent) => {
				const more = (event.data as { text?: string } | undefined)?.text;
				if (event.topic === "landings" && event.id === String(id) && more) {
					setText((before) => (before ?? "") + more);
				}
			},
			[id],
		),
	);
	return useMemo(() => (text === null ? null : plain(text)), [text]);
}

/**
 * Keeps a pane at its end while things come in, until someone scrolls up. `scrolled` says whether it still does.
 * Being away from the end isn't enough to tell: the pane may have grown before the browser reports our own scroll.
 */
export function useEnd<T extends HTMLElement>() {
	const pane = useRef<T>(null);
	const stick = useRef(true);
	const last = useRef(0);
	useLayoutEffect(() => {
		const { current: at } = pane;
		if (at && stick.current) at.scrollTop = at.scrollHeight;
	});
	// It gets lower when something appears above it, such as a question that came after the steps. Nothing here draws again then.
	useEffect(() => {
		const { current: at } = pane;
		if (!at) return;
		const resized = new ResizeObserver(() => {
			if (stick.current) at.scrollTop = at.scrollHeight;
		});
		resized.observe(at);
		return () => resized.disconnect();
	});
	const scrolled = () => {
		const at = pane.current;
		if (!at) return true;
		if (at.scrollHeight - at.scrollTop - at.clientHeight < 48) stick.current = true;
		else if (at.scrollTop < last.current) stick.current = false;
		last.current = at.scrollTop;
		return stick.current;
	};
	return { pane, stick, scrolled };
}

/** Does something. True when it worked; what went wrong is said in the corner. */
export async function act(work: Promise<unknown>, done?: string): Promise<boolean> {
	try {
		await work;
		if (done) say(done);
		return true;
	} catch (error) {
		say(error instanceof Error ? error.message : String(error));
		return false;
	}
}
const one = (id: number) => ({ param: { id: String(id) } });
const at = api.board.tasks[":id"];
export const land = (id: number) => read(at.land.$post(one(id)));
export const sendBack = (id: number, note: string) => read(at.back.$post({ ...one(id), json: { note } }));
export const stop = (id: number) => read(at.stop.$post(one(id)));
export const resume = (id: number, note = "") => read(at.resume.$post({ ...one(id), json: { note } }));
export const write = (id: number, text: string) => read(at.message.$post({ ...one(id), json: { text } }));
export const change = (id: number, json: Parameters<typeof at.$patch>[0]["json"]) =>
	read(at.$patch({ ...one(id), json }));
export const remove = (id: number) => read(at.$delete(one(id)));
export const allow = (id: string, answer: "yes" | "no" | "always") =>
	read(
		fetch(`/api/approvals/${encodeURIComponent(id)}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ answer }),
		}),
	);

/** What agents wrote down in memory while they were on this task. */
export const useLearned = (project: string, number: number) =>
	useLive<{ piece: { id: string; claim: string }; state: string }[]>(
		["memory", project, "task", number],
		["memory"],
		() => get(`/api/memory/${encodeURIComponent(project)}/tasks/${number}`),
	);
