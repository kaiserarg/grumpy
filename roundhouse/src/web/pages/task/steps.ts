// Turns what a run wrote down into what a person reads: a tool and its result are one thing, not two.
import type { Step, StepRow } from "../../../shared/board.ts";

type Of<T extends Step["type"]> = Extract<Step, { type: T }>;
export type Tool = {
	type: "tool";
	id: string;
	kind: Of<"tool">["kind"];
	title: string;
	output: string | null;
	ok: boolean | null;
	/** It had to wait for a person's yes, so its time says little. */
	asked: boolean;
	code: number | null;
	edits: { path: string; diff: string }[];
	at: string;
	endedAt: string | null;
};
export type Item = { key: number; rows: number } & (
	| Tool
	/** Several things it only looked at, one after another. */
	| { type: "looked"; tools: Tool[] }
	| { type: "said" | "thinking" | "note"; text: string }
	| { type: "message"; from: string; text: string }
	| { type: "model"; model: string; why: string | null }
	| { type: "edit"; path: string; diff: string }
	| { type: "asked"; command: string }
);

/** Colors and cursor moves of a terminal, which mean nothing here. A line rewritten in place keeps its last form. */
export const plain = (text: string) =>
	text
		// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the characters to remove
		.replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g, "")
		.replace(/\r\n/g, "\n")
		.replace(/[^\n]*\r(?!\n)/g, "");

export function fold(rows: StepRow[]): Item[] {
	const items: Item[] = [];
	const tools = new Map<string, Item & Tool>();
	for (const { id: key, at, step } of rows) {
		switch (step.type) {
			case "said":
			case "thinking":
			case "note":
				if (step.text.trim()) items.push({ key, rows: 1, type: step.type, text: step.text });
				break;
			case "message":
				items.push({ key, rows: 1, type: "message", from: step.from, text: step.text });
				break;
			case "model": {
				const last = items.findLast((item) => item.type === "model");
				if (last?.type === "model" && last.model === step.model) break;
				items.push({ key, rows: 1, type: "model", model: step.model, why: step.why ?? null });
				break;
			}
			case "approval": {
				const line = step.command.split("\n")[0]!;
				const tool = items.findLast((item) => item.type === "tool");
				if (tool?.type === "tool" && tool.ok === null && line.startsWith(tool.title)) {
					tool.asked = true;
					tool.rows++;
					break;
				}
				items.push({ key, rows: 1, type: "asked", command: step.command });
				break;
			}
			case "tool": {
				const { id, kind, title } = step;
				const rest = { output: null, ok: null, asked: false, code: null, edits: [], endedAt: null };
				const tool: Item & Tool = { key, rows: 1, type: "tool", id, kind, title, at, ...rest };
				tools.set(id, tool);
				items.push(tool);
				break;
			}
			case "tool_done": {
				const tool = tools.get(step.id);
				if (!tool) break;
				tool.output = plain(step.output);
				tool.ok = step.ok;
				tool.code = step.code ?? null;
				tool.endedAt = at;
				tool.rows++;
				break;
			}
			case "edit": {
				const tool = step.id ? tools.get(step.id) : undefined;
				if (tool) {
					tool.edits.push({ path: step.path, diff: step.diff });
					tool.rows++;
				} else items.push({ key, rows: 1, type: "edit", path: step.path, diff: step.diff });
			}
		}
	}
	return together(items);
}

/** Three or more looks in a row become one line. One that failed stays on its own. */
function together(items: Item[]): Item[] {
	const out: Item[] = [];
	let looks: (Item & Tool)[] = [];
	const flush = () => {
		if (looks.length < 3) out.push(...looks);
		else {
			const rows = looks.reduce((sum, one) => sum + one.rows, 0);
			out.push({ type: "looked", key: looks[0]!.key, rows, tools: looks });
		}
		looks = [];
	};
	for (const item of items) {
		if (item.type === "tool" && item.kind === "read" && item.ok) looks.push(item);
		else {
			flush();
			out.push(item);
		}
	}
	flush();
	return out;
}
