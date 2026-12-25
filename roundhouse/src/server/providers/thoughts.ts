type Piece = { type: "text" | "thinking"; text: string };

/**
 * Splits off thinking that a model writes into its answer as <think>…</think>. Only at the very start: later on, the
 * same words are more likely an answer about them.
 */
export class Thoughts {
	#state: "start" | "opened" | "thinking" | "after" | "text" = "start";
	#held = "";
	#close = "";

	*push(text: string): Generator<Piece> {
		this.#held += text;
		if (this.#state === "start") {
			const open = /^\s*<(think|thinking|thought)>/.exec(this.#held);
			if (open) {
				this.#state = "opened";
				this.#close = `</${open[1]}>`;
				this.#held = this.#held.slice(open[0].length);
			} else if (/^\s*(<(t(h(i(n(k(i(n(g)?)?)?)?)?|o(u(g(h(t)?)?)?)?)?)?)?)?$/.test(this.#held)) return;
			else this.#state = "text";
		}
		if (this.#state === "opened") {
			this.#held = this.#held.trimStart();
			if (!this.#held) return;
			this.#state = "thinking";
		}
		if (this.#state === "thinking") {
			const at = this.#held.indexOf(this.#close);
			if (at < 0) {
				// The end of this piece may be the beginning of the closing tag.
				let keep = Math.min(this.#close.length - 1, this.#held.length);
				while (keep && !this.#held.endsWith(this.#close.slice(0, keep))) keep--;
				yield* this.#give("thinking", this.#held.length - keep);
				return;
			}
			yield* this.#give("thinking", at);
			this.#held = this.#held.slice(this.#close.length);
			this.#state = "after";
		}
		if (this.#state === "after") {
			this.#held = this.#held.trimStart();
			if (!this.#held) return;
			this.#state = "text";
		}
		yield* this.#give("text", this.#held.length);
	}

	*end(): Generator<Piece> {
		yield* this.#give(this.#state === "thinking" ? "thinking" : "text", this.#held.length);
	}

	*#give(type: Piece["type"], length: number): Generator<Piece> {
		const text = this.#held.slice(0, length);
		this.#held = this.#held.slice(length);
		if (text) yield { type, text };
	}
}
