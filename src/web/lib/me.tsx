import { createContext, type ReactNode, useContext } from "react";
import { useParams } from "react-router";
import { ErrorNote, Loading } from "@/components/app";
import type { Me } from "../../shared/schemas";
import { ApiError } from "./api";
import { useApi } from "./hooks";

const Context = createContext<{ me?: Me; reload: () => Promise<void> }>({
	reload: async () => {},
});

/** Who is signed in: `me` is undefined when nobody is. */
export const useMe = () => useContext(Context);

export function MeProvider({ children }: { children: ReactNode }) {
	const { data, error, reload } = useApi<Me>("/auth/me");
	const signedOut = error instanceof ApiError && error.status === 401;
	if (error && !signedOut) {
		return (
			<main className="p-8">
				<ErrorNote>{error.message}</ErrorNote>
			</main>
		);
	}
	if (!data && !signedOut) return <Loading />;
	return <Context value={{ me: data, reload }}>{children}</Context>;
}

/** The workspace in the address. Only for pages under /w/:workspaceId. */
export function useWorkspace() {
	const { workspaceId } = useParams();
	const workspace = useMe().me?.workspaces.find((w) => w.id === workspaceId);
	if (!workspace) throw new Error("useWorkspace needs a page under /w/:workspaceId");
	return workspace;
}
