import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, api } from "./api";

/** A tab that someone comes back to asks again for what is older than this. */
const FRESH = 10_000;

/**
 * Loads `path` and keeps it: `data` is undefined until it arrives. Call `reload` after a change.
 * It loads again when the person returns to the tab, unless `refresh` is false.
 */
export function useApi<T>(path: string, { refresh = true } = {}) {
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
	useEffect(() => {
		if (!refresh) return;
		let loaded = Date.now();
		const again = () => {
			if (document.visibilityState !== "visible" || Date.now() - loaded < FRESH) return;
			loaded = Date.now();
			api<T>("GET", path).then(
				(data) => setState({ path, data }),
				(error) => {
					// Being offline for a moment shouldn't replace what is on the page. Losing access should.
					if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
						setState({ path, error });
					}
				},
			);
		};
		window.addEventListener("focus", again);
		document.addEventListener("visibilitychange", again);
		return () => {
			window.removeEventListener("focus", again);
			document.removeEventListener("visibilitychange", again);
		};
	}, [path, refresh]);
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
	return { run, busy, error };
}

/** The fields of a submitted form, as strings. */
export function fields(event: FormEvent<HTMLFormElement>) {
	event.preventDefault();
	return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
}
