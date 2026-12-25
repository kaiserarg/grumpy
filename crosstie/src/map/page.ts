/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// The page itself. Everything it shows is put in as text: it may come from a model or a web page.

import type { Picture, Standing } from "../types.ts";
import { CARD, type Card, type Drawing, draw, reach, successor } from "./layout.ts";
import { Pages } from "./pages.ts";

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const picker = byId<HTMLSelectElement>("project");
const search = byId<HTMLInputElement>("search");
const everything = byId<HTMLInputElement>("everything");
const when = byId<HTMLInputElement>("when");
const [view, sheet, map, panel, empty] = ["view", "sheet", "map", "panel", "empty"].map((id) => byId(id)) as [
	HTMLElement,
	HTMLElement,
	HTMLElement,
	HTMLElement,
	HTMLElement,
];
const lines = document.getElementById("lines") as unknown as SVGSVGElement;

let picture: Picture | null = null;
let drawing: Drawing = { cards: [], lanes: [], links: [], width: 0, height: 0 };
/** "#pages" is the list, "#page=…" one of them, and any other a card of the map. */
const place = () => {
	const [, page] = /^#page=([a-z0-9-]+)$/.exec(location.hash) ?? [];
	const pages = page !== undefined || location.hash === "#pages";
	return {
		pages,
		page: page ?? null,
		card: pages || location.hash === "#map" ? null : location.hash.slice(1) || null,
	};
};
let chosen: string | null = place().card;
let zoom = 1;
/** The moments at which something happened, oldest first. The slider stops there. */
let moments: string[] = [];
let changes: EventSource | null = null;
let asked = 0;

function el(tag: string, name = "", ...inside: (Node | string)[]): HTMLElement {
	const made = document.createElement(tag);
	if (name) made.className = name;
	made.append(...inside);
	return made;
}
const day = (on: string) =>
	new Date(on).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const differs = (id: string) => drawing.links.some((link) => link.type === "differs" && link.to === id);
/** How it stands, as a class and as a word. */
function mark({ piece, state }: Standing): [string, string] {
	if (piece.kind === "question") return ["ask", "Open question"];
	if (state === "check") return ["look", "Check"];
	if (state === "shaken") return ["look", "Look again"];
	if (differs(piece.id)) return ["differs", "Differs"];
	return ["", ""];
}
const KIND: Record<string, string> = {
	fact: "Fact",
	decision: "Decision",
	rule: "Rule",
	failed: "Didn't work",
	question: "Question",
	howto: "How to",
};
const nameOf = ({ piece }: Standing) =>
	piece.slot ??
	(piece.ties[0]
		? piece.ties[0].path + (piece.ties[0].symbol ? `#${piece.ties[0].symbol}` : "")
		: KIND[piece.kind]!);

async function get<T>(path: string, more: Record<string, string> = {}): Promise<T> {
	const answer = await fetch(`${path}?${new URLSearchParams(more)}`);
	const body = await answer.json();
	if (!answer.ok) throw new Error(body.error);
	return body as T;
}

const pages = new Pages({ list: byId("list"), sheet: byId("page") }, { get, el, day });
/** Shows the map or the pages, as the address says. */
async function arrive() {
	const { pages: reading, page } = place();
	document.body.classList.toggle("reading", reading);
	byId("to-map").toggleAttribute("aria-current", !reading);
	byId("to-pages").toggleAttribute("aria-current", reading);
	if (reading && picker.value) await pages.show(picker.value, page);
}

async function load() {
	const mine = ++asked;
	const project = picker.value;
	if (!project) return;
	const at = Number(when.value);
	const on = at < moments.length ? moments[at] : undefined;
	try {
		const next = await get<Picture>("/api/picture", { project, ...(on && { on }) });
		if (mine !== asked) return;
		picture = next;
		if (!on) {
			const old = moments.length;
			moments = [...new Set(next.pieces.map(({ piece }) => piece.on))].sort();
			when.max = String(moments.length);
			if (at === old || !old) when.value = when.max;
		}
		byId("date").textContent = on ? day(on) : "Now";
		byId("now").hidden = !on;
		show();
	} catch (error) {
		if (mine !== asked) return;
		empty.hidden = false;
		empty.textContent = `The map couldn't be read. ${(error as Error).message}`;
	}
}

function show() {
	if (!picture) return;
	drawing = draw(picture.pieces, picture.repos, everything.checked);
	const { cards, lanes } = drawing;
	empty.hidden = cards.length > 0;
	const notes = picture.pieces.some(({ piece }) => !piece.scope);
	empty.textContent = notes
		? "No decisions yet, only notes about code. Turn on “All code notes” to see those."
		: 'Nothing is decided yet. An agent or you can start: crosstie decide pricing.free-tier "The free tier has three projects."';
	byId("lanes").replaceChildren(
		...lanes.map((lane) => {
			const count = cards.filter((card) => card.lane === lane.name).length;
			const made = el("h2", "lane", lane.name, el("small", "", String(count)));
			made.style.top = `${lane.y}px`;
			return made;
		}),
	);
	const kept = document.activeElement?.getAttribute("data-id");
	byId("cards").replaceChildren(
		...cards.map((card) => {
			const { one } = card;
			const [kind, word] = mark(one);
			const made = el(
				"button",
				`card ${kind}`,
				el("span", "top", el("span", "", nameOf(one)), el("span", "word", word)),
				el("span", "claim", one.piece.claim),
			);
			made.dataset.id = card.id;
			made.title = one.piece.claim;
			Object.assign(made.style, {
				left: `${card.x}px`,
				top: `${card.y}px`,
				width: `${CARD.width}px`,
				height: `${CARD.height}px`,
			});
			made.addEventListener("click", () => choose(chosen === card.id ? null : card.id));
			return made;
		}),
	);
	if (kept) document.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(kept)}"]`)?.focus();
	const at = new Map(cards.map((card) => [card.id, card]));
	lines.replaceChildren(
		...drawing.links.map((link) => {
			const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
			path.setAttribute("d", curve(at.get(link.from)!, at.get(link.to)!));
			path.dataset.from = link.from;
			path.dataset.to = link.to;
			path.dataset.type = link.type;
			return path;
		}),
	);
	size();
	light();
	tell();
}
function curve(a: Card, b: Card): string {
	const [x1, y1, x2, y2] = [a.x + CARD.width, a.y + CARD.height / 2, b.x, b.y + CARD.height / 2];
	const bend = Math.max(36, Math.min(120, Math.abs(x2 - x1) / 2));
	return `M${x1},${y1} C${x1 + bend},${y1} ${x2 - bend},${y2} ${x2},${y2}`;
}
function size() {
	map.style.transform = `scale(${zoom})`;
	sheet.style.width = `${drawing.width * zoom + 48}px`;
	sheet.style.height = `${drawing.height * zoom + 48}px`;
}

/** What is chosen or searched for stands out, with all it leans on and all that leans on it. */
function light() {
	const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
	let lit: Set<string> | null = null;
	if (chosen && drawing.cards.some(({ id }) => id === chosen))
		lit = new Set([chosen, ...reach(drawing.links, chosen, "up"), ...reach(drawing.links, chosen, "down")]);
	else if (words.length)
		lit = new Set(
			drawing.cards
				.filter(({ one: { piece } }) => {
					const text = [piece.slot, piece.claim, piece.why, piece.value, ...piece.ties.map((tie) => tie.path)]
						.join(" ")
						.toLowerCase();
					return words.every((word) => text.includes(word));
				})
				.map(({ id }) => id),
		);
	for (const card of document.querySelectorAll<HTMLElement>(".card")) {
		card.classList.toggle("dim", lit !== null && !lit.has(card.dataset.id!));
		card.classList.toggle("chosen", card.dataset.id === chosen);
		card.setAttribute("aria-pressed", String(card.dataset.id === chosen));
	}
	for (const path of lines.children as unknown as Iterable<SVGPathElement>) {
		const { from, to, type } = path.dataset;
		const on = lit?.has(from!) && lit.has(to!);
		path.setAttribute(
			"class",
			`${type}${on && chosen && type === "rests" ? " lit" : ""}${lit && !on ? " dim" : ""}`,
		);
	}
}

function choose(id: string | null) {
	chosen = id;
	history.replaceState(null, "", `${location.pathname}${location.search}${id ? `#${id}` : ""}`);
	light();
	tell();
	if (!id) return;
	const card = document.querySelector<HTMLElement>(`.card[data-id="${CSS.escape(id)}"]`);
	card?.scrollIntoView({ block: "nearest", inline: "nearest" });
	panel.scrollTop = 0;
}

function go(one: Standing, note?: string): HTMLElement {
	const [, word] = mark(one);
	const made = el(
		"button",
		"go",
		el("small", "", note ?? [nameOf(one), word].filter(Boolean).join(" · ")),
		one.piece.claim,
	);
	const here = drawing.cards.some(({ id }) => id === one.piece.id);
	made.addEventListener("click", () => {
		if (!here && !one.piece.scope && ["holds", "check", "shaken"].includes(one.state)) {
			everything.checked = true;
			show();
		}
		choose(one.piece.id);
	});
	return made;
}
const section = (title: string, items: (Node | string)[]) =>
	items.length ? [el("h3", "", title), el("ul", "", ...items.map((item) => el("li", "", item)))] : [];

function tell() {
	const all = new Map(picture!.pieces.map((one) => [one.piece.id, one]));
	const one = chosen ? all.get(chosen) : undefined;
	panel.replaceChildren(...(one ? details(one, all) : overview()));
}
function overview(): Node[] {
	const cards = drawing.cards.map(({ one }) => one);
	const questions = cards.filter(({ piece }) => piece.kind === "question");
	const look = cards.filter(({ piece, state }) => piece.kind !== "question" && state !== "holds");
	// Whoever settles the first of a chain settles what is only in doubt because of it.
	const states = new Map(picture!.pieces.map(({ piece, state }) => [piece.id, state]));
	const first = look.filter(
		({ state, cause }) => state === "check" || cause?.pieces?.some((id) => states.get(id) !== "shaken"),
	);
	const off = cards.filter(({ piece }) => differs(piece.id));
	const settled = cards.filter(({ piece }) => piece.scope && piece.slot && piece.kind !== "question").length;
	const calm = !questions.length && !look.length && !off.length;
	return [
		el("h2", "", `${settled} ${settled === 1 ? "subject" : "subjects"} settled`),
		el("p", "quiet", "Each card is the one current answer to a subject. What it rests on is to its left."),
		...section(
			"Waiting for an answer",
			questions.map((item) => go(item)),
		),
		...section(
			"Look at these again",
			first.map((item) => go(item)),
		),
		...(look.length > first.length
			? [
					el(
						"p",
						"quiet",
						`${look.length - first.length} more rest on these, and follow when they are settled.`,
					),
				]
			: []),
		...section(
			"The code says something else",
			off.map((item) => go(item)),
		),
		...(calm && cards.length ? [el("p", "quiet", "Nothing is waiting for anyone.")] : []),
	];
}
function details(one: Standing, all: Map<string, Standing>): Node[] {
	const { piece, state, because } = one;
	const [kind, word] = mark(one);
	const find = (ids: string[]) => ids.flatMap((id) => all.get(id) ?? []);
	const by = (way: "from" | "to", types: string[]) =>
		find(
			drawing.links
				.filter((link) => link[way === "from" ? "to" : "from"] === piece.id && types.includes(link.type))
				.map((link) => link[way]),
		);
	const back = el("button", "", "Overview");
	back.addEventListener("click", () => choose(null));
	const before =
		piece.scope && piece.slot && piece.kind !== "question"
			? [...all.values()]
					.filter(
						(old) =>
							old.state === "replaced" &&
							old.piece.scope &&
							old.piece.slot === piece.slot &&
							old.piece.kind !== "question",
					)
					.sort((a, b) => (a.piece.on < b.piece.on ? 1 : -1))
			: [];
	const outside = piece.by.trust === "outside";
	const links = (piece.sources ?? []).map((source) => {
		if (!/^https?:\/\//.test(source)) return source;
		const link = el("a", "", source) as HTMLAnchorElement;
		link.href = source;
		link.rel = "noreferrer noopener";
		link.target = "_blank";
		return link;
	});
	const gone = ["replaced", "refuted", "withdrawn", "undone", "elsewhere"].includes(state);
	return [
		el("div", "bar", el("span", "", piece.slot ?? KIND[piece.kind]!), back),
		el("h2", "", piece.claim),
		el(
			"p",
			"",
			el(
				"span",
				`word ${gone ? "look" : kind || "holds"}`,
				gone ? "No longer the answer" : word || "Current",
			),
			...(because && state !== "holds" ? [` ${because}`] : []),
		),
		...(outside ? [el("p", "quiet", "This came from outside the project.")] : []),
		...(piece.why ? [el("h3", "", "Why"), el("p", "", piece.why)] : []),
		...section("Turned down", piece.against ?? []),
		...section(
			"Open questions",
			by("to", ["asks"]).map((item) => go(item)),
		),
		...section(
			"Rests on",
			find([...new Set(piece.from.map((id) => successor(all, id)))]).map((item) => go(item)),
		),
		...section(
			"Rests on this",
			by("to", ["rests"]).map((item) => go(item)),
		),
		...section(
			"The code says something else",
			by("to", ["differs"]).map((item) => go(item)),
		),
		...section(
			"Decided otherwise",
			by("from", ["differs"]).map((item) => go(item)),
		),
		...section(
			"Code",
			piece.ties.map((tie) => el("code", "", tie.path + (tie.symbol ? `#${tie.symbol}` : ""))),
		),
		...section("Sources", links),
		...section(
			"Before that",
			before.map((old) => go(old, day(old.piece.on))),
		),
		el("h3", "", KIND[piece.kind]!),
		el("p", "quiet", `${piece.by.agent}, ${day(piece.on)}`),
	];
}

function fit() {
	const room = Math.min((view.clientWidth - 48) / drawing.width, (view.clientHeight - 48) / drawing.height);
	zoom = Math.max(0.3, Math.min(1, room || 1));
	size();
	view.scrollTo(0, 0);
}
const scale = (by: number) => {
	zoom = Math.max(0.3, Math.min(1.6, zoom * by));
	size();
};
function follow() {
	changes?.close();
	changes = new EventSource(`/api/changes?${new URLSearchParams({ project: picker.value })}`);
	changes.addEventListener("message", () => {
		if (when.value === when.max) void load();
		if (place().pages) void pages.show(picker.value, place().page);
	});
}

byId("in").addEventListener("click", () => scale(1.2));
byId("out").addEventListener("click", () => scale(1 / 1.2));
byId("fit").addEventListener("click", fit);
byId("now").addEventListener("click", () => {
	when.value = when.max;
	void load();
});
let wait = 0;
when.addEventListener("input", () => {
	const at = moments[Number(when.value)];
	byId("date").textContent = at ? day(at) : "Now";
	clearTimeout(wait);
	wait = setTimeout(load, 120) as unknown as number;
});
everything.addEventListener("change", show);
search.addEventListener("input", () => {
	chosen = null;
	light();
	tell();
	document.querySelector(".card:not(.dim)")?.scrollIntoView({ block: "nearest", inline: "nearest" });
});
search.addEventListener("keydown", (event) => {
	const first = document.querySelector<HTMLElement>(".card:not(.dim)");
	if (event.key === "Enter" && search.value.trim() && first) choose(first.dataset.id!);
});
document.addEventListener("keydown", (event) => {
	if (place().pages) return;
	if (event.key === "Escape") choose(null);
	if (event.key === "/" && document.activeElement !== search) {
		event.preventDefault();
		search.focus();
	}
});
picker.addEventListener("change", async () => {
	chosen = null;
	moments = [];
	when.max = when.value = "0";
	localStorage.setItem("project", picker.value);
	const hash = place().pages ? "#pages" : "";
	history.replaceState(null, "", `?${new URLSearchParams({ project: picker.value })}${hash}`);
	await load();
	await arrive();
	follow();
});
window.addEventListener("hashchange", async () => {
	const { card } = place();
	await arrive();
	if (!card || card === chosen) return;
	// A page may name what isn't on the map as it is drawn now.
	const one = picture?.pieces.find(({ piece }) => piece.id === card);
	if (one && !one.piece.scope && !everything.checked) {
		everything.checked = true;
		show();
	}
	choose(card);
});

const all = await get<{ name: string; pieces: number }[]>("/api/projects").catch(() => []);
picker.append(...all.map(({ name }) => new Option(name, name)));
const wanted = new URLSearchParams(location.search).get("project") ?? localStorage.getItem("project");
if (all.some(({ name }) => name === wanted)) picker.value = wanted!;
if (all.length) {
	await load();
	if (chosen) choose(chosen);
	await arrive();
	follow();
} else
	empty.textContent =
		'There is no project yet. Start one: crosstie decide pricing.free-tier "…" --project NAME';
