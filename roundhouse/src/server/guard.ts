import type { Context, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Hub } from "./hub.ts";
import { hash, token } from "./secrets.ts";

const cookie = "roundhouse";

/** A link that signs this browser in, once. Printed when the hub starts. */
export function signInPath(hub: Hub): string {
	const once = token();
	hub.db.set("sign_in", hash(once));
	return `/in?t=${once}`;
}

/** Only this machine, only by its own name: a web page elsewhere can't reach us through a name that points here. */
export const thisMachineOnly: MiddlewareHandler = async (c, next) => {
	const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
	if (host !== "127.0.0.1" && host !== "localhost" && host !== "[::1]") return c.text("Not here.", 421);
	const origin = c.req.header("origin");
	if (origin && origin !== `http://${c.req.header("host")}`) return c.text("Not from another site.", 403);
	await next();
};

export async function signIn(c: Context, hub: Hub) {
	const once = c.req.query("t") ?? "";
	if (!once || hash(once) !== hub.db.setting("sign_in", "")) {
		// Used or made up. Who is signed in already gets their page, and anyone else reads there how to get in.
		return c.redirect("/");
	}
	const session = token();
	hub.db.tx(() => {
		hub.db.set("sign_in", "");
		hub.db.set("sessions", [...hub.db.setting<string[]>("sessions", []), hash(session)].slice(-10));
	});
	setCookie(c, cookie, session, {
		httpOnly: true,
		sameSite: "Strict",
		path: "/",
		maxAge: 60 * 60 * 24 * 365,
	});
	return c.redirect("/");
}

export const signedIn =
	(hub: Hub): MiddlewareHandler =>
	async (c, next) => {
		const session = getCookie(c, cookie);
		if (!session || !hub.db.setting<string[]>("sessions", []).includes(hash(session))) {
			return c.json({ error: "Open the link that the hub printed when it started." }, 401);
		}
		await next();
	};
