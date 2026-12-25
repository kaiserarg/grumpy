import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

/** What a coding tool needs to use the memory, file by file. */
export type Setup = {
	path: string;
	/** What to add, for someone who does it by hand. */
	add: string;
	/** The whole file with that in it. Null: it is there already. */
	next: string | null;
	/** Why we can't write it ourselves. */
	problem?: string;
};

export const hosts = ["claude", "codex", "cursor"] as const;
export type Host = (typeof hosts)[number];

export const LINES = `## Project memory

- Before you plan or edit, call \`recall\` (Crosstie) with the files you will touch. To know what was decided about the product, call \`ask\`.
- If a decision is missing or doesn't work in the code, call \`question\`. Don't decide it yourself.
- When you learn something the code doesn't say (a decision and why, a rule, an approach that failed), call \`remember\`, tied to the code it is about.
- A piece marked \`check\` may be out of date: look at the code, then \`confirm\` or \`refute\` it.
`;

/** How this machine starts Crosstie: by name if it is on the PATH, else by where this copy is. */
export function command(cli: string, path = process.env.PATH ?? ""): string[] {
	for (const folder of path.split(delimiter)) {
		const found = folder && join(folder, "crosstie");
		if (found && existsSync(found) && realpathSync(found) === realpathSync(cli)) return ["crosstie"];
	}
	return ["node", cli];
}

export function setups(root: string, start: string[], wanted: readonly Host[]): Setup[] {
	const read = (path: string) =>
		existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null;
	const [run = "", ...args] = start;

	const json = (path: string, more: string[]): Setup => {
		const entry = { type: "stdio", command: run, args: [...args, "mcp", ...more] };
		const add = JSON.stringify({ mcpServers: { crosstie: entry } }, null, 2);
		const old = read(path);
		if (old === null || !old.trim()) return { path, add, next: `${add}\n` };
		try {
			const config = JSON.parse(old);
			const servers = config.mcpServers ?? {};
			if (typeof servers !== "object" || Array.isArray(config) || Array.isArray(servers)) throw new Error();
			if (servers.crosstie) return { path, add, next: null };
			const indent = /^[ \t]+/m.exec(old)?.[0] ?? 2;
			const next = { ...config, mcpServers: { ...servers, crosstie: entry } };
			return { path, add, next: `${JSON.stringify(next, null, indent)}\n` };
		} catch {
			return { path, add, next: null, problem: "This file isn't plain JSON, so add it by hand." };
		}
	};
	const text = (path: string, add: string, has: RegExp): Setup => {
		const old = read(path);
		if (old && has.test(old)) return { path, add, next: null };
		return { path, add, next: old?.trim() ? `${old.trimEnd()}\n\n${add}` : add };
	};

	const all: Setup[] = [];
	if (wanted.includes("claude")) all.push(json(".mcp.json", []));
	if (wanted.includes("codex")) {
		// A JSON string is a TOML string too.
		const add = `[mcp_servers.crosstie]\ncommand = ${JSON.stringify(run)}\nargs = ${JSON.stringify([...args, "mcp"])}\n`;
		all.push(text(".codex/config.toml", add, /^\s*\[\s*mcp_servers\s*\.\s*["']?crosstie["']?\s*\]/m));
	}
	// Cursor doesn't say in which folder it starts a server, so it fills in the folder itself.
	// biome-ignore lint/suspicious/noTemplateCurlyInString: Cursor reads it
	if (wanted.includes("cursor")) all.push(json(".cursor/mcp.json", ["${workspaceFolder}"]));
	all.push(text("AGENTS.md", LINES, /crosstie/i));
	// Claude Code reads CLAUDE.md, which can bring in the other.
	if (wanted.includes("claude")) all.push(text("CLAUDE.md", "@AGENTS.md\n", /@(\.\/)?AGENTS\.md|crosstie/i));
	return all;
}

export function write(root: string, setup: Setup) {
	if (setup.next === null) return;
	const path = join(root, setup.path);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, setup.next);
}
