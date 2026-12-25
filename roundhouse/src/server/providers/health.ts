// Whether each provider answers, what it has, and which servers are running on this machine.

import { knownProviders } from "../../shared/known.ts";
import type { ErrorCode } from "../../shared/llm.ts";
import type { Provider } from "../../shared/model.ts";
import type { Hub } from "../hub.ts";
import { reached } from "../router/rest.ts";
import { type Listed, ProviderError } from "./adapter.ts";
import { keepListed, refreshCatalog } from "./catalog.ts";
import { address, type ProviderRow } from "./models.ts";

const minute = 60_000;
/** Where local servers listen unless told otherwise. Two of these ports are popular with other programs too. */
const usual = [
	{ port: 11434, id: "ollama", name: "Ollama" },
	{ port: 1234, id: "lm-studio", name: "LM Studio" },
	{ port: 8000, id: "vllm", name: "vLLM", owner: "vllm" },
	{ port: 8080, id: "llama-cpp", name: "llama.cpp", owner: "llamacpp" },
];
/** The engines run their own servers and say themselves how those are. */
const notOurs = "engine";

type Checks = { running: Map<string, Promise<void>>; work: Set<Promise<unknown>> };
const hubs = new WeakMap<Hub, Checks>();
function checks(hub: Hub): Checks {
	let mine = hubs.get(hub);
	if (!mine) {
		mine = { running: new Map(), work: new Set() };
		hubs.set(hub, mine);
		const { work } = mine;
		// The database closes after this, so nothing may still be about to write to it.
		hub.onClose(() => Promise.allSettled(work));
	}
	return mine;
}
function track<T>(hub: Hub, promise: Promise<T>): Promise<T> {
	const { work } = checks(hub);
	work.add(promise);
	const done = () => work.delete(promise);
	promise.then(done, done);
	return promise;
}

/** Asks a provider which models it has. This is also how a key is tested. Throws a ProviderError. */
export async function ask(hub: Hub, at: ReturnType<typeof address>): Promise<Listed[]> {
	const signal = AbortSignal.any([hub.closing, AbortSignal.timeout(at.local ? 5_000 : 20_000)]);
	try {
		if (at.key && new URL(at.baseUrl).hostname === "openrouter.ai")
			await openRouterKey(at.baseUrl, at.key, signal);
		return await hub.adapters[at.protocol].list(at, signal);
	} catch (error) {
		if (signal.aborted) throw new ProviderError("timeout", "It took too long to answer.");
		if (!(error instanceof ProviderError))
			throw new ProviderError("unreachable", "Nothing useful answers at that address.");
		if (at.key) error.message = error.message.replaceAll(at.key, "(the key)");
		throw error;
	}
}

/** OpenRouter shows its list of models to anyone, so the list says nothing about the key. */
async function openRouterKey(baseUrl: string, key: string, signal: AbortSignal) {
	const answer = await fetch(`${baseUrl}/key`, { headers: { authorization: `Bearer ${key}` }, signal });
	await answer.body?.cancel();
	if (answer.status === 401 || answer.status === 403)
		throw new ProviderError("auth", "This key isn't accepted.");
	if (!answer.ok) throw new ProviderError("overloaded", `It answered ${answer.status}.`);
}

/** Writes down that a provider answered, and what it has. */
export function passed(hub: Hub, id: string, listed: Listed[]) {
	const row = hub.db.get<ProviderRow>("SELECT * FROM providers WHERE id = ?", id);
	if (!row) return;
	hub.db.run(
		"UPDATE providers SET health = 'ok', health_note = NULL, checked_at = ? WHERE id = ?",
		hub.now().toISOString(),
		id,
	);
	reached(hub, id);
	if (keepListed(hub, { id, local: !!row.local }, listed)) hub.bus.tell("models");
	hub.bus.tell("providers", id);
}

/** Checks one provider and reads its models again. Asked twice at once, it checks once. Never throws. */
export function check(hub: Hub, id: string): Promise<void> {
	const { running } = checks(hub);
	const already = running.get(id);
	if (already) return already;
	const work = track(
		hub,
		checkNow(hub, id).finally(() => running.delete(id)),
	);
	running.set(id, work);
	return work;
}

async function checkNow(hub: Hub, id: string) {
	const read = () => hub.db.get<ProviderRow>("SELECT * FROM providers WHERE id = ?", id);
	const row = read();
	if (!row || id === notOurs || (row.needs_key && !row.key_sealed)) return;
	let listed: Listed[] | undefined;
	let problem: ProviderError | undefined;
	try {
		listed = await ask(hub, address(hub, row));
	} catch (error) {
		problem = error instanceof ProviderError ? error : new ProviderError("unknown", "The check went wrong.");
	}
	// Someone changed the key or removed the provider while we waited: this answer is about the old one.
	if (hub.closing.aborted || read()?.key_sealed !== row.key_sealed) return;
	if (listed) return passed(hub, id, listed);
	const loading = !!row.local && isLoading(problem!.raw?.status, problem!.raw?.body);
	const busy = problem!.code === "rate_limit" || problem!.code === "overloaded";
	const health = loading ? "loading" : busy ? row.health : problem!.code === "auth" ? "bad_key" : "down";
	hub.db.run(
		"UPDATE providers SET health = ?, health_note = ?, checked_at = ? WHERE id = ?",
		health,
		loading ? null : row.local && problem!.code === "unreachable" ? "Not running." : problem!.message,
		hub.now().toISOString(),
		id,
	);
	if (health !== row.health || !loading) hub.bus.tell("providers", id);
	if (loading) checkSoon(hub, id);
}

/** llama.cpp answers everything with this until its model is in memory, which can take minutes. */
const isLoading = (status: number | undefined, body: unknown) =>
	status === 503 && /loading model/i.test(typeof body === "string" ? body : (JSON.stringify(body) ?? ""));

/** Someone is waiting for that model, so not at the next round but as soon as it is there. */
function checkSoon(hub: Hub, id: string) {
	const timer = setTimeout(() => {
		hub.closing.removeEventListener("abort", stop);
		void check(hub, id);
	}, 1500);
	const stop = () => clearTimeout(timer);
	hub.closing.addEventListener("abort", stop, { once: true });
}

/** Dispatch says how a call went. A call that worked is as good as a check; one that couldn't get in asks for one. */
export function noticed(hub: Hub, id: string, failed?: ErrorCode) {
	if (id === notOurs) return;
	if (!failed) {
		const { changes } = hub.db.run(
			"UPDATE providers SET health = 'ok', health_note = NULL, checked_at = ? WHERE id = ? AND health != 'ok'",
			hub.now().toISOString(),
			id,
		);
		if (changes) hub.bus.tell("providers", id);
	} else if (failed === "auth" || failed === "unreachable" || failed === "overloaded") void check(hub, id);
}

/** Looks for servers on this machine that aren't in the list yet. A port where nothing listens costs nothing. */
export async function look(hub: Hub): Promise<void> {
	const known = new Set(
		hub.db.all<{ url: string }>("SELECT base_url AS url FROM providers").map((row) => row.url),
	);
	await Promise.all(
		usual.map(async ({ port, id, name, owner }) => {
			const baseUrl = `http://127.0.0.1:${port}/v1`;
			if (known.has(baseUrl)) return;
			const says = await probe(baseUrl, hub.closing);
			if (!says || hub.closing.aborted) return;
			const sure = !owner || owner === says.owner;
			const { changes } = hub.db.run(
				"INSERT OR IGNORE INTO providers (id, name, protocol, base_url, local, needs_key) VALUES (?, ?, 'openai', ?, 1, 0)",
				sure ? id : `local-${port}`,
				sure ? name : `Server on port ${port}`,
				baseUrl,
			);
			if (changes) await check(hub, sure ? id : `local-${port}`);
		}),
	);
}

/** Whether a list of models in OpenAI's shape is there. Any other program on that port is left alone. */
async function probe(baseUrl: string, closing: AbortSignal): Promise<{ owner?: string } | null> {
	try {
		const answer = await fetch(`${baseUrl}/models`, {
			signal: AbortSignal.any([closing, AbortSignal.timeout(1500)]),
			redirect: "error",
		});
		if (answer.status === 503 && isLoading(503, (await answer.text()).slice(0, 1000)))
			return { owner: "llamacpp" };
		if (!answer.ok || !answer.headers.get("content-type")?.includes("json")) {
			await answer.body?.cancel();
			return null;
		}
		const list = (await answer.json()) as { object?: unknown; data?: { owned_by?: unknown }[] | null };
		// Ollama without any model says null.
		if (list.object !== "list" || !(list.data === null || Array.isArray(list.data))) return null;
		const owner = list.data?.[0]?.owned_by;
		return { owner: typeof owner === "string" ? owner : undefined };
	} catch {
		return null;
	}
}

/** How long an answer stays good. One that is down is asked every few minutes, on this machine every minute. */
function due(row: ProviderRow, now: number): boolean {
	const age = now - Date.parse(row.checked_at ?? "1970-01-01");
	const health: Provider["health"] = row.health;
	if (row.local) return age >= (health === "ok" ? 2 : 1) * minute - 5_000;
	return age >= (health === "down" ? 3 * minute : 6 * 60 * minute);
}

async function round(hub: Hub, first: boolean) {
	// New prices first, so that what the providers list is filled in from them.
	const fresh = await refreshCatalog(hub).catch(() => false); // without a network the saved one does
	if (hub.closing.aborted) return;
	const now = hub.now().getTime();
	const rows = hub.db.all<ProviderRow>("SELECT * FROM providers WHERE enabled = 1");
	await Promise.all([
		look(hub),
		...rows.filter((row) => first || fresh || due(row, now)).map((row) => check(hub, row.id)),
	]);
}

/** The providers everyone knows, off until they have a key. */
export function addKnown(hub: Hub) {
	for (const { id, name, protocol, baseUrl } of knownProviders)
		hub.db.run(
			"INSERT OR IGNORE INTO providers (id, name, protocol, base_url, enabled) VALUES (?, ?, ?, ?, 0)",
			id,
			name,
			protocol,
			baseUrl,
		);
}

/** The known providers, a look around now, and another every minute until the hub closes. */
export function startProviders(hub: Hub) {
	addKnown(hub);
	const go = (first: boolean) => {
		track(hub, round(hub, first)).catch((error) => {
			if (!hub.closing.aborted) console.error("Checking the providers went wrong:", error);
		});
	};
	go(true);
	const timer = setInterval(go, minute, false);
	timer.unref();
	hub.onClose(() => clearInterval(timer));
}
