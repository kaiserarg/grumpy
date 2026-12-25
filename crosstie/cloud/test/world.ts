// The cloud as it runs at Cloudflare, on this machine and without the internet, and the ways in to it.

import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Response as Answer, convertV4MiniflareOptions, Miniflare, type V4MiniflareOptions } from "miniflare";
import { unstable_getMiniflareWorkerOptions as optionsOf } from "wrangler";
import { Outside } from "./outside.ts";

const root = join(import.meta.dirname, "..");

/** Who the real ones say they are, as their pages said on 2026-12-25. */
const APPS: Record<string, object> = {
	"https://claude.ai/oauth/mcp-oauth-client-metadata": {
		client_id: "https://claude.ai/oauth/mcp-oauth-client-metadata",
		client_name: "Claude",
		client_uri: "https://claude.ai",
		redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
		grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
		response_types: ["code"],
		token_endpoint_auth_method: "none",
	},
	"https://chatgpt.com/oauth/client.json": {
		client_id: "https://chatgpt.com/oauth/client.json",
		client_uri: "https://chatgpt.com/",
		redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
		client_name: "ChatGPT",
		token_endpoint_auth_method: "private_key_jwt",
		token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
		grant_types: ["authorization_code", "refresh_token", "urn:ietf:params:oauth:grant-type:jwt-bearer"],
		response_types: ["code"],
		token_endpoint_auth_signing_alg: "RS256",
		jwks_uri: "https://chatgpt.com/oauth/jwks.json",
	},
};
export const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const CHATGPT = "https://chatgpt.com/oauth/client.json";

export type World = {
	url: string;
	folder: string;
	outside: Outside;
	/** Stops it and starts it again with what it had written. */
	restart(): Promise<void>;
	/** Not there for a while, on the same address. */
	stop(): Promise<void>;
	/** Goes on a day later: whatever Stripe said last was then. */
	dayAfter(): Promise<void>;
	close(): Promise<void>;
};
export const SET = {
	SEAL: "only-for-tests-0123456789-0123456789",
	GOOGLE_ID: "google-app",
	GOOGLE_SECRET: "google-secret",
	STRIPE_KEY: "sk_test_0123",
	STRIPE_PRICE: "price_1",
};

export async function world(set: Record<string, string> = SET): Promise<World> {
	const folder = mkdtempSync(join(tmpdir(), "crosstie-cloud-"));
	const outside = new Outside();
	const { workerOptions } = optionsOf(join(root, "wrangler.jsonc"));
	let port = 0;
	const start = async () => {
		const host = new Miniflare(
			convertV4MiniflareOptions({
				...workerOptions,
				name: "crosstie",
				rootPath: root,
				modulesRoot: join(root, "dist/worker"),
				modules: [{ type: "ESModule", path: join(root, "dist/worker/index.js") }],
				bindings: { ...(workerOptions.bindings as Record<string, string>), ...set },
				host: "127.0.0.1",
				port,
				resourcePersistencePath: folder,
				outboundService: async (request: Request) => {
					const app = APPS[request.url];
					if (app) return Answer.json(app);
					const { status, body } = await outside.answer(request);
					return new Answer(typeof body === "string" ? body : JSON.stringify(body), { status });
				},
			} as unknown as V4MiniflareOptions),
		);
		port = Number((await host.ready).port);
		return host;
	};
	let host: Miniflare | null = await start();
	const stop = async () => {
		await host?.dispose();
		host = null;
	};
	const restart = async () => {
		await stop();
		host = await start();
	};
	return {
		url: `http://127.0.0.1:${port}`,
		folder,
		outside,
		restart,
		stop,
		async dayAfter() {
			await stop();
			for (const file of readdirSync(folder, { recursive: true, encoding: "utf8" })) {
				if (!file.endsWith(".sqlite")) continue;
				const db = new DatabaseSync(join(folder, file));
				if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'about'").get())
					db.exec(
						"UPDATE about SET json = json_set(json, '$.paid.asked', 0) WHERE json ->> '$.paid' IS NOT NULL",
					);
				db.close();
			}
			await restart();
		},
		async close() {
			await stop();
			rmSync(folder, { recursive: true, force: true });
		},
	};
}

/** Someone's browser: it keeps cookies, and says where a form came from. */
export class Browser {
	readonly #at: World;
	readonly cookies = new Map<string, string>();
	constructor(at: World) {
		this.#at = at;
	}
	async go(path: string, form?: Record<string, string>, origin = this.#at.url) {
		const url = new URL(path, this.#at.url);
		const answer = await fetch(url, {
			redirect: "manual",
			headers: {
				cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
				...(form && { origin }),
			},
			...(form && { method: "POST", body: new URLSearchParams(form) }),
		});
		for (const one of answer.headers.getSetCookie()) {
			const [, name, value] = /^([^=]+)=([^;]*)/.exec(one)!;
			if (value && !/max-age=0/i.test(one)) this.cookies.set(name!, value);
			else this.cookies.delete(name!);
		}
		return { status: answer.status, to: answer.headers.get("location"), html: await answer.text(), answer };
	}
	/** Goes where it is sent, signs in on the way as that person, and stops at a page or somewhere else. */
	async follow(first: Promise<{ status: number; to: string | null; html: string }>, who: string) {
		let now = await first;
		for (let steps = 0; now.to && steps < 10; steps++) {
			const next = this.#at.outside.visit(now.to, who) ?? now.to;
			if (!next.startsWith("/") && !next.startsWith(this.#at.url)) return { ...now, to: next };
			now = await this.go(next);
		}
		return now;
	}
	signIn = (who: string) => this.follow(this.go("/signin", {}), who);
}

const fields = (html: string) =>
	Object.fromEntries(
		[...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(([, name, value]) => [name!, value!]),
	);
export type SignIn = { client: string; redirect: string; name?: string };

/** What a person does on the page where they let a chat in. Gives the page, and where they get to. */
export async function allow(
	at: World,
	asked: SignIn & { challenge: string },
	who: string,
	answer = "yes",
	browser = new Browser(at),
) {
	const query = new URLSearchParams({
		response_type: "code",
		client_id: asked.client,
		redirect_uri: asked.redirect,
		code_challenge: asked.challenge,
		code_challenge_method: "S256",
		scope: "memory",
		state: "s1",
		resource: `${at.url}/mcp`,
	});
	const shown = await browser.go(`/authorize?${query}`);
	const end = await browser.follow(
		browser.go(`/authorize?${query}`, { handle: fields(shown.html).handle ?? "", answer }),
		who,
	);
	return { shown, end, browser };
}
export async function register(url: string, name: string, redirect: string): Promise<string> {
	const answer = await fetch(`${url}/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			client_name: name,
			redirect_uris: [redirect],
			token_endpoint_auth_method: "none",
		}),
	});
	return ((await answer.json()) as { client_id: string }).client_id;
}
/** All of the way in: gives the tokens. */
export async function tokens(at: World, app: SignIn, who: string) {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	const { end } = await allow(at, { ...app, challenge }, who);
	const code = new URL(end.to!).searchParams.get("code")!;
	return ask(at, {
		grant_type: "authorization_code",
		code,
		client_id: app.client,
		redirect_uri: app.redirect,
		code_verifier: verifier,
		resource: `${at.url}/mcp`,
	});
}
export async function ask(at: World, given: Record<string, string>) {
	const answer = await fetch(`${at.url}/token`, { method: "POST", body: new URLSearchParams(given) });
	return (await answer.json()) as { access_token: string; refresh_token: string; error?: string };
}
export async function chat(url: string, token: string) {
	const client = new Client({ name: "test", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(`${url}/mcp`), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const { content, isError } = await client.callTool({ name, arguments: args });
		return { text: (content as { text: string }[])[0]!.text, wrong: isError === true };
	};
	return { client, call };
}
export const APP = {
	claude: { client: CLAUDE, redirect: "https://claude.ai/api/mcp/auth_callback" },
	chatgpt: { client: CHATGPT, redirect: "https://chatgpt.com/connector_platform_oauth_redirect" },
};
/** Signed in as that person, from that chat. */
export const signed = async (at: World, app: keyof typeof APP, who: string) =>
	chat(at.url, (await tokens(at, APP[app], who)).access_token);
/** Someone who signed in and paid. */
export async function person(at: World, who: string) {
	const browser = new Browser(at);
	await browser.signIn(who);
	const { status, html } = await browser.follow(browser.go("/start", {}), who);
	if (status !== 200 || !html.includes("Your memory")) throw new Error(html);
	return browser;
}
/** What someone copies from their page to a computer. */
export async function codeOf(browser: Browser): Promise<string> {
	return /<code>([\w-]{60,})<\/code>/.exec((await browser.go("/code", {})).html)![1]!;
}
