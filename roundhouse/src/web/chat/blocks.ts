import { Marked, type Token, type Tokens } from "marked";

const plain = (text: string) => text.replace(/[&<>"']/g, (one) => `&#${one.charCodeAt(0)};`);

/**
 * Markdown the way answers are shown. Only the tags written here come out: HTML in the text is shown as text,
 * pictures become links (loading one would tell its owner that this was read), and links open outside.
 * Markdown.tsx still puts the result through DOMPurify.
 */
const markdown = new Marked({
	gfm: true,
	renderer: {
		html: ({ text }) => (/^<br\s*\/?>$/i.test(text.trim()) ? "<br>" : plain(text)),
		// Models start at any level. Every answer has a heading of level 2, so these are all below it.
		heading({ tokens, depth }) {
			return `<h3 class="h${Math.min(depth, 4)}">${this.parser.parseInline(tokens)}</h3>`;
		},
		code: ({ text, lang }) =>
			`<figure class="code"><figcaption><span>${plain(/^\S*/.exec(lang ?? "")![0])}</span><button type="button" data-do="wrap">Wrap lines</button><button type="button" data-do="copy">Copy</button></figcaption><pre tabindex="0"><code>${plain(text)}</code></pre></figure>`,
		table(token) {
			const cell = (one: Tokens.TableCell, tag: string) =>
				`<${tag}${one.align === "right" ? ' class="num"' : ""}>${this.parser.parseInline(one.tokens)}</${tag}>`;
			const row = (cells: Tokens.TableCell[], tag: string) =>
				`<tr>${cells.map((one) => cell(one, tag)).join("")}</tr>`;
			return `<div class="table-wrap" tabindex="0" role="region" aria-label="Table"><table class="table"><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((one) => row(one, "td")).join("")}</tbody></table></div>`;
		},
		link({ href, tokens }) {
			const words = this.parser.parseInline(tokens);
			return /^(https?:|mailto:)/i.test(href)
				? `<a href="${plain(href)}" target="_blank" rel="noopener noreferrer">${words}</a>`
				: words;
		},
		image: ({ href, text }) =>
			/^https?:/i.test(href)
				? `<a href="${plain(href)}" target="_blank" rel="noopener noreferrer">Image: ${plain(text || href)}</a>`
				: plain(text),
		checkbox: ({ checked }) => (checked ? "☑ " : "☐ "),
	},
});

export type Block = { at: number; raw: string; token: Token };
export type Blocks = { text: string; blocks: Block[]; whole: boolean };

const lex = (text: string, at: number): Block[] => {
	const blocks: Block[] = [];
	let tokens: Token[];
	try {
		tokens = markdown.lexer(text);
	} catch {
		// Thousands of quotes in each other are too deep for marked. As it was written, the rest can still be read.
		tokens = [{ type: "code", raw: text, text }];
	}
	for (const token of tokens) {
		blocks.push({ at, raw: token.raw, token });
		at += token.raw.length;
	}
	return blocks;
};

/** A link's address, given apart from the link. It can be anywhere, and changes blocks far from it. */
const apart = /^ {0,3}\[[^\]]+\]:/m;

/**
 * Splits an answer into paragraphs, lists, code and so on. While it grows, only its end is read again: what
 * comes next can still change the last block (a list goes on) or join it with the one before, never earlier ones.
 * `whole`: this is all of it.
 */
export function split(text: string, before: Blocks | null, whole: boolean): Blocks {
	if (before?.text === text && before.whole === whole) return before;
	// marked turns \r\n into \n, which would shift our positions.
	const clean = text.replaceAll("\r\n", "\n");
	if (!before || (whole && apart.test(text)) || clean !== text || !text.startsWith(before.text))
		return { text, blocks: lex(clean, 0), whole };
	let keep = before.blocks.length;
	for (let solid = 0; keep > 0 && solid < 2; keep--)
		if (before.blocks[keep - 1]!.token.type !== "space") solid++;
	const from = before.blocks[keep]?.at ?? 0;
	return { text, blocks: [...before.blocks.slice(0, keep), ...lex(text.slice(from), from)], whole };
}

/** Not safe to show before DOMPurify had it. */
export const html = (block: Block) => {
	try {
		return markdown.parser([block.token]);
	} catch {
		return `<p>${plain(block.raw)}</p>`;
	}
};
