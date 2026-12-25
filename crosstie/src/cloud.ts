// Talks to the cloud, which keeps projects for all of someone's computers and chats. ../cloud is what runs there.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { News, type SyncAsked, There } from "./wire.ts";

/** The cloud can't be reached or doesn't want us. The message is for the person. */
export class Away extends Error {
	/** It broke off, so what we sent may have arrived. */
	readonly maybe: boolean;
	constructor(message: string, maybe = false) {
		super(message);
		this.maybe = maybe;
	}
}

type Kept = { url: string; token: string };
const file = (home: string) => join(home, "cloud.json");

/** The cloud this machine is connected to, if any. */
export function cloudOf(home: string): Kept | null {
	try {
		return z
			.object({ url: z.string(), token: z.string() })
			.parse(JSON.parse(readFileSync(file(home), "utf8")));
	} catch {
		return null;
	}
}
function keep(home: string, kept: Kept) {
	mkdirSync(home, { recursive: true, mode: 0o700 });
	const next = `${file(home)}.${process.pid}`;
	writeFileSync(next, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
	renameSync(next, file(home));
}

/** Where it may be: over https, or on this very machine. */
export function addressOf(text: string): string {
	const url = URL.parse(/^https?:\/\//.test(text) ? text : `https://${text}`);
	if (!url || (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)))
		throw new Error(`"${text}" isn't an address that starts with https://.`);
	return url.origin;
}

async function call(url: string, token: string | null, body: unknown, wait: number): Promise<unknown> {
	let answer: Response;
	try {
		answer = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", ...(token && { authorization: `Bearer ${token}` }) },
			body: JSON.stringify(body),
			// It would take the token along to wherever it is sent.
			redirect: "error",
			signal: AbortSignal.timeout(wait),
		});
	} catch (error) {
		const late = (error as Error).name === "TimeoutError";
		throw new Away(late ? "It didn't answer in time." : "There was no connection to it.", late);
	}
	if (answer.status === 401)
		throw new Away(
			token
				? "It doesn't know this computer any more. Connect it again: crosstie cloud ADDRESS"
				: "That code isn't right, or too old. Get a new one from the page of your memory.",
		);
	const said = (await answer.json().catch(() => null)) as { error?: string } | null;
	// It has words for that: it isn't paid for, say.
	if (answer.status === 403 && said?.error) throw new Away(said.error);
	if (!answer.ok || said === null)
		throw new Away(`It answered with an error (${answer.status}). ${said?.error ?? ""}`.trim());
	return said;
}

export async function connectTo(home: string, url: string, code: string, name: string): Promise<void> {
	const answer = await call(`${url}/computer`, null, { code, name }, 15_000);
	const read = z.object({ token: z.string().min(20) }).safeParse(answer);
	if (!read.success) throw new Away("Something else than Crosstie answers at that address.");
	keep(home, { url, token: read.data.token });
}
export const disconnect = (home: string) => rmSync(file(home), { force: true });

export class Cloud {
	readonly #kept: Kept;
	constructor(kept: Kept) {
		this.#kept = kept;
	}
	async #ask<T>(path: string, body: unknown, shape: z.ZodType<T>, wait: number): Promise<T> {
		const read = shape.safeParse(await call(`${this.#kept.url}${path}`, this.#kept.token, body, wait));
		if (!read.success) throw new Away("It is another version of Crosstie. Update both.");
		return read.data;
	}
	sync = (asked: SyncAsked, wait: number): Promise<News> => this.#ask("/sync", asked, News, wait);
	projects = () => this.#ask("/projects", {}, There, 15_000);
}
