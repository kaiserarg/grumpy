import { createHash } from "node:crypto";
import type { Event, Id } from "./types.ts";

/** An event before it has its id. */
export type NewEvent = Event extends infer E ? (E extends Event ? Omit<E, "id"> : never) : never;
/** A line that can't be used. */
export type Damaged = { path: string; reason: string; line: string };

/** JSON with sorted keys and no spaces: the same event is the same text everywhere. */
export function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => canonical(item ?? null)).join(",")}]`;
	if (value && typeof value === "object") {
		const fields = Object.entries(value)
			.filter(([, field]) => field !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : 1));
		return `{${fields.map(([key, field]) => `${JSON.stringify(key)}:${canonical(field)}`).join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

/**
 * The first 26 characters of the base32 SHA-256 of the event without its id. Which repository it was written in is
 * how this database files it, not part of what was said, so an event keeps its id when it moves.
 */
export function idOf(event: object): Id {
	const hash = createHash("sha256")
		.update(canonical({ ...event, id: undefined, repo: undefined }))
		.digest();
	let id = "";
	let bits = 0;
	let held = 0;
	for (const byte of hash) {
		held = ((held << 8) | byte) & 0xfff;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			id += "abcdefghijklmnopqrstuvwxyz234567"[(held >> bits) & 31];
		}
	}
	return id.slice(0, 26);
}

const MAX_LINE = 256 * 1024;
const ID = /^[a-z2-7]{26}$/;
const SHA = /^([0-9a-f]{40}|[0-9a-f]{64})$/;
const TIME = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:[0-5]\d\.\d{3}Z$/;
const KINDS = ["fact", "decision", "rule", "failed", "question", "howto"];

const STATES = ["holds", "check", "shaken", "replaced", "refuted", "undone", "elsewhere", "withdrawn"];

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max = 2000): value is string =>
	typeof value === "string" && value.trim() !== "" && value.length <= max;
/** Text on one line, without control characters: it is shown in terminals and given to git. */
const isLine = (value: unknown, max = 500): value is string =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what we look for
	isText(value, max) && !/[\u0000-\u001f\u007f]/.test(value);
const isList = (value: unknown, of: (item: unknown) => boolean) => Array.isArray(value) && value.every(of);
const isId = (value: unknown) => typeof value === "string" && ID.test(value);
const isPage = (value: unknown) => typeof value === "string" && /^[a-z0-9-]{1,60}$/.test(value);
const isSha = (value: unknown) => typeof value === "string" && SHA.test(value);
/** Where it was learned. Empty in a repository that has no commit yet. */
const isPlace = (value: unknown) => value === "" || isSha(value);
const maybe = (value: unknown, is: (value: unknown) => boolean) => value === undefined || is(value);

/** Ties come from teammates too, and their paths are opened: none may lead out of the repository. */
function isPath(value: unknown) {
	return (
		isLine(value, 1000) &&
		!/^([/\\]|[a-z]:)/i.test(value) &&
		!value
			.split(/[/\\]/)
			.some((part) => part === "" || part === "." || part === ".." || /^\.git$/i.test(part))
	);
}
function isTie(tie: unknown) {
	return (
		isObject(tie) &&
		isPath(tie.path) &&
		isLine(tie.hash) &&
		maybe(tie.symbol, isLine) &&
		maybe(tie.signature, (signature) => signature === true) &&
		maybe(
			tie.lines,
			(lines) =>
				isList(lines, (line) => Number.isSafeInteger(line) && (line as number) > 0) &&
				(lines as number[]).length === 2 &&
				(lines as number[])[0]! <= (lines as number[])[1]!,
		)
	);
}

/** What is wrong with an event, or null. Fields we don't know are left alone: a newer Crosstie wrote them. */
function wrong(event: unknown): string | null {
	if (!isObject(event)) return "not an event";
	const by = event.by;
	const checks: Record<string, boolean> = {
		t: isLine(event.t, 40),
		on: typeof event.on === "string" && TIME.test(event.on),
		by:
			isObject(by) &&
			isLine(by.agent, 200) &&
			["person", "agent", "outside"].includes(by.trust as string) &&
			maybe(by.role, (role) => role === "product" || role === "coding") &&
			[by.model, by.run, by.task].every((field) => maybe(field, isLine)),
	};
	switch (event.t) {
		case "piece":
			checks.kind = KINDS.includes(event.kind as string);
			checks.claim = isLine(event.claim, 240);
			checks.why = maybe(event.why, isText);
			checks.slot = maybe(event.slot, (slot) => isLine(slot, 200));
			checks.value = maybe(event.value, (value) => typeof value === "string" && value.length <= 2000);
			checks.ties = isList(event.ties, isTie);
			checks.from = isList(event.from, isId);
			checks.replaces = maybe(event.replaces, (ids) => isList(ids, isId));
			checks.proof = maybe(event.proof, isText);
			checks.at = isPlace(event.at);
			checks.scope = maybe(event.scope, (scope) => scope === "project" && event.at === "");
			checks.against = maybe(event.against, (list) => isList(list, (item) => isLine(item, 300)));
			checks.sources = maybe(event.sources, (list) => isList(list, (item) => isLine(item)));
			break;
		case "confirm":
			checks.piece = isId(event.piece);
			checks.ties = isList(event.ties, isTie);
			checks.at = isPlace(event.at);
			checks.how = ["read", "proof", "person"].includes(event.how as string);
			break;
		case "refute":
			checks.piece = isId(event.piece);
			checks.reason = isText(event.reason);
			checks.at = isPlace(event.at);
			break;
		case "withdraw":
			checks.piece = maybe(event.piece, isId);
			checks.run = maybe(event.run, isLine);
			checks["piece or run"] = (event.piece === undefined) !== (event.run === undefined);
			checks.reason = isText(event.reason);
			break;
		case "landed":
			checks.from = isList(event.from, isSha);
			checks.to = isSha(event.to);
			break;
		case "seen":
			checks.run = isLine(event.run);
			checks.pieces = isList(event.pieces, isId);
			checks.at = isPlace(event.at);
			break;
		case "page":
			checks.page = isPage(event.page);
			checks.title = isLine(event.title, 200);
			checks.question = maybe(event.question, (question) => isLine(question, 1000));
			checks.body = isText(event.body, 20_000);
			checks.cites = isList(
				event.cites,
				(cite) => isObject(cite) && isId(cite.id) && STATES.includes(cite.state as string),
			);
			break;
		case "unpage":
			checks.page = isPage(event.page);
	}
	const bad = Object.keys(checks).filter((field) => !checks[field]);
	return bad.length ? `bad ${bad.join(", ")}` : null;
}

/** Reads one event from a line of text, which anyone may have written. */
export function parse(line: string): { event: Event } | { reason: string } {
	if (line.length > MAX_LINE) return { reason: "too long" };
	let event: unknown;
	try {
		event = JSON.parse(line);
	} catch {
		return { reason: "not JSON" };
	}
	try {
		const reason = wrong(event);
		if (reason) return { reason };
		if ((event as Event).id !== idOf(event as Event)) return { reason: "the id doesn't match the content" };
		return { event: event as Event };
	} catch (error) {
		// A hundred thousand brackets are short to write and too deep to walk.
		if (error instanceof RangeError) return { reason: "nested too deeply" };
		throw error;
	}
}
