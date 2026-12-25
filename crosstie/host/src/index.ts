// The way in. A chat signs in with OAuth, a computer and a browser with the owner's key. There is one owner.

import { createHash, timingSafeEqual } from "node:crypto";
import {
	AuthorizationError,
	type AuthRequest,
	CimdFetchError,
	type OAuthHelpers,
	OAuthProvider,
} from "@cloudflare/workers-oauth-provider";
import { HEADERS as MAP_HEADERS } from "crosstie/map/headers";
import { SyncAsked } from "crosstie/wire";
import { z } from "zod";
import { HEADERS, keyField, page, safe } from "./html.ts";
import type { Keeper } from "./keeper.ts";

export { Keeper } from "./keeper.ts";

declare global {
	interface Env {
		KEEPER: DurableObjectNamespace<Keeper>;
		OAUTH_KV: KVNamespace;
		PAGE: Fetcher;
		KEY?: string;
	}
}
type Known = Env & { OAUTH_PROVIDER: OAuthHelpers };

const OWNER = "owner";
const COOKIE = "__Host-crosstie";
/** Shorter ones could be guessed: nothing else guards the door. */
const LEAST = 24;
/** A computer sends at most this much at once. */
const MOST = 8_000_000;

const keeper = (env: Env) => env.KEEPER.getByName("memory");
const html = (body: string, status = 200, headers = new Headers()) => {
	for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value);
	return new Response(body, { status, headers });
};
const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "cache-control": "no-store" } });
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Through a hash, so that how long it takes says nothing about the key. */
function isKey(env: Env, given: string): boolean {
	const hash = (key: string) => createHash("sha256").update(key).digest();
	return (env.KEY?.length ?? 0) >= LEAST && timingSafeEqual(hash(env.KEY!), hash(given.trim()));
}
const cookieOf = (request: Request) =>
	(request.headers.get("cookie") ?? "")
		.split(/;\s*/)
		.find((one) => one.startsWith(`${COOKIE}=`))
		?.slice(COOKIE.length + 1);
const setCookie = (value: string, age: number) =>
	`${COOKIE}=${value}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;

function consent(
	about: Awaited<ReturnType<OAuthHelpers["describeConsent"]>>,
	handle: string,
	wrong: boolean,
) {
	const name = safe(about.clientName);
	return page(
		`Let ${about.clientName} use your memory?`,
		`<p>It will read and write everything in Crosstie: all projects, decisions and pages.</p>
		<p>${about.clientDomain ? `This is <strong>${safe(about.clientDomain)}</strong>.` : `It calls itself ${name}. Nobody has checked that.`} You will be sent to <strong>${safe(about.redirectHost)}</strong>.</p>
		${about.redirectIsLoopback ? '<p class="warn">That is an app on this computer. Go on only if you just started this from there.</p>' : ""}
		<form method="post">
			<input type="hidden" name="handle" value="${safe(handle)}">
			${keyField(wrong)}
			<div class="row"><button name="answer" value="no" formnovalidate>Don’t allow</button><button class="main" name="answer" value="yes">Allow</button></div>
		</form>`,
	);
}
async function authorize(request: Request, env: Known): Promise<Response> {
	const oauth = env.OAUTH_PROVIDER;
	const ask = async (asked: AuthRequest, wrong: boolean) => {
		const about = await oauth.describeConsent(asked);
		const { headers, handle } = await oauth.beginConsent(asked);
		return html(consent(about, handle, wrong), wrong ? 403 : 200, headers);
	};
	try {
		if (request.method !== "POST") return await ask(await oauth.parseAuthRequest(request), false);
		const form = await request.formData();
		const handle = text(form.get("handle"));
		if (form.get("answer") !== "yes") {
			const { headers } = await oauth.denyConsent(request, handle);
			return new Response(null, { status: 302, headers });
		}
		const right = isKey(env, text(form.get("key")));
		const { request: asked, headers } = await oauth.approveConsent(request, handle);
		if (!right) return await ask(asked, true);
		const about = await oauth.describeConsent(asked);
		const agent =
			about.clientName
				.replace(/[\p{C}\s]+/gu, " ")
				.trim()
				.slice(0, 100) || "chat";
		const { redirectTo } = await oauth.completeAuthorization({
			request: asked,
			userId: OWNER,
			metadata: { name: agent, to: about.redirectHost },
			scope: asked.scope,
			props: { agent },
		});
		headers.set("location", redirectTo);
		return new Response(null, { status: 302, headers });
	} catch (error) {
		if (error instanceof AuthorizationError && error.redirectTo)
			return Response.redirect(error.redirectTo, 302);
		if (error instanceof AuthorizationError || error instanceof CimdFetchError)
			return html(
				page(
					"This sign-in didn’t work",
					`<p>${safe(error instanceof AuthorizationError ? error.description : "The app that asks couldn’t be checked.")}</p><p>Start again from the app you want to connect.</p>`,
				),
				400,
			);
		throw error;
	}
}

const signIn = (wrong: boolean) =>
	html(
		page(
			"Crosstie",
			`<p class="quiet">Your key opens the memory in this browser for 30 days.</p>
			<form method="post" action="/signin">${keyField(wrong)}<button class="main">Open</button></form>`,
		),
		wrong ? 403 : 200,
	);

const day = (at: string | number) => new Date(at).toISOString().slice(0, 10);
async function connected(env: Known, origin: string): Promise<Response> {
	const chats = [];
	for (let cursor: string | undefined; ; ) {
		const some = await env.OAUTH_PROVIDER.listUserGrants(OWNER, { ...(cursor && { cursor }) });
		chats.push(...some.items);
		cursor = some.cursor;
		if (!cursor) break;
	}
	const passes = await keeper(env).passes();
	const row = (kind: string, id: string | number, name: string, more: string) =>
		`<li><span>${safe(name)}<small>${safe(more)}</small></span><form method="post"><input type="hidden" name="kind" value="${kind}"><input type="hidden" name="id" value="${safe(String(id))}"><button aria-label="Disconnect ${safe(name)}">Disconnect</button></form></li>`;
	const list = (rows: string[], none: string) =>
		rows.length ? `<ul>${rows.join("")}</ul>` : `<p class="quiet">${none}</p>`;
	return html(
		page(
			"What is connected",
			`<p><a href="/">Back to the map</a></p>
			<h2>Chats and tools</h2>
			${list(
				chats.map((one) => {
					const { name, to } = (one.metadata ?? {}) as { name?: string; to?: string };
					return row("chat", one.id, name ?? "A chat", `${to ?? ""}, since ${day(one.createdAt * 1000)}`);
				}),
				"None yet.",
			)}
			<p class="quiet">To connect one, add <code>${safe(origin)}/mcp</code> as a custom connector there.</p>
			<h2>Computers</h2>
			${list(
				passes
					.filter(({ kind }) => kind === "computer")
					.map(({ id, name, made }) => row("pass", id, name, `since ${day(made)}`)),
				"None yet.",
			)}
			<p class="quiet">To connect one, run <code>crosstie host ${safe(origin)}</code> on it.</p>
			<h2>Browsers</h2>
			${list(
				passes
					.filter(({ kind }) => kind === "browser")
					.map(({ id, name, made }) => row("pass", id, name, `since ${day(made)}`)),
				"None.",
			)}
			<form method="post" action="/signout"><button>Sign out here</button></form>`,
			true,
		),
	);
}
/** "Firefox on Windows", as far as a browser says. */
function browserOf(request: Request): string {
	const agent = request.headers.get("user-agent") ?? "";
	const pick = (names: [string, RegExp][]) => names.find(([, is]) => is.test(agent))?.[0];
	const name = pick([
		["Edge", /Edg/],
		["Firefox", /Firefox|FxiOS/],
		["Chrome", /Chrome|CriOS/],
		["Safari", /Safari/],
	]);
	const on = pick([
		["iPhone", /iPhone/],
		["iPad", /iPad/],
		["Android", /Android/],
		["Windows", /Windows/],
		["Mac", /Mac OS/],
		["Linux", /Linux/],
	]);
	return [name ?? "A browser", on && `on ${on}`].filter(Boolean).join(" ");
}

/** The body as JSON, if it is that and not too long. */
async function read<T>(request: Request, shape: z.ZodType<T>): Promise<T | null> {
	if (Number(request.headers.get("content-length") ?? Number.POSITIVE_INFINITY) > MOST) return null;
	return shape.safeParse(await request.json().catch(() => null)).data ?? null;
}
const NOT_READ = { error: "That can't be read. Is this Crosstie as new as the host?" };

async function computers(path: string, request: Request, env: Env): Promise<Response> {
	if (request.method !== "POST") return json({ error: "This is for the crosstie command." }, 405);
	if (path === "/computer") {
		const asked = await read(request, z.object({ key: z.string(), name: z.string().min(1).max(200) }));
		if (!asked) return json(NOT_READ, 400);
		if (!isKey(env, asked.key)) return json({ error: "That isn't the right key." }, 401);
		return json({ token: await keeper(env).pass("computer", asked.name) });
	}
	const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	if (!token || !(await keeper(env).knows("computer", token)))
		return json({ error: "This computer isn't connected." }, 401);
	if (path === "/projects") return json(await keeper(env).projects());
	const asked = await read(request, SyncAsked);
	return asked ? json(await keeper(env).sync(asked)) : json(NOT_READ, 400);
}

async function browser(path: string, request: Request, env: Known): Promise<Response> {
	const url = new URL(request.url);
	const posted = request.method === "POST";
	// The cookie isn't sent from other sites. This is for browsers that don't know that rule.
	if (posted && request.headers.get("origin") !== url.origin)
		return new Response("From elsewhere", { status: 403 });
	const home = (cookie: string) =>
		new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie } });
	if (path === "/signin") {
		if (!posted) return signIn(false);
		if (!isKey(env, text((await request.formData()).get("key")))) return signIn(true);
		return home(setCookie(await keeper(env).pass("browser", browserOf(request)), 30 * 24 * 3600));
	}
	const token = cookieOf(request);
	if (!token || !(await keeper(env).knows("browser", token))) {
		if (path.startsWith("/api/")) return json({ error: "Sign in again: open this page anew." }, 401);
		return path === "/" || path === "/connected" ? signIn(false) : new Response("Not found", { status: 404 });
	}
	if (path === "/signout" && posted) {
		await keeper(env).end(token);
		return home(setCookie("", 0));
	}
	if (path === "/connected") {
		if (!posted) return connected(env, url.origin);
		const form = await request.formData();
		const id = text(form.get("id"));
		if (form.get("kind") === "chat") await env.OAUTH_PROVIDER.revokeGrant(id, OWNER);
		else await keeper(env).end(Number(id));
		return new Response(null, { status: 303, headers: { location: "/connected" } });
	}
	if (request.method !== "GET") return json({ error: "This only shows things." }, 405);
	if (path === "/api/changes") {
		// A line that stays open would keep the memory awake, and that is what costs. So the page asks again.
		const mark = await keeper(env).mark(url.searchParams.get("project") ?? "");
		const last = request.headers.get("last-event-id");
		const news = last !== null && last !== mark ? "data: changed\n" : "";
		return new Response(`retry: 20000\nid: ${mark}\n${news}\n`, {
			headers: { ...MAP_HEADERS, "content-type": "text/event-stream" },
		});
	}
	const answer = await keeper(env).map(path, url.search);
	if (answer)
		return new Response(answer.body, {
			status: answer.status,
			headers: { ...MAP_HEADERS, "content-type": "application/json; charset=utf-8" },
		});
	const file = await env.PAGE.fetch(new Request(new URL(path, url.origin)));
	const headers = new Headers(MAP_HEADERS);
	headers.set(
		"content-type",
		path.endsWith(".ts")
			? "text/javascript; charset=utf-8"
			: (file.headers.get("content-type") ?? "text/plain"),
	);
	return new Response(file.body, { status: file.status, headers });
}

const pages = {
	async fetch(request: Request, env: Env): Promise<Response> {
		const known = env as Known;
		const { pathname } = new URL(request.url);
		if ((env.KEY?.length ?? 0) < LEAST)
			return html(
				page(
					"Almost there",
					`<p>This host has no key yet, or one of less than ${LEAST} characters. Set one: <code>pnpm --filter crosstie-host new-key</code></p>`,
				),
				503,
			);
		if (pathname === "/authorize") return authorize(request, known);
		if (["/computer", "/projects", "/sync"].includes(pathname)) return computers(pathname, request, env);
		return browser(pathname, request, known);
	},
};

/** The sign-in for chats names its own address, and that is wherever this runs. */
function providerFor(origin: string) {
	return new OAuthProvider<Env>({
		apiRoute: "/mcp",
		apiHandler: {
			fetch: (request: Request, env: Env, context: ExecutionContext) =>
				keeper(env).mcp(request, (context as unknown as { props: { agent: string } }).props.agent),
		},
		defaultHandler: pages,
		authorizeEndpoint: "/authorize",
		tokenEndpoint: "/token",
		// Claude and ChatGPT say who they are on a page of their own. Others still register here.
		clientIdMetadataDocumentEnabled: true,
		clientRegistrationEndpoint: "/register",
		scopesSupported: ["memory", "offline_access"],
		requiredScopes: ["memory"],
		resourceMetadata: {
			resource: `${origin}/mcp`,
			authorization_servers: [origin],
			resource_name: "Crosstie",
		},
	});
}
const providers = new Map<string, OAuthProvider<Env>>();

export default {
	fetch(request, env, context) {
		const { origin } = new URL(request.url);
		let provider = providers.get(origin);
		if (!provider) {
			provider = providerFor(origin);
			providers.set(origin, provider);
		}
		return provider.fetch(request, env, context);
	},
} satisfies ExportedHandler<Env>;
