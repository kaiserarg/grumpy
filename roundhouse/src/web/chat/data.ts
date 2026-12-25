import type { ChatMessage, Grown, Thread } from "../../shared/chat.ts";
import type { LiveEvent } from "../../shared/live.ts";
import type { Model, Provider } from "../../shared/model.ts";
import { api, queries, read, useEvents, useLive } from "../lib/data.ts";

const keyOf = (id: string) => ["chat", id];

export const useList = (search: string) =>
	useLive(["chats", search], ["conversations"], () =>
		read(api.chat.$get({ query: { q: search || undefined } })),
	);

export const useThread = (id: string) =>
	useLive(keyOf(id), ["conversations"], async (): Promise<Thread> => {
		const thread = await read(api.chat[":id"].$get({ param: { id } }));
		// Pieces may have arrived while this was on its way. Don't go back.
		const now = queries.getQueryData<Thread>(keyOf(id))?.messages.at(-1);
		return {
			...thread,
			messages: thread.messages.map((one) =>
				one.id === now?.id && one.state === "writing" && now.text.length > one.text.length ? now : one,
			),
		};
	});

const grow = (event: LiveEvent) => {
	if (event.topic !== "answers" || !event.id) return;
	const { id, at, text, thinking, model, waiting } = event.data as Grown;
	const thread = queries.getQueryData<Thread>(keyOf(event.id));
	if (!thread) return;
	const message = thread.messages.at(-1);
	if (message?.id !== id || at > message.text.length) {
		void queries.invalidateQueries({ queryKey: keyOf(event.id) }); // we missed something
		return;
	}
	if (message.state !== "writing") return;
	const next: ChatMessage = { ...message, text: message.text.slice(0, at) + text, thinking, model, waiting };
	queries.setQueryData<Thread>(keyOf(event.id), {
		...thread,
		messages: [...thread.messages.slice(0, -1), next],
	});
};
/** Puts the pieces of an answer into the thread as they come. Once a page. */
export const useGrowth = () => useEvents(grow);

export type Usable = { list: Model[]; providers: Map<string, Provider> };

/** The models that can be chosen: turned on, with a key if they need one. */
export function useModels() {
	const query = useLive(["models"], ["models", "providers"], () => read(api.models.$get()));
	const providers = new Map((query.data?.providers ?? []).map((one) => [one.id, one]));
	const list = (query.data?.models ?? []).filter((model) => {
		const provider = providers.get(model.provider);
		return model.enabled && provider?.enabled && (provider.hasKey || !provider.needsKey);
	});
	return { ...query, usable: { list, providers } as Usable };
}
