import { Navigate, useLocation } from "react-router";

/** Shown instead of a page that needs an account: goes to sign-in, which comes back here afterwards. */
export function SignInFirst() {
	const { pathname, search, hash } = useLocation();
	return (
		<Navigate to={`/login?${new URLSearchParams({ next: pathname + search + hash })}`} replace />
	);
}
