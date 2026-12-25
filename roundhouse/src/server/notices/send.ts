// Takes one notice to this machine's notifications, or to an address a person gave.
import { execFile } from "node:child_process";
import { basename } from "node:path";
import { promisify } from "node:util";
import type { PushAddress } from "../../shared/notices.ts";
import { cleanEnv } from "../engines/process.ts";
import { which } from "../engines/recipe.ts";

export type Notice = { title: string; text: string };

const run = promisify(execFile);

/** Why this machine can't show a notification, or null when it can. */
export function hereMissing(env = process.env, platform = process.platform): string | null {
	if (platform === "darwin") return null;
	if (platform !== "linux") return "Not built for this system yet.";
	if (!env.DBUS_SESSION_BUS_ADDRESS && !env.DISPLAY && !env.WAYLAND_DISPLAY)
		return "The hub wasn't started from a desktop, so there is nowhere to show them.";
	return which("notify-send") ? null : "It needs notify-send. Install libnotify, then open this page again.";
}

/** The program and its arguments. Text from tasks is only ever an argument, never part of a script. */
export function hereCommand({ title, text }: Notice, platform = process.platform): [string, string[]] {
	if (platform === "darwin")
		return [
			"/usr/bin/osascript",
			[
				"-e",
				"on run argv",
				"-e",
				"display notification (item 2 of argv) with title (item 1 of argv)",
				"-e",
				"end run",
				"--",
				title,
				text,
			],
		];
	// The body may be read as markup, so a title with a tag in it must not become one.
	return ["notify-send", ["--app-name=Roundhouse", "--", title, tagless(text)]];
}

export async function showHere(notice: Notice, signal: AbortSignal) {
	const [command, args] = hereCommand(notice);
	const { DISPLAY, WAYLAND_DISPLAY, DBUS_SESSION_BUS_ADDRESS } = process.env;
	const desktop = Object.fromEntries(
		Object.entries({ DISPLAY, WAYLAND_DISPLAY, DBUS_SESSION_BUS_ADDRESS }).filter((pair) => pair[1]),
	) as Record<string, string>;
	await run(command, args, { timeout: 10_000, signal, env: cleanEnv(desktop) }).catch((error: Error) => {
		throw new Error(`${basename(command)} didn't work: ${error.message.split("\n").at(-1)?.slice(0, 200)}`);
	});
}

const tagless = (text: string) =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** What each service takes, from its public documentation. */
export function pushRequest({ kind, address }: PushAddress, { title, text }: Notice) {
	if (kind === "slack") return { url: address, body: { text: tagless(`${title}\n${text}`) } };
	if (kind === "discord")
		// Nobody is called by an @everyone in a task's title.
		return {
			url: address,
			body: { content: `${title}\n${text}`.slice(0, 2000), allowed_mentions: { parse: [] } },
		};
	// ntfy takes JSON at its root, with the topic inside. As headers, the title could only be plain ASCII.
	const url = new URL(address);
	const parts = url.pathname.split("/").filter(Boolean);
	const topic = parts.pop() ?? "";
	url.pathname = `/${parts.join("/")}`;
	return { url: url.href, body: { topic, title, message: text } };
}

/** Throws an Error with a sentence. Never with the address, because it works like a password. */
export async function push(to: PushAddress, notice: Notice, signal: AbortSignal) {
	const { url, body } = pushRequest(to, notice);
	const { host } = new URL(url);
	const answer = await fetch(url, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
		redirect: "manual",
		signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
	}).catch(() => {
		throw new Unreachable(`${host} didn't answer.`);
	});
	await answer.body?.cancel().catch(() => {});
	if (answer.ok) return;
	const said = `${host} answered ${answer.status}.`;
	if (answer.status === 429 || answer.status >= 500) throw new Unreachable(said);
	throw new Error(`${said} Is the address still right?`);
}
/** Worth another try later. */
export class Unreachable extends Error {}
