/**
 * "/" is the landing page for visitors. Someone with a session gets the empty start of the app, so the
 * landing page doesn't flash by on the way to their workspace. `pnpm dev` has no landing.html, and
 * answers with the app both times, which then draws the landing page itself.
 */
export function front(request: Request, env: Env) {
	const isSignedIn = /(^|;\s*)(__Host-)?session=/.test(request.headers.get("cookie") ?? "");
	const url = new URL(isSignedIn ? "/" : "/landing", request.url);
	return env.ASSETS.fetch(new Request(url, request));
}
