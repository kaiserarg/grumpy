// Adding, turning on and removing providers, and their keys.
import { knownProviders } from "../../shared/known.ts";
import { type NewKey, type NewProvider, type Provider } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { wake } from "../router/rest.ts";
import { ProviderError } from "./adapter.ts";
import { ask, passed } from "./health.ts";
import { address, type ProviderRow, providers } from "./models.ts";

/** Something a person should read and can act on. */
export class Problem extends Error {
	status: 400 | 404 | 409 | 502;
	constructor(status: Problem["status"], message: string) {
		super(message);
		this.status = status;
	}
}

export function provider(hub: Hub, id: string): { row: ProviderRow; shown: Provider } {
	const row = hub.db.get<ProviderRow>("SELECT * FROM providers WHERE id = ?", id);
	const shown = providers(hub).find((one) => one.id === id);
	if (!row || !shown) throw new Problem(404, "There is no such provider.");
	return { row, shown };
}

/** Keys that are already in this process's environment. Only their names leave here, and nothing uses them unasked. */
export function offers(hub: Hub): { provider: string; variable: string }[] {
	const waiting = new Set(providers(hub).flatMap((one) => (one.hasKey ? [] : [one.id])));
	return knownProviders.flatMap(({ id, variables }) => {
		const variable = variables.find((name) => process.env[name]?.trim());
		return variable && waiting.has(id) ? [{ provider: id, variable }] : [];
	});
}

/** Tries the key first, and keeps it only when the provider takes it. The old one stays until then. */
export async function setKey(hub: Hub, id: string, given: NewKey): Promise<Provider> {
	const { row } = provider(hub, id);
	let key: string | undefined;
	if ("key" in given) key = given.key.trim();
	else {
		const known = knownProviders.find((one) => one.id === id);
		if (known?.variables.some((name) => name === given.variable)) key = process.env[given.variable]?.trim();
		if (!key) throw new Problem(400, "That variable isn't set where the hub was started.");
	}
	if (!/^[\x21-\x7e]+$/.test(key)) throw new Problem(400, "A key has no spaces or special characters in it.");
	safeWithKey(row.base_url);
	const listed = await tryIt(row.name, () => ask(hub, { ...address(hub, row), key }));
	if (!listed.length && !row.local)
		throw new Problem(502, `${row.name} answered, but listed no models for this key.`);
	provider(hub, id); // it could have been removed while we waited
	hub.db.run(
		"UPDATE providers SET key_sealed = ?, enabled = 1 WHERE id = ?",
		hub.secrets.seal(key, `provider:${id}`),
		id,
	);
	wake(hub, id);
	passed(hub, id, listed);
	return provider(hub, id).shown;
}

export function forgetKey(hub: Hub, id: string): Provider {
	const { row } = provider(hub, id);
	hub.db.run(
		"UPDATE providers SET key_sealed = NULL, health = 'unknown', health_note = NULL, enabled = ? WHERE id = ?",
		row.needs_key ? 0 : row.enabled,
		id,
	);
	hub.bus.tell("providers", id);
	return provider(hub, id).shown;
}

export function changeProvider(hub: Hub, id: string, change: { enabled?: boolean; name?: string }): Provider {
	const { row, shown } = provider(hub, id);
	if (change.enabled && shown.needsKey && !shown.hasKey)
		throw new Problem(409, `${row.name} needs a key first.`);
	hub.db.run(
		"UPDATE providers SET enabled = ?, name = ? WHERE id = ?",
		+(change.enabled ?? shown.enabled),
		change.name ?? row.name,
		id,
	);
	hub.bus.tell("providers", id);
	return provider(hub, id).shown;
}

/** Any address that speaks OpenAI's protocol. It has to answer before it is added. */
export async function addProvider(hub: Hub, given: NewProvider): Promise<Provider> {
	const url = readAddress(given.baseUrl);
	const key = given.key?.trim() || null;
	if (key) safeWithKey(url.href);
	const base = url.href.replace(/\/+$/, "");
	// People paste the address with and without /v1.
	const tries = /\/v\d+\w*(\/|$)/.test(url.pathname) ? [base] : [`${base}/v1`, base];
	const taken = providers(hub).find((one) => tries.includes(one.baseUrl));
	if (taken) throw new Problem(409, `${taken.name} already has that address.`);
	const local = isThisMachine(url.hostname);
	const id = freeId(hub, given.name);
	let first: unknown;
	for (const baseUrl of tries) {
		try {
			const listed = await tryIt(given.name, () =>
				ask(hub, { provider: id, protocol: "openai", baseUrl, key, local }),
			);
			hub.db.run(
				"INSERT INTO providers (id, name, protocol, base_url, local, needs_key, key_sealed) VALUES (?, ?, 'openai', ?, ?, ?, ?)",
				id,
				given.name,
				baseUrl,
				+local,
				+!!key,
				key && hub.secrets.seal(key, `provider:${id}`),
			);
			passed(hub, id, listed);
			return provider(hub, id).shown;
		} catch (error) {
			first ??= error;
		}
	}
	throw first;
}

export function removeProvider(hub: Hub, id: string) {
	const { row, shown } = provider(hub, id);
	if (knownProviders.some((one) => one.id === id))
		throw new Problem(409, `${row.name} stays in the list. Remove its key, or turn it off.`);
	if (id === "engine") throw new Problem(409, "This is the hub's own engine. Remove its models instead.");
	if (foundByItself(shown) && shown.health === "ok")
		throw new Problem(409, `${row.name} is running, so it would be found again. Turn it off instead.`);
	hub.db.run("DELETE FROM providers WHERE id = ?", id);
	hub.bus.tell("providers", id);
	hub.bus.tell("models");
}

const foundByItself = (one: Provider) =>
	one.local && /^http:\/\/127\.0\.0\.1:(11434|1234|8000|8080)\/v1$/.test(one.baseUrl);

async function tryIt<T>(name: string, work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (!(error instanceof ProviderError)) throw error;
		if (error.code === "auth")
			throw new Problem(
				400,
				`${name} didn't accept this key. Check that all of it was copied, and that it wasn't removed.`,
			);
		throw new Problem(502, `${name} couldn't be checked. ${error.message}`);
	}
}

function readAddress(text: string): URL {
	const url = URL.parse(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`);
	if (!url || !/^https?:$/.test(url.protocol)) throw new Problem(400, "That isn't a web address.");
	if (url.username || url.password || url.search || url.hash)
		throw new Problem(400, "Leave the sign-in, ? and # out of the address. A key has its own field.");
	if (url.hostname === "localhost") url.hostname = "127.0.0.1";
	return url;
}

const isThisMachine = (host: string) => /^127\.\d+\.\d+\.\d+$|^\[::1\]$/.test(host);

/** Without https, anyone on the way can read a key. At home and on this machine that is a person's own call. */
function safeWithKey(address: string) {
	const { protocol, hostname } = new URL(address);
	const home = /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$|^\[::1\]$|\.local$|^[^.:[\]]+$/;
	if (protocol !== "https:" && !home.test(hostname))
		throw new Problem(400, "Use https for this address, or the key could be read on its way there.");
}

function freeId(hub: Hub, name: string): string {
	const start =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "")
			.slice(0, 40) || "server";
	const taken = new Set([...providers(hub).map((one) => one.id), "engine", "auto"]);
	let id = start;
	for (let count = 2; taken.has(id); count++) id = `${start}-${count}`;
	return id;
}
