import DOMPurify from "dompurify";
import { memo, useLayoutEffect, useRef } from "react";
import { type Block, type Blocks, html, split } from "./blocks.ts";
import "./prose.css";

const clean = (block: Block) =>
	DOMPurify.sanitize(html(block), {
		RETURN_DOM_FRAGMENT: true,
		ALLOWED_TAGS: [
			..."p br hr h3 ul ol li blockquote strong em del code pre a".split(" "),
			..."figure figcaption span button div table thead tbody tr th td".split(" "),
		],
		ALLOWED_ATTR: "class href target rel type tabindex role aria-label start data-do".split(" "),
		// DOMPurify holds the values of all attributes it doesn't know against the pattern for addresses.
		ADD_URI_SAFE_ATTR: "target rel type tabindex start data-do".split(" "),
		ALLOWED_URI_REGEXP: /^(?:https?|mailto):/i,
	});

const Piece = memo(
	function Piece({ block }: { block: Block }) {
		const at = useRef<HTMLDivElement>(null);
		useLayoutEffect(() => at.current?.replaceChildren(clean(block) ?? ""), [block]);
		return <div ref={at} />;
	},
	(a, b) => a.block === b.block || (a.block.raw === b.block.raw && html(a.block) === html(b.block)),
);

/** An answer. Only the part at its end is worked out again while it grows. */
export const Markdown = memo(function Markdown({ text, whole }: { text: string; whole: boolean }) {
	const last = useRef<Blocks>(null);
	const now = split(text, last.current, whole);
	useLayoutEffect(() => {
		last.current = now;
	});
	return (
		<div className="chat-prose">
			{now.blocks.map((block) => block.token.type !== "space" && <Piece key={block.at} block={block} />)}
		</div>
	);
});

const wrapKey = "chat-wrap";
export const wraps = () => localStorage.getItem(wrapKey) === "1";

/** The buttons on code blocks, which are plain HTML. Wrapping goes for all of them, and is remembered. */
export function onProseClick(event: React.MouseEvent<HTMLElement>) {
	const button = (event.target as HTMLElement).closest<HTMLElement>("button[data-do]");
	if (!button) return;
	if (button.dataset.do === "wrap") {
		const on = event.currentTarget.classList.toggle("wrap");
		localStorage.setItem(wrapKey, on ? "1" : "0");
		return;
	}
	const code = button.closest("figure")?.querySelector("code")?.textContent ?? "";
	void copy(code).then((worked) => {
		button.textContent = worked ? "Copied" : "Couldn't copy";
		setTimeout(() => {
			button.textContent = "Copy";
		}, 1600);
	});
}

export const copy = (text: string) =>
	navigator.clipboard.writeText(text).then(
		() => true,
		() => false,
	);
