// The way in: signing in, paying, and letting chats, computers and browsers use one's own memory.
//
// Everyone has a Durable Object of their own. Whose it is only ever comes from a sign-in: from what we sealed into
// a cookie, a computer's token or a code, or from what a chat's token brings back. Never from an address or a form.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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
import { HEADERS, page, safe } from "./html.ts";
import type { Keeper, Pass } from "./keeper.ts";
import { seal, unseal } from "./seal.ts";
import { checkout, isOn, portal } from "./stripe.ts";

export { Keeper } from "./keeper.ts";

declare global {
	interface Env {
		KEEPER: DurableObjectNamespace<Keeper>;
		OAUTH_KV: KVNamespace;
		PAGE: Fetcher;
		/** Seals cookies, codes and the tokens of computers. */
		SEAL?: string;
		GOOGLE_ID?: string;
		GOOGLE_SECRET?: string;
		STRIPE_KEY?: string;
		STRIPE_PRICE?: string;
		/** As it is shown. */
		PRICE?: string;
		PAYMENTS?: string;
		/** Whoever runs this needn't pay: email addresses, with commas. */
		FREE_FOR?: string;
	}
}
type Known = Env & { OAUTH_PROVIDER: OAuthHelpers };

type Person = { account: string; name: string; free: boolean };
/** What a browser has when someone signed in. The token is looked up, so it can be taken back. */
type Session = { account: string; name: string; token: string };
/** What someone is in the middle of. `asked`: the chat that wants to be let in. */
type Trip = { state: string; verifier: string; asked?: AuthRequest };
/** What a chat's token brings back. */
type Props = { agent: string; account: string };
/** What a computer has, and before that the code that it gets it for. */
type Ticket = { account: string; token: string };

const SESSION = "__Host-crosstie";
const TRIP = "__Host-crosstie-trip";
const HOUR = 3600;
const DAY = 24 * HOUR;
const YEARS = 10 * 365 * DAY;
/** A computer sends at most this much at once. */
const MOST = 8_000_000;

const html = (body: string, status = 200, headers = new Headers()) => {
	for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value);
	return new Response(body, { status, headers });
};
const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: { "cache-control": "no-store" } });
const text = (value: unknown) => (typeof value === "string" ? value : "");
const go = (location: string, headers = new Headers()) => {
	headers.set("location", location);
	return new Response(null, { status: 303, headers });
};
const keeper = (env: Env, account: string) => env.KEEPER.getByName(account);

const cookieOf = (request: Request, name: string) =>
	(request.headers.get("cookie") ?? "")
		.split(/;\s*/)
		.find((one) => one.startsWith(`${name}=`))
		?.slice(name.length + 1);
// Lax: people come back from Google and Stripe with these. Every form is checked for where it came from.
const cookie = (name: string, value: string, age: number) =>
	`${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
/** Sends someone to where they sign in. */
async function signIn(env: Env, origin: string, asked?: AuthRequest, headers = new Headers()) {
	const [state, verifier] = [randomBytes(24).toString("base64url"), randomBytes(32).toString("base64url")];
	const trip: Trip = { state, verifier, ...(asked && { asked }) };
	headers.append("set-cookie", cookie(TRIP, await seal(env.SEAL!, TRIP, trip, HOUR), HOUR));
	const query = new URLSearchParams({
		client_id: env.GOOGLE_ID!,
		redirect_uri: `${origin}/back`,
		response_type: "code",
		scope: "openid email",
		prompt: "select_account",
		state,
		code_challenge: createHash("sha256").update(verifier).digest("base64url"),
		code_challenge_method: "S256",
	});
	return go(`https://accounts.google.com/o/oauth2/v2/auth?${query}`, headers);
}
/** Who came back from there. Null when they said no, or it wasn't us who sent them. */
async function back(request: Request, env: Env, trip: Trip): Promise<Person | null> {
	const { origin, searchParams } = new URL(request.url);
	const hash = (one: string) => createHash("sha256").update(one).digest();
	if (!timingSafeEqual(hash(searchParams.get("state") ?? ""), hash(trip.state))) return null;
	const code = searchParams.get("code");
	if (!code) return null;
	const answer = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		body: new URLSearchParams({
			code,
			code_verifier: trip.verifier,
			redirect_uri: `${origin}/back`,
			grant_type: "authorization_code",
			client_id: env.GOOGLE_ID!,
			client_secret: env.GOOGLE_SECRET!,
		}),
	});
	if (!answer.ok) return null;
	const { id_token } = (await answer.json()) as { id_token?: string };
	// It came from Google itself, over https, for our secret: so its signature needn't be checked as well.
	const said = JSON.parse(Buffer.from(id_token?.split(".")[1] ?? "", "base64url").toString() || "{}");
	if (said.aud !== env.GOOGLE_ID || !/^(?:https:\/\/)?accounts\.google\.com$/.test(said.iss) || !said.sub)
		return null;
	const email = said.email_verified === true ? text(said.email).toLowerCase() : "";
	const free = (env.FREE_FOR ?? "")
		.toLowerCase()
		.split(/[\s,]+/)
		.filter(Boolean);
	return { account: `google-${said.sub}`, name: email || "you", free: free.includes(email) };
}

const button = (action: string, fields: Record<string, string>, label: string, main = false) =>
	`<form method="post" action="${action}">${Object.entries(fields)
		.map(([name, value]) => `<input type="hidden" name="${name}" value="${safe(value)}">`)
		.join("")}<button${main ? ' class="main"' : ""}>${safe(label)}</button></form>`;
const problem = (title: string, body: string, status = 400) =>
	html(page(title, `<p>${safe(body)}</p><p><a href="/">Back to the start</a></p>`), status);

const LOCAL = `<div class="card"><h2>On your computer: free</h2><p>For Claude Code, Codex, Cursor and other programs on that computer. Crosstie sends nothing anywhere.</p>
	<p class="quiet">Chats on the web and on your phone can’t reach it there.</p>
	<p><a href="https://github.com/kaiserarg/grumpy/tree/main/crosstie#start">How to start</a></p></div>`;
const cloudCard = (env: Env, action: string, label: string, note = "") =>
	`<div class="card"><h2>In the cloud${isOn(env) ? `: ${safe(env.PRICE ?? "")}` : ""}</h2><p>For Claude, ChatGPT and other chats on the web and on your phone, and for all your computers.</p>
	<p class="quiet">You can take all of it to your computer at any time.</p>${note}${button(action, {}, label, true)}</div>`;

const landing = (env: Env) =>
	html(
		page(
			"One memory for all your chats",
			`<p>What you decide in one chat is known in all of them. Choose where it is kept. You can change that later.</p>${cloudCard(env, "/signin", "Continue with Google")}${LOCAL}`,
		),
	);
/** For someone who is signed in, and whose memory isn't paid for. */
const start = (env: Env, trip: Trip | null, note = "") =>
	html(
		page(
			"Where should your memory be?",
			`${note && `<p class="warn" role="alert">${safe(note)}</p>`}${
				isOn(env)
					? cloudCard(
							env,
							"/start",
							"Go on to pay",
							trip?.asked ? '<p class="quiet">After that, your chat is connected.</p>' : "",
						)
					: '<p class="warn">The cloud doesn’t take anyone new right now.</p>'
			}${LOCAL}`,
		),
		note ? 400 : 200,
	);

/** Lets the chat in that someone came with, or shows them their memory. */
async function finish(env: Known, account: string, trip: Trip | null, headers = new Headers()) {
	headers.append("set-cookie", cookie(TRIP, "", 0));
	if (!trip?.asked) return go("/connected", headers);
	const about = await env.OAUTH_PROVIDER.describeConsent(trip.asked);
	const agent =
		about.clientName
			.replace(/[\p{C}\s]+/gu, " ")
			.trim()
			.slice(0, 100) || "chat";
	const props: Props = { agent, account };
	const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
		request: trip.asked,
		userId: account,
		metadata: { name: agent, to: about.redirectHost },
		scope: trip.asked.scope,
		props,
	});
	return go(redirectTo, headers);
}

/** A chat asks to be let in: who it is, and then the person signs in. */
async function authorize(request: Request, env: Known): Promise<Response> {
	const oauth = env.OAUTH_PROVIDER;
	try {
		if (request.method !== "POST") {
			const asked = await oauth.parseAuthRequest(request);
			const about = await oauth.describeConsent(asked);
			const { headers, handle } = await oauth.beginConsent(asked);
			return html(
				page(
					`Let ${about.clientName} use your memory?`,
					`<p>It will read and write everything in it: all projects, decisions and pages.</p>
					<p>${about.clientDomain ? `This is <strong>${safe(about.clientDomain)}</strong>.` : `It calls itself ${safe(about.clientName)}. Nobody has checked that.`} You will be sent to <strong>${safe(about.redirectHost)}</strong>.</p>
					${about.redirectIsLoopback ? '<p class="warn">That is an app on this computer. Go on only if you just started this from there.</p>' : ""}
					<form method="post"><input type="hidden" name="handle" value="${safe(handle)}">
					<button class="main" name="answer" value="yes">Continue with Google</button><button name="answer" value="no">Don’t allow</button></form>
					<p class="quiet">So your chat gets to your memory and to nobody else’s.</p>`,
				),
				200,
				headers,
			);
		}
		const form = await request.formData();
		const [handle, answer] = [text(form.get("handle")), text(form.get("answer"))];
		if (answer !== "yes") {
			const { headers } = await oauth.denyConsent(request, handle);
			return new Response(null, { status: 302, headers });
		}
		const { request: asked, headers } = await oauth.approveConsent(request, handle);
		return await signIn(env, new URL(request.url).origin, asked, headers);
	} catch (error) {
		if (error instanceof AuthorizationError && error.redirectTo)
			return Response.redirect(error.redirectTo, 302);
		if (error instanceof AuthorizationError || error instanceof CimdFetchError)
			return problem(
				"This sign-in didn’t work",
				`${error instanceof AuthorizationError ? error.description : "The app that asks couldn’t be checked."} Start again from the app you want to connect.`,
			);
		throw error;
	}
}

const day = (at: string | number) => new Date(at).toISOString().slice(0, 10);
async function connected(env: Known, session: Session, origin: string, code = ""): Promise<Response> {
	const chats = [];
	for (let cursor: string | undefined; ; ) {
		const some = await env.OAUTH_PROVIDER.listUserGrants(session.account, { ...(cursor && { cursor }) });
		chats.push(...some.items);
		cursor = some.cursor;
		if (!cursor) break;
	}
	const mine = keeper(env, session.account);
	const [open, { paid }, passes, projects] = [
		await mine.isOpen(),
		await mine.about(),
		await mine.passes(),
		await mine.projects(),
	];
	const row = (kind: string, id: string, name: string, more: string) =>
		`<li><span>${safe(name)}<small>${safe(more)}</small></span>${button("/disconnect", { kind, id }, "Disconnect")}</li>`;
	const list = (rows: string[], none: string) =>
		rows.length ? `<ul>${rows.join("")}</ul>` : `<p class="quiet">${none}</p>`;
	const those = (kind: Pass["kind"]) =>
		passes
			.filter((pass) => pass.kind === kind)
			.map(({ id, name, made }) => row("pass", String(id), name, `since ${day(made)}`));
	return html(
		page(
			"Your memory",
			`<p class="quiet">Signed in as ${safe(session.name)}. <a href="/">See the map and the pages</a></p>
			${open ? "" : `<div class="card"><p class="warn">It isn’t paid for. You can read it and take it along, but nothing new is kept.</p>${isOn(env) ? button("/start", {}, `Go on for ${env.PRICE ?? ""}`, true) : ""}</div>`}
			<h2>Chats and tools</h2>
			${list(
				chats.map((one) => {
					const { name = "A chat", to = "" } = (one.metadata ?? {}) as { name?: string; to?: string };
					return row("chat", one.id, name, `${to}, since ${day(one.createdAt * 1000)}`);
				}),
				"None yet.",
			)}
			<p class="quiet">To connect one, add <code>${safe(origin)}/mcp</code> as a custom connector there.</p>
			<h2>Computers</h2>
			${list(those("computer"), "None yet.")}
			${
				code
					? `<div class="card"><p>Run this on the computer, within ten minutes. It works once.</p><p><code>crosstie cloud ${safe(origin)}</code></p><p>It asks for this code:</p><p><code>${safe(code)}</code></p></div>`
					: button("/code", {}, "Connect a computer")
			}
			<h2>Browsers</h2>
			${list(those("browser"), "None.")}
			${button("/signout", {}, "Sign out here")}
			<h2>Take it along</h2>
			${list(
				projects.map(
					({ name, pieces }) =>
						`<li><span>${safe(name)}<small>${pieces === 1 ? "1 fact or decision" : `${pieces} facts and decisions`}</small></span><a href="/download?${safe(new URLSearchParams({ project: name }).toString())}">Download</a></li>`,
				),
				"There is nothing yet.",
			)}
			<p class="quiet">On your computer: <code>crosstie import FILE --project NAME</code>. A computer that is connected has a copy of what it shares already.</p>
			${paid ? `<h2>Payment</h2>${button("/pay", {}, "Bills, card, or stop paying")}` : ""}
			<h2>Delete it</h2>
			<form method="post" action="/erase"><label class="check"><input type="checkbox" name="sure" value="yes" required> Delete everything here for good, and disconnect all chats and computers</label><button>Delete</button></form>
			${paid ? '<p class="quiet">This doesn’t stop the payment. Do that above. Your email address and the link to your payment stay, so that you still can.</p>' : ""}`,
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
const NOT_READ = { error: "That can't be read. Is this Crosstie as new as the cloud?" };

async function computers(path: string, request: Request, env: Env): Promise<Response> {
	if (request.method !== "POST") return json({ error: "This is for the crosstie command." }, 405);
	if (path === "/computer") {
		const asked = await read(request, z.object({ code: z.string(), name: z.string().min(1).max(200) }));
		if (!asked) return json(NOT_READ, 400);
		const ticket = await unseal<Ticket>(env.SEAL!, "code", asked.code.trim());
		const token = ticket && (await keeper(env, ticket.account).computer(ticket.token, asked.name));
		if (!token) return json({ error: "That code isn't right, or too old. Get a new one." }, 401);
		return json({ token: await seal(env.SEAL!, "computer", { account: ticket.account, token }, YEARS) });
	}
	const sealed = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
	const ticket = await unseal<Ticket>(env.SEAL!, "computer", sealed);
	if (!ticket || !(await keeper(env, ticket.account).knows("computer", ticket.token)))
		return json({ error: "This computer isn't connected." }, 401);
	const mine = keeper(env, ticket.account);
	if (path === "/projects") return json(await mine.projects());
	const asked = await read(request, SyncAsked);
	if (!asked) return json(NOT_READ, 400);
	try {
		return json(await mine.sync(asked));
	} catch (error) {
		// For whoever is at that computer: it isn't paid for, or a name can't be used.
		return json({ error: (error as Error).message.replace(/^Error: /, "") }, 403);
	}
}

async function browser(path: string, request: Request, env: Known): Promise<Response> {
	const url = new URL(request.url);
	const { origin } = url;
	const posted = request.method === "POST";
	// So no other site can press a button here for someone who is signed in.
	if (posted && request.headers.get("origin") !== origin)
		return new Response("From elsewhere", { status: 403 });
	const form = posted ? await request.formData() : new FormData();
	const trip = await unseal<Trip>(env.SEAL!, TRIP, cookieOf(request, TRIP));

	if (path === "/signin" && posted) return signIn(env, origin);
	if (path === "/back") {
		const who = trip && (await back(request, env, trip));
		if (!who)
			return problem(
				"You aren’t signed in",
				"It was cancelled, or took too long. Start again from where you came.",
			);
		const { account, name, free } = who;
		const mine = keeper(env, account);
		const session: Session = { account, name, token: await mine.enter(browserOf(request), free) };
		const headers = new Headers({
			"set-cookie": cookie(SESSION, await seal(env.SEAL!, SESSION, session, 30 * DAY), 30 * DAY),
		});
		if (!(await mine.isOpen()) && !(await mine.projects()).length) return go("/start", headers);
		return finish(env, account, trip, headers);
	}
	const sealed = await unseal<Session>(env.SEAL!, SESSION, cookieOf(request, SESSION));
	const session =
		sealed && (await keeper(env, sealed.account).knows("browser", sealed.token)) ? sealed : null;
	if (!session) {
		if (path.startsWith("/api/")) return json({ error: "Sign in again: open this page anew." }, 401);
		return ["/", "/connected", "/start", "/paid"].includes(path)
			? landing(env)
			: new Response("Not found", { status: 404 });
	}
	const mine = keeper(env, session.account);

	if (path === "/start") {
		if (await mine.isOpen()) return finish(env, session.account, trip);
		if (!posted || !isOn(env)) return start(env, trip);
		const { id, url } = await checkout(env, origin);
		await mine.begin(id);
		return go(url);
	}
	if (path === "/paid")
		return (await mine.isOpen())
			? finish(env, session.account, trip)
			: start(env, trip, "Stripe hasn’t said yet that it is paid. Open this page again in a moment.");
	if (path === "/pay" && posted) {
		const { paid } = await mine.about();
		return paid && isOn(env) ? go((await portal(env, paid.customer, origin)).url) : go("/connected");
	}
	if (path === "/code" && posted) {
		const ticket: Ticket = { account: session.account, token: await mine.pass("code", "code") };
		return connected(env, session, origin, await seal(env.SEAL!, "code", ticket, 600));
	}
	if (path === "/erase" && posted) {
		if (form.get("sure") !== "yes") return go("/connected");
		for (;;) {
			const { items } = await env.OAUTH_PROVIDER.listUserGrants(session.account);
			if (!items.length) break;
			for (const { id } of items) await env.OAUTH_PROVIDER.revokeGrant(id, session.account);
		}
		await mine.erase();
		return go("/", new Headers({ "set-cookie": cookie(SESSION, "", 0) }));
	}
	if (path === "/signout" && posted) {
		await mine.end(session.token);
		return go("/", new Headers({ "set-cookie": cookie(SESSION, "", 0) }));
	}
	if (path === "/disconnect" && posted) {
		const id = text(form.get("id"));
		if (form.get("kind") === "chat") await env.OAUTH_PROVIDER.revokeGrant(id, session.account);
		else await mine.end(Number(id));
		return go("/connected");
	}
	if (path === "/connected") return connected(env, session, origin);
	if (request.method !== "GET") return json({ error: "This only shows things." }, 405);
	if (path === "/download") {
		const project = url.searchParams.get("project") ?? "";
		const lines = await mine.lines(project);
		if (lines === null) return new Response("Not found", { status: 404 });
		const name = project.replace(/[^\w.-]+/g, "-");
		return new Response(lines, {
			headers: {
				...MAP_HEADERS,
				"content-type": "application/jsonl; charset=utf-8",
				"content-disposition": `attachment; filename="${name}.jsonl"`,
			},
		});
	}
	if (path === "/api/changes") {
		// A line that stays open would keep the memory awake, and that is what costs. So the page asks again.
		const mark = await mine.mark(url.searchParams.get("project") ?? "");
		const last = request.headers.get("last-event-id");
		const news = last !== null && last !== mark ? "data: changed\n" : "";
		return new Response(`retry: 20000\nid: ${mark}\n${news}\n`, {
			headers: { ...MAP_HEADERS, "content-type": "text/event-stream" },
		});
	}
	const answer = await mine.map(path, url.search);
	if (answer)
		return new Response(answer.body, {
			status: answer.status,
			headers: { ...MAP_HEADERS, "content-type": "application/json; charset=utf-8" },
		});
	const file = await env.PAGE.fetch(new Request(new URL(path, origin)));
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
		if ((env.SEAL?.length ?? 0) < 32 || !env.GOOGLE_ID || !env.GOOGLE_SECRET)
			return html(
				page("Almost there", "<p>This isn’t set up yet. What is missing is in crosstie/cloud/README.md.</p>"),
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
			fetch(request: Request, env: Env, context: ExecutionContext) {
				const { agent, account } = (context as unknown as { props: Props }).props;
				return keeper(env, account).mcp(request, agent);
			},
		},
		defaultHandler: pages,
		authorizeEndpoint: "/authorize",
		tokenEndpoint: "/token",
		// Claude and ChatGPT say who they are on a page of their own. Others still register here.
		clientIdMetadataDocumentEnabled: true,
		clientRegistrationEndpoint: "/register",
		scopesSupported: ["memory", "offline_access"],
		requiredScopes: ["memory"],
		// Who uses their memory once in three months stays connected.
		refreshTokenTTL: 90 * DAY,
		refreshTokenIdleTTL: 90 * DAY,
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
