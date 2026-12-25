import { useCallback, useEffect, useRef, useState } from "react";
import type { Server } from "../../gate/records";
import { ApiError, api } from "./api";
import { useWorkspace } from "./me";
import { useOnline } from "./operations";

/** While someone waits for a server to connect, and otherwise. */
const SOON = 3_000;
const SOMETIMES = 30_000;

/** The workspace's servers, kept up to date. `waiting` asks more often, for a server that is about to connect. */
export function useServers({ waiting = false } = {}) {
	const { id } = useWorkspace();
	const online = useOnline();
	const [state, setState] = useState<{ of: string; servers?: Server[]; error?: Error }>({ of: id });
	const newest = useRef(0);
	const reload = useCallback(() => {
		const asked = ++newest.current;
		/** An answer that was overtaken by a later question may be out of date. */
		const isNewest = () => asked === newest.current;
		return api<{ servers: Server[] }>("GET", `/workspaces/${id}/gate/servers`).then(
			({ servers }) => {
				if (isNewest()) setState({ of: id, servers });
			},
			(error: Error) => {
				if (!isNewest()) return;
				setState((old) => {
					const lostAccess = error instanceof ApiError && [401, 403, 404].includes(error.status);
					// A moment without a connection shouldn't replace what is on the page.
					return old.of === id && old.servers && !lostAccess ? old : { of: id, error };
				});
			},
		);
	}, [id]);
	// The service sends the list again when a server says something new about itself, such as that it is
	// paused. So the same names in a new list are news too.
	useEffect(() => {
		reload();
	}, [reload, online]);
	useEffect(() => {
		const again = () => document.visibilityState === "visible" && reload();
		const timer = setInterval(again, waiting ? SOON : SOMETIMES);
		document.addEventListener("visibilitychange", again);
		return () => {
			clearInterval(timer);
			document.removeEventListener("visibilitychange", again);
		};
	}, [reload, waiting]);
	const { servers, error } = state.of === id ? state : {};
	return {
		servers: servers?.map((server) =>
			online ? { ...server, online: online.includes(server.id) } : server,
		),
		error,
		reload,
	};
}
