import { Navigate } from "react-router";
import { useMe } from "@/lib/me";
import { page } from "@/lib/page";
import { isPrebuilt } from "@/lib/prebuilt";
import { lastWorkspace } from "@/lib/workspace";

export const Landing = page(() => import("./Landing"), "Landing");
// Fetched while we ask who is signed in, so a visitor doesn't wait for one and then the other.
if (globalThis.location?.pathname === "/") Landing.load().catch(() => {});

/** "/": the landing page, or for a signed-in person the workspace they had open last. */
export function Start() {
	const { me, loading } = useMe();
	if (loading && !isPrebuilt) return null;
	if (!me) return <Landing />;
	const workspace = lastWorkspace(me);
	return <Navigate to={workspace ? `/w/${workspace.id}` : "/new"} replace />;
}
