import { createContext, type ReactNode, useContext, useEffect } from "react";
import { useParams } from "react-router";
import type { Me } from "../../shared/schemas";
import { ACCESS_CHANGED, ApiError } from "./api";
import { useApi } from "./hooks";

const Context = createContext<{
	me?: Me;
	loading: boolean;
	error?: Error;
	reload: () => Promise<void>;
}>({ loading: true, reload: async () => {} });

/**
 * Who is signed in. Pages inside AppFrame are only shown once this is known, so there `me` is
 * undefined when nobody is signed in. Public pages also have to look at `loading`.
 */
export const useMe = () => useContext(Context);

export function MeProvider({ children }: { children: ReactNode }) {
	const { data, error, reload } = useApi<Me>("/auth/me");
	useEffect(() => {
		window.addEventListener(ACCESS_CHANGED, reload);
		return () => window.removeEventListener(ACCESS_CHANGED, reload);
	}, [reload]);
	const signedOut = error instanceof ApiError && error.status === 401;
	return (
		<Context
			value={{
				me: data,
				loading: !data && !error,
				error: signedOut ? undefined : error,
				reload,
			}}
		>
			{children}
		</Context>
	);
}

/** The workspace in the address. Only for pages under /w/:workspaceId. */
export function useWorkspace() {
	const { workspaceId } = useParams();
	const workspace = useMe().me?.workspaces.find((w) => w.id === workspaceId);
	if (!workspace) throw new Error("useWorkspace needs a page under /w/:workspaceId");
	return workspace;
}
