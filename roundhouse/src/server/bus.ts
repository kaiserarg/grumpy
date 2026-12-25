// What just changed, told to whoever is listening: open pages (api/events.ts) and other parts of the server.
import type { LiveEvent, Topic } from "../shared/live.ts";

export class Bus {
	#listeners = new Set<(event: LiveEvent) => void>();

	/** "Something about `topic` changed." The page reads it again. `id` narrows it, `data` saves it the trip. */
	tell(topic: Topic, id?: string | number, data?: unknown) {
		const event: LiveEvent = { topic, id: id === undefined ? undefined : String(id), data };
		for (const listener of this.#listeners) listener(event);
	}
	listen(listener: (event: LiveEvent) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}
}
