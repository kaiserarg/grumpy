import { QueryClient, type QueryKey, useQuery } from "@tanstack/react-query";
import { hc } from "hono/client";
import { useEffect } from "react";
import type { Api } from "../../server/api/index.ts";
import type { LiveEvent, Topic } from "../../shared/live.ts";

/** The server's routes, typed: `read(api.models.$get())`. */
export const api = hc<Api>("/api");

type Answer = { ok: boolean; status: number; json(): Promise<unknown> };
/** What it answers when it worked. A route that can also refuse has `{ error }` among its types. */
type Worked<R extends Answer> = Exclude<Awaited<ReturnType<R["json"]>>, { error: string }>;

/** Waits for an answer and gives its JSON, or throws an Error with the server's own words. */
export async function read<R extends Answer>(answer: Promise<R>): Promise<Worked<R>> {
	const got = await answer.catch(() => {
		throw new Error("The hub isn't answering. Is it still running in its terminal?");
	});
	const body = await got.json().catch(() => null);
	if (!got.ok)
		throw new Error((body as { error?: string } | null)?.error ?? `The hub answered ${got.status}.`);
	return body as Worked<R>;
}

export const queries = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

const watching = new Set<(event: LiveEvent) => void>();
const refresh = new Map<Topic, Map<string, QueryKey>>();

type News = LiveEvent | "missed";

function heard(news: News) {
	if (news === "missed") return void queries.invalidateQueries();
	for (const key of refresh.get(news.topic)?.values() ?? [])
		void queries.invalidateQueries({ queryKey: key });
	for (const listener of watching) listener(news);
}

/**
 * Once, when the app starts. A browser allows six connections to one address, over all its tabs, so with a stream in
 * each the sixth tab would hang. One tab has the stream and tells the others; when it closes, the next one takes over.
 */
export async function listen() {
	const tabs = new BroadcastChannel("live");
	tabs.onmessage = (message: MessageEvent<News>) => heard(message.data);
	const tell = (news: News) => {
		heard(news);
		tabs.postMessage(news);
	};
	const hold = (missed: boolean) => {
		stream(tell, missed);
		return new Promise<true>(() => {}); // the lock is ours until this tab is gone
	};
	const { locks } = navigator;
	if (!(await locks.request("live", { ifAvailable: true }, (lock) => (lock ? hold(false) : false))))
		await locks.request("live", () => hold(true));
}

function stream(tell: (news: News) => void, missed: boolean) {
	const source = new EventSource("/api/events");
	source.onmessage = (message) => tell(JSON.parse(message.data) as LiveEvent);
	source.onopen = () => {
		if (missed) tell("missed"); // whatever happened in between
		missed = false;
	};
	source.onerror = () => {
		missed = true;
		// It tries again by itself, except after an answer that isn't a stream, such as before signing in.
		if (source.readyState === EventSource.CLOSED) setTimeout(stream, 3000, tell, true);
	};
}

/** Reads something, and reads it again whenever the server says one of `topics` changed. */
export function useLive<T>(key: QueryKey, topics: Topic[], fetcher: () => Promise<T>) {
	const name = JSON.stringify(key);
	const list = topics.join();
	useEffect(() => {
		const parsed = JSON.parse(name) as QueryKey;
		for (const topic of list.split(",") as Topic[]) {
			if (!refresh.has(topic)) refresh.set(topic, new Map());
			refresh.get(topic)!.set(name, parsed);
		}
	}, [name, list]);
	return useQuery({ queryKey: key, queryFn: fetcher });
}

/** Every event as it comes, for things that move. `listener` should be stable (useCallback). */
export function useEvents(listener: (event: LiveEvent) => void) {
	useEffect(() => {
		watching.add(listener);
		return () => void watching.delete(listener);
	}, [listener]);
}
