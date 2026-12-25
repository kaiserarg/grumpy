// Keeps keys and passwords out of what goes to a cloud model. Each is swapped for a marker, and swapped back in what
// the model says and in the tools it calls. A marker depends only on the secret and this hub, so the same conversation
// always looks the same to the provider and its prompt cache keeps working.
import { createHmac } from "node:crypto";
import type { Message, Part, RunRequest } from "../shared/llm.ts";
import type { SecretsMode } from "../shared/settings.ts";
import type { Hub } from "./hub.ts";
import type { AdapterEvent } from "./providers/adapter.ts";
import { token } from "./secrets.ts";

const prefix = "RH_SECRET_";
const marker = /RH_SECRET_[0-9a-f]{12}/g;

/**
 * Shapes that are keys and hardly ever anything else. A `secret` group is the part to hide, where it isn't all.
 * Files and web pages choose what is searched here, so no shape may read the same stretch again from each of its
 * places: 100 kB written for that would stop the hub for minutes. attacks.test.ts tries it.
 */
const shapes: [kind: string, shape: RegExp][] = [
	[
		"private key",
		/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----(?:(?:[^-]|-(?!----)){1,20000}?-----END (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----|(?:\s+[A-Za-z0-9+/=]{40,})+)/g,
	],
	["key of this hub", /\brh-[\w-]{32}(?![\w-])/g],
	["Anthropic key", /\bsk-ant-[\w-]{20,}/g],
	["OpenRouter key", /\bsk-or-[\w-]{20,}/g],
	["OpenAI key", /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}/g],
	["Google key", /\bAIza[\w-]{35}|\bGOCSPX-[\w-]{20,}|\bya29\.[\w-]{20,}/g],
	["AWS key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
	[
		"AWS key",
		/aws_?(?:secret_?)?(?:access_?key|session_?token)\w{0,40}["']?\s*[=:]\s*["']?(?<secret>[A-Za-z0-9/+=]{40,})/gi,
	],
	["GitHub token", /\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{40,}/g],
	["GitLab token", /\bgl(?:pat|ptt|dt|rt|cbt|oas)-[\w-]{20,}/g],
	["Slack token", /\bxox[abeoprs]-[\w-]{10,}|\bxapp-[\w-]{20,}/g],
	["Stripe key", /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9+/=]{24,}/g],
	["npm token", /\bnpm_[A-Za-z0-9]{36}\b/g],
	["PyPI token", /\bpypi-AgE[\w-]{50,}/g],
	["Hugging Face token", /\bhf_[A-Za-z0-9]{30,}/g],
	["API key", /\b(?:gsk|xai|dop_v1|doo_v1|sbp|lin_api|ntn|pplx|r8|fw)[_-][A-Za-z0-9]{24,}/g],
	["SendGrid key", /\bSG\.[\w-]{16,}\.[\w-]{30,}/g],
	["age key", /\bAGE-SECRET-KEY-1[A-Z0-9]{50,}/g],
	["Azure key", /\b(?:AccountKey|SharedAccessKey)=(?<secret>[A-Za-z0-9+/]{40,}={0,2})/g],
	["signed token", /(?<![\w-])eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{16,}/g],
	[
		"password in an address",
		/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'<>]{0,100}:(?<secret>[^\s/@"'<>${}*]{4,200})@/gi,
	],
	[
		"sign-in header",
		/\bAuthorization["']?\s*[:=]\s*["']?(?:Bearer|Basic|token)\s+(?<secret>[\w.~+/=-]{16,})/gi,
	],
	[
		"value in .env",
		/^[ \t]*(?:export[ \t]+)?(?<name>[A-Z0-9_]{3,100})[ \t]*=[ \t]*["']?(?<secret>[^\s"'`#$(){}<>\\]{8,})/gm,
	],
];

/** The names in a .env file that say that the value is one. */
const secretName = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIALS?|APIKEY)(?:_|$)/;

/** Where only the place says that it is a secret, the value has to look like one too: digits and letters, no path. */
function looksSecret(kind: string, value: string) {
	if (value.includes(prefix)) return false;
	if (kind === "OpenAI key") return /\d/.test(value);
	if (kind !== "value in .env" && kind !== "password in an address") return true;
	return (
		/\d/.test(value) && /[A-Za-z]/.test(value) && !/^(\.{0,2}\/|~|https?:|[a-z]+[-_]?\d{1,2}$)/i.test(value)
	);
}

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

function* find(text: string): Generator<{ kind: string; secret: string }> {
	for (const [kind, shape] of shapes)
		for (const match of text.matchAll(shape)) {
			const secret = match.groups?.secret ?? match[0].trimEnd();
			const { name } = match.groups ?? {};
			if (name !== undefined && !secretName.test(name)) continue;
			if (looksSecret(kind, secret)) yield { kind, secret };
		}
}

/** For text that leaves for somewhere nothing comes back from, so there is nothing to put back. */
export function withoutSecrets(text: string): string {
	let clean = text;
	for (const { secret } of find(text)) clean = clean.replaceAll(secret, "(hidden)");
	return clean;
}

/** Every text in it, whatever its shape. */
function change(value: unknown, by: (text: string) => string): unknown {
	if (typeof value === "string") return by(value);
	if (Array.isArray(value)) return value.map((one) => change(one, by));
	if (value && typeof value === "object")
		return Object.fromEntries(Object.entries(value).map(([key, one]) => [by(key), change(one, by)]));
	return value;
}

/** The provider's own block stays as it is: it is signed, and was made from markers already. */
function changePart(part: Part, by: (text: string) => string): Part {
	if (part.type === "text" || part.type === "thinking") return { ...part, text: by(part.text) };
	if (part.type === "tool_call") return { ...part, args: change(part.args, by) };
	if (part.type === "tool_result") return { ...part, content: by(part.content) };
	return part;
}

/** Every text in an app's own request. Not pictures, files and signatures: long, and never a key. */
function lookThrough(value: unknown, look: (text: string) => void) {
	if (typeof value === "string") {
		if (!value.startsWith("data:")) look(value);
	} else if (value && typeof value === "object")
		for (const [key, one] of Object.entries(value))
			if (!["data", "file_data", "signature", "encrypted_content"].includes(key)) lookThrough(one, look);
}

export class Redaction {
	/** What the provider gets. */
	readonly messages: Message[];
	readonly kinds: string[];
	#secrets = new Map<string, string>(); // marker → secret
	/** Puts markers into anything else that goes along, such as the tools. */
	readonly hide: <T>(value: T) => T;

	constructor(salt: string, messages: Message[], alsoIn?: unknown) {
		const markers = new Map<string, string>(); // secret → marker
		const kinds = new Set<string>();
		const look = (text: string) => {
			for (const { kind, secret } of find(text)) {
				if (markers.has(secret)) continue;
				const mark = prefix + createHmac("sha256", salt).update(secret).digest("hex").slice(0, 12);
				markers.set(secret, mark);
				this.#secrets.set(mark, secret);
				kinds.add(kind);
			}
			return text;
		};
		for (const message of messages) for (const part of message.content) changePart(part, look);
		lookThrough(alsoIn, look);
		this.kinds = [...kinds];
		if (!markers.size) {
			this.messages = messages;
			this.hide = (value) => value;
			return;
		}
		// By its text and not by its shape: the same secret may stand somewhere where it doesn't look like one.
		const all = new RegExp(
			[...markers.keys()]
				.sort((a, b) => b.length - a.length)
				.map(escaped)
				.join("|"),
			"g",
		);
		const hide = (text: string) => text.replace(all, (secret) => markers.get(secret) ?? secret);
		this.hide = <T>(value: T) => change(value, hide) as T;
		this.messages = messages.map((message) => ({
			...message,
			content: message.content.map((part) => changePart(part, hide)),
		}));
	}

	get count() {
		return this.#secrets.size;
	}

	/** Only markers of this request. One that the model made up stays as it is. */
	readonly restore = (text: string) => text.replace(marker, (mark) => this.#secrets.get(mark) ?? mark);

	/** Puts the secrets back in an answer as it streams, also when a marker comes in pieces. */
	async *answer(events: AsyncIterable<AdapterEvent>): AsyncGenerator<AdapterEvent> {
		if (!this.count) {
			yield* events;
			return;
		}
		let held: { type: "text" | "thinking"; text: string } | null = null;
		try {
			for await (const event of events) {
				if (event.type === "text" || event.type === "thinking") {
					if (held && held.type !== event.type) {
						yield held;
						held = null;
					}
					const text = this.restore((held?.text ?? "") + event.text);
					const keep = unfinished(text);
					held = keep ? { type: event.type, text: text.slice(text.length - keep) } : null;
					if (text.length > keep) yield { type: event.type, text: text.slice(0, text.length - keep) };
					continue;
				}
				if (held && event.type !== "limits") {
					yield held;
					held = null;
				}
				if (event.type === "tool_call") yield { ...event, args: change(event.args, this.restore) };
				else if (event.type === "done")
					yield {
						...event,
						message: {
							...event.message,
							content: event.message.content.map((part) => changePart(part, this.restore)),
						},
					};
				else yield event;
			}
		} catch (error) {
			if (held) yield held;
			throw error;
		}
	}
}

/** How many characters at the end may be the beginning of a marker. */
function unfinished(text: string): number {
	const whole = prefix.length + 12;
	for (let length = Math.min(whole - 1, text.length); length > 0; length--) {
		const end = text.slice(-length);
		const begins =
			length <= prefix.length
				? prefix.startsWith(end)
				: end.startsWith(prefix) && /^[0-9a-f]+$/.test(end.slice(prefix.length));
		if (begins) return length;
	}
	return 0;
}

export function secretsMode(hub: Hub, project?: string): SecretsMode {
	const own = project ? hub.db.setting<SecretsMode | null>(`secrets:${project}`, null) : null;
	return own ?? hub.db.setting<SecretsMode>("secrets", "replace");
}

/** What a cloud model may see of this request. Null when nobody wants it looked at. */
export function redact(
	hub: Hub,
	request: Pick<RunRequest, "messages" | "who" | "raw" | "tools" | "format">,
): Redaction | null {
	if (secretsMode(hub, request.who.project) === "off") return null;
	let salt = hub.db.setting("secrets_salt", "");
	if (!salt) {
		salt = token();
		hub.db.set("secrets_salt", salt);
	}
	return new Redaction(salt, request.messages, [request.raw?.body, request.tools, request.format]);
}

/** Whether something in this request has to be replaced before it goes to a cloud model. */
export const hides = (hub: Hub, request: RunRequest) =>
	secretsMode(hub, request.who.project) === "replace" && !!redact(hub, request)?.count;
