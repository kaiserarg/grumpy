import { useMutation } from "@tanstack/react-query";
import type { Settings, SettingsChange } from "../../../shared/settings.ts";
import { api, queries, read, useLive } from "../../lib/data.ts";
import { say } from "../../ui/index.tsx";

const key = ["settings"];
export const useSettings = () => useLive(key, ["settings", "projects"], () => read(api.settings.$get()));

export const sayProblem = (error: unknown) => say(error instanceof Error ? error.message : String(error));

/** Shows the change at once, and takes it back if the server refuses. `saved` is said when it worked. */
export function useChange(saved?: string) {
	return useMutation({
		mutationFn: (json: SettingsChange) => read(api.settings.$patch({ json })),
		onMutate: (change) => {
			const before = queries.getQueryData<Settings>(key);
			if (before) queries.setQueryData<Settings>(key, { ...before, ...change });
			return before;
		},
		onSuccess: (now) => {
			queries.setQueryData(key, now);
			if (saved) say(saved);
		},
		onError: (error, _, before) => {
			queries.setQueryData(key, before);
			sayProblem(error);
		},
	});
}
