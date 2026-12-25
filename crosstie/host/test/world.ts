// A host as it runs at Cloudflare, on this machine and without the internet, and the ways in to it.

import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { Response as Answer, convertV4MiniflareOptions, Miniflare, type V4MiniflareOptions } from "miniflare";
import { unstable_getMiniflareWorkerOptions as optionsOf } from "wrangler";

export const KEY = "a-key-only-for-tests-0123456789";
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
	/** Stops it and starts it again with what it had written. */
	restart(): Promise<void>;
	/** Not there for a while, on the same address. */
	stop(): Promise<void>;
	close(): Promise<void>;
};

export async function world(key: string | undefined = KEY): Promise<World> {
	const folder = mkdtempSync(join(tmpdir(), "crosstie-host-"));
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
				bindings: { ...(workerOptions.bindings as Record<string, string>), ...(key && { KEY: key }) },
				host: "127.0.0.1",
				port,
				resourcePersistencePath: folder,
				outboundService: (request: { url: string }) =>
					APPS[request.url] ? Answer.json(APPS[request.url]) : new Answer("Not found", { status: 404 }),
			} as V4MiniflareOptions),
		);
		port = Number((await host.ready).port);
		return host;
	};
	let host: Miniflare | null = await start();
	return {
		url: `http://127.0.0.1:${port}`,
		folder,
		async stop() {
			await host?.dispose();
			host = null;
		},
		async restart() {
			await host?.dispose();
			host = await start();
		},
		async close() {
			await host?.dispose();
			rmSync(folder, { recursive: true, force: true });
		},
	};
}

const fields = (html: string) =>
	Object.fromEntries(
		[...html.matchAll(/name="(\w+)" value="([^"]*)"/g)].map(([, name, value]) => [name!, value!]),
	);
export type SignIn = { client: string; redirect: string; name?: string };

/** What a person does on the page where they let a chat in. Gives where they are sent. */
export async function allow(url: string, asked: SignIn & { challenge: string }, key = KEY, answer = "yes") {
	const query = new URLSearchParams({
		response_type: "code",
		client_id: asked.client,
		redirect_uri: asked.redirect,
		code_challenge: asked.challenge,
		code_challenge_method: "S256",
		scope: "memory",
		state: "s1",
		resource: `${url}/mcp`,
	});
	const shown = await fetch(`${url}/authorize?${query}`, { redirect: "manual" });
	const html = await shown.text();
	const cookie = shown.headers
		.getSetCookie()
		.map((one) => one.split(";")[0])
		.join("; ");
	const sent = await fetch(`${url}/authorize?${query}`, {
		method: "POST",
		redirect: "manual",
		headers: { cookie, origin: url },
		body: new URLSearchParams({ handle: fields(html).handle ?? "", key, answer }),
	});
	return { shown, html, sent, to: sent.headers.get("location"), after: await sent.text() };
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
export async function tokens(url: string, who: SignIn) {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	const { to } = await allow(url, { ...who, challenge });
	const code = new URL(to!).searchParams.get("code")!;
	const answer = await fetch(`${url}/token`, {
		method: "POST",
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			client_id: who.client,
			redirect_uri: who.redirect,
			code_verifier: verifier,
			resource: `${url}/mcp`,
		}),
	});
	return (await answer.json()) as { access_token: string; refresh_token: string };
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
/** Signed in as Claude would be. */
export const claude = async (url: string) =>
	chat(
		url,
		(await tokens(url, { client: CLAUDE, redirect: "https://claude.ai/api/mcp/auth_callback" })).access_token,
	);
export const chatgpt = async (url: string) =>
	chat(
		url,
		(
			await tokens(url, {
				client: CHATGPT,
				redirect: "https://chatgpt.com/connector_platform_oauth_redirect",
			})
		).access_token,
	);
