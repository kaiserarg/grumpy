/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
// Saved pages, for reading. Everything is put in as text.

import { type Block, blocksOf } from "../blocks.ts";
import type { ListedPage, Page, PageFact } from "../types.ts";

type Get = <T>(path: string, more?: Record<string, string>) => Promise<T>;
type Make = (tag: string, name?: string, ...inside: (Node | string)[]) => HTMLElement;

const STANDS: Record<string, string> = {
	check: "To be checked",
	shaken: "In doubt",
	replaced: "Changed",
	refuted: "Not true",
	undone: "Undone",
	elsewhere: "Only on another branch",
	withdrawn: "Taken back",
};
const changed = ({ state, now }: PageFact) => state !== now && now !== "holds";

export class Pages {
	readonly #list: HTMLElement;
	readonly #sheet: HTMLElement;
	readonly #get: Get;
	readonly #el: Make;
	readonly #day: (on: string) => string;
	#project = "";
	#open: string | null = null;
	#asked = 0;

	constructor(
		places: { list: HTMLElement; sheet: HTMLElement },
		tools: { get: Get; el: Make; day: (on: string) => string },
	) {
		this.#list = places.list;
		this.#sheet = places.sheet;
		this.#get = tools.get;
		this.#el = tools.el;
		this.#day = tools.day;
	}
	get open() {
		return this.#open;
	}

	/** Shows the list, and that page of it or the newest one. */
	async show(project: string, page: string | null) {
		const mine = ++this.#asked;
		const el = this.#el;
		if (project !== this.#project) this.#open = null;
		this.#project = project;
		try {
			const all = await this.#get<ListedPage[]>("/api/pages", { project });
			const wanted = page ?? this.#open ?? all[0]?.page ?? null;
			const found = wanted ? await this.#get<Page | null>("/api/page", { project, page: wanted }) : null;
			if (mine !== this.#asked) return;
			this.#open = found?.page ?? null;
			this.#list.replaceChildren(
				...all.map((one) => {
					const link = el(
						"a",
						"go",
						one.title,
						el(
							"small",
							one.changed ? "word look" : "",
							one.changed
								? `${one.changed} ${one.changed === 1 ? "fact has" : "facts have"} changed`
								: this.#day(one.on),
						),
					) as HTMLAnchorElement;
					link.href = `#page=${one.page}`;
					if (one.page === this.#open) link.setAttribute("aria-current", "page");
					return link;
				}),
			);
			this.#list.hidden = !all.length;
			this.#sheet.replaceChildren(...(found ? this.#page(found) : this.#none(wanted !== null && !!page)));
			this.#sheet.scrollTop = 0;
		} catch (error) {
			if (mine !== this.#asked) return;
			this.#sheet.replaceChildren(
				el("p", "quiet", `The pages couldn't be read. ${(error as Error).message}`),
			);
		}
	}

	#none(gone: boolean): Node[] {
		const el = this.#el;
		return [
			el("h2", "", gone ? "This page was deleted" : "No pages yet"),
			el(
				"p",
				"quiet",
				"Ask a chat that is connected to Crosstie for one, like “Write a page about our pricing, and save it.” Each statement on it shows the facts it comes from, and the page says when they change.",
			),
		];
	}

	#page(page: Page): Node[] {
		const el = this.#el;
		const number = new Map(page.facts.map((fact, i) => [fact.id, i + 1]));
		const find = (named: string) => page.facts.find(({ id }) => id.startsWith(named));
		const blocks = blocksOf(page.body);
		const titled = blocks[0]?.type === "title";
		const off = page.facts.filter(changed);
		const copy = el("button", "", "Copy text");
		copy.addEventListener("click", async () => {
			await navigator.clipboard.writeText(this.#plain(page, number)).then(
				() => (copy.textContent = "Copied"),
				() => (copy.textContent = "Couldn't copy"),
			);
			setTimeout(() => (copy.textContent = "Copy text"), 2000);
		});
		return [
			el("h2", "", titled ? textIn(blocks[0]!) : page.title),
			el("div", "bar", el("span", "", `Written ${this.#day(page.on)} by ${page.by.agent}`), copy),
			...(off.length || page.fresh.length
				? [
						el(
							"section",
							"news",
							el(
								"h3",
								"",
								off.length
									? `${off.length} of its facts ${off.length === 1 ? "has" : "have"} changed since`
									: "Something was learned since",
							),
							el(
								"ul",
								"",
								...off.map((fact) =>
									el(
										"li",
										"",
										this.#cite(number.get(fact.id)!, fact),
										` ${STANDS[fact.now]}: `,
										fact.newer ? fact.newer.claim : (fact.because ?? fact.claim),
									),
								),
								...page.fresh.map(({ claim }) => el("li", "", `New: ${claim}`)),
							),
							el("p", "quiet", `To bring it up to date, tell a chat: “Write the page ${page.page} again.”`),
						),
					]
				: []),
			...this.#blocks(titled ? blocks.slice(1) : blocks, find, number),
			el("h3", "", "Where it comes from"),
			this.#facts(page.facts),
		];
	}

	#blocks(blocks: Block[], find: (named: string) => PageFact | undefined, number: Map<string, number>) {
		const el = this.#el;
		const out: HTMLElement[] = [];
		for (const { type, bits, backed } of blocks) {
			const inside = bits.flatMap((bit): (Node | string)[] => {
				if (bit.type === "text") return [bit.text];
				if (bit.type !== "cite") return [el(bit.type, "", bit.text)];
				return bit.to.map((named) => {
					const fact = find(named);
					return fact ? this.#cite(number.get(fact.id)!, fact) : `[${named}]`;
				});
			});
			if (!backed) inside.push(" ", el("span", "word loose", "No source"));
			if (type === "item") {
				const list = out.at(-1);
				const item = el("li", "", ...inside);
				if (list?.tagName === "UL") list.append(item);
				else out.push(el("ul", "", item));
			} else out.push(el(type === "text" ? "p" : "h3", "", ...inside));
		}
		return out;
	}
	#cite(n: number, fact: PageFact): HTMLElement {
		const link = this.#el("a", `cite${changed(fact) ? " look" : ""}`, String(n)) as HTMLAnchorElement;
		link.href = `#${fact.id}`;
		link.title = fact.claim;
		link.setAttribute("aria-label", `Fact ${n}: ${fact.claim}`);
		return link;
	}
	#facts(facts: PageFact[]) {
		const el = this.#el;
		return el(
			"ol",
			"facts",
			...facts.map((fact) => {
				const link = el("a", "", fact.claim) as HTMLAnchorElement;
				link.href = `#${fact.id}`;
				return el(
					"li",
					"",
					link,
					...(changed(fact) ? [" ", el("span", "word look", STANDS[fact.now] ?? fact.now)] : []),
				);
			}),
		);
	}
	/** To paste somewhere else. */
	#plain(page: Page, number: Map<string, number>): string {
		const body = page.facts.reduce(
			(text, { id }) =>
				text.replaceAll(new RegExp(`\\b${id.slice(0, 8)}[a-z2-7]{0,18}\\b`, "g"), String(number.get(id))),
			page.body,
		);
		return `${body}\n\nFrom the project's memory, ${page.on.slice(0, 10)}:\n${page.facts.map(({ claim }, i) => `[${i + 1}] ${claim}`).join("\n")}\n`;
	}
}
const textIn = (block: Block) => block.bits.map((bit) => ("text" in bit ? bit.text : "")).join("");
