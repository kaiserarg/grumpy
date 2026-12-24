import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "./api";

/** Loads `path` and keeps it: `data` is undefined until it arrives. Call `reload` after a change. */
export function useApi<T>(path: string) {
	const [state, setState] = useState<{ path: string; data?: T; error?: Error }>({ path });
	const reload = useCallback(
		() =>
			api<T>("GET", path).then(
				(data) => setState({ path, data }),
				(error) => setState({ path, error }),
			),
		[path],
	);
	useEffect(() => {
		reload();
	}, [reload]);
	const current = state.path === path ? state : { path };
	return { data: current.data, error: current.error, reload };
}

/** Runs one change at a time, keeping its error message for the page to show. */
export function useAction<A extends unknown[]>(action: (...args: A) => Promise<unknown>) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const run = async (...args: A) => {
		setBusy(true);
		setError(undefined);
		try {
			await action(...args);
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	};
	return { run, busy, error, clear: () => setError(undefined) };
}

/** The fields of a submitted form, as strings. */
export function fields(event: FormEvent<HTMLFormElement>) {
	event.preventDefault();
	return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
}
