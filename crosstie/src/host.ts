// Talks to the host that keeps projects for all of someone's computers and chats. ../host is that host.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

const Asked = z.object({
	/** The project's name there. */
	project: z.string().min(1).max(80),
	/** What of it the asker has: everything up to this number, as long as the epoch is the same. */
	epoch: z.number().int(),
	seq: z.number().int().min(0),
	lines: z.array(z.string()).max(1000),
	repos: z.array(z.object({ id: z.string().min(1).max(1000), name: z.string().min(1).max(200) })).max(200),
	/** Keep the lines only if nobody settled this subject after event number `since`. */
	settles: z.object({ slot: z.string().min(1).max(200), since: z.number().int().min(0) }).optional(),
});
const News = z.object({
	/** False when `settles` said not to keep the lines. */
	kept: z.boolean(),
	epoch: z.number().int(),
	seq: z.number().int(),
	lines: z.array(z.string()),
	repos: z.array(z.object({ id: z.string(), name: z.string() })),
	more: z.boolean(),
});

export { Asked as SyncAsked };
export type SyncAsked = z.infer<typeof Asked>;
export type News = z.infer<typeof News>;
const There = z.array(z.object({ name: z.string(), pieces: z.number() }));

/** The host can't be reached or doesn't want us. The message is for the person. */
export class Away extends Error {}

type Kept = { url: string; token: string };
const file = (home: string) => join(home, "host.json");

/** The host this machine is connected to, if any. */
export function hostOf(home: string): Kept | null {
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

/** Where a host may be: over https, or on this very machine. */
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
		throw new Away(late ? "It didn't answer in time." : "There was no connection to it.");
	}
	if (answer.status === 401)
		throw new Away(
			token
				? "It doesn't know this computer any more. Connect it again: crosstie host ADDRESS"
				: "That isn't the right key.",
		);
	const said = (await answer.json().catch(() => null)) as { error?: string } | null;
	if (!answer.ok || said === null)
		throw new Away(`It answered with an error (${answer.status}). ${said?.error ?? ""}`.trim());
	return said;
}

export async function connectTo(home: string, url: string, key: string, name: string): Promise<void> {
	const answer = await call(`${url}/computer`, null, { key, name }, 15_000);
	const read = z.object({ token: z.string().min(20) }).safeParse(answer);
	if (!read.success) throw new Away("Something else than Crosstie answers at that address.");
	keep(home, { url, token: read.data.token });
}
export const disconnect = (home: string) => rmSync(file(home), { force: true });

export class Host {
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
