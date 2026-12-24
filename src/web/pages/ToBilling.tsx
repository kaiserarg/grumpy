import { Navigate, useLocation } from "react-router";
import { useMe } from "@/lib/me";
import { lastWorkspace } from "@/lib/workspace";

/** "/billing", where the pricing page leads: the workspace's billing page, after signing up if need be. */
export function ToBilling() {
	const { me } = useMe();
	const { pathname, search } = useLocation();
	if (!me) {
		return <Navigate to={`/signup?next=${encodeURIComponent(pathname + search)}`} replace />;
	}
	const workspace = lastWorkspace(me);
	return (
		<Navigate to={workspace ? `/w/${workspace.id}/settings/billing${search}` : "/new"} replace />
	);
}
