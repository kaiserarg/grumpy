import { Navigate } from "react-router";
import { useMe } from "@/lib/me";
import { page } from "@/lib/page";

const loadLanding = () => import("./Landing");
const Landing = page(loadLanding, "Landing");
// Fetched while we ask who is signed in, so a visitor doesn't wait for one and then the other.
if (location.pathname === "/") loadLanding().catch(() => {});

/** "/": the landing page, or for a signed-in person their first workspace. */
export function Start() {
	const { me, loading } = useMe();
	if (loading) return null;
	if (!me) return <Landing />;
	return <Navigate to={me.workspaces[0] ? `/w/${me.workspaces[0].id}` : "/new"} replace />;
}
