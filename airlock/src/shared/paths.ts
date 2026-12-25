/**
 * Where to go after signing in, from the `next` in the address, which anyone can write.
 * Gives "/" for anything but a path inside the app.
 */
export function returnPath(next: string | null, origin: string) {
	if (!next?.startsWith("/") || !URL.canParse(next, origin)) return "/";
	const url = new URL(next, origin);
	// "/\example.com" leaves the app, and "/.//example.com" has the path "//example.com", which would too.
	if (url.origin !== origin || url.pathname.startsWith("//")) return "/";
	if (url.pathname === "/login" || url.pathname === "/signup") return "/";
	return url.pathname + url.search + url.hash;
}
