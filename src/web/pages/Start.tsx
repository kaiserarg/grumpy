import { Navigate } from "react-router";
import { useMe } from "@/lib/me";
import { lastWorkspace } from "@/lib/workspace";

/** "/": a signed-in person goes to the workspace they had open last, or to make one. */
export function Start() {
	const { me, loading } = useMe();
	if (loading) return null;
	if (!me) return <Navigate to="/login" replace />;
	const workspace = lastWorkspace(me);
	return <Navigate to={workspace ? `/w/${workspace.id}` : "/new"} replace />;
}
