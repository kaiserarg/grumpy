import { QueryClient, type QueryKey, useQuery } from "@tanstack/react-query";
import { hc } from "hono/client";
import { useEffect } from "react";
import type { Api } from "../../server/api/index.ts";
import type { LiveEvent, Topic } from "../../shared/live.ts";

/** The server's routes, typed: `read(api.models.$get())`. */
export const api = hc<Api>("/api");

type Answer<T> = { ok: boolean; status: number; json(): Promise<T> };
/** What a route answers when nothing is wrong. A route's answers are a union, one for each status. */
type Good<R extends Answer<unknown>> = Exclude<Awaited<ReturnType<R["json"]>>, { error: string }>;

/** Waits for an answer and gives its JSON, or throws an Error with the server's own words. */
export async function read<R extends Answer<unknown>>(answer: Promise<R>): Promise<Good<R>> {
	const got = await answer.catch(() => {
		throw new Error("The hub isn't answering. Is it still running in its terminal?");
	});
	const body = await got.json().catch(() => null);
	if (!got.ok)
		throw new Error((body as { error?: string } | null)?.error ?? `The hub answered ${got.status}.`);
	return body as Good<R>;
}

export const queries = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } });

const watching = new Set<(event: LiveEvent) => void>();
const refresh = new Map<Topic, Map<string, QueryKey>>();

/** Once, when the app starts. */
export function listen() {
	const source = new EventSource("/api/events");
	source.onmessage = (message) => {
		const event = JSON.parse(message.data) as LiveEvent;
		for (const key of refresh.get(event.topic)?.values() ?? [])
			void queries.invalidateQueries({ queryKey: key });
		for (const listener of watching) listener(event);
	};
	let lost = false;
	source.onerror = () => {
		lost = true;
	};
	source.onopen = () => {
		if (lost) void queries.invalidateQueries(); // whatever happened in between was missed
		lost = false;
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
