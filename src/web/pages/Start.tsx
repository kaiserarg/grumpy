import { Navigate } from "react-router";
import { useMe } from "@/lib/me";

/** "/": a signed-in person goes to their first workspace, or to make one. */
export function Start() {
	const { me, loading } = useMe();
	if (loading) return null;
	if (!me) return <Navigate to="/login" replace />;
	return <Navigate to={me.workspaces[0] ? `/w/${me.workspaces[0].id}` : "/new"} replace />;
}
