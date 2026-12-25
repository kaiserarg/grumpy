import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Kind } from "../../src/shared/llm.ts";

export type Example = { kind: Kind; text: string };

/** One example a line, under "# kind". A line break in one is written \n. */
export function examples(name: "taught" | "unseen"): Example[] {
	let kind = "quick" as Kind;
	return readFileSync(join(import.meta.dirname, `${name}.txt`), "utf8")
		.split("\n")
		.flatMap((line) => {
			if (line.startsWith("# ")) kind = line.slice(2) as Kind;
			return line && !line.startsWith("# ") ? [{ kind, text: line.replaceAll("\\n", "\n") }] : [];
		});
}
