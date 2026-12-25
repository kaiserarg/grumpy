import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { command, hosts, setups, write } from "../src/init.ts";
import { temp } from "./repo.ts";

const apply = (root: string) => {
	const all = setups(root, ["crosstie"], hosts);
	for (const setup of all) write(root, setup);
	return all;
};
const text = (root: string, path: string) => readFileSync(join(root, path), "utf8");

test("init adds to what is there, and a second time changes nothing", () => {
	const root = temp();
	mkdirSync(join(root, ".codex"));
	writeFileSync(
		join(root, ".mcp.json"),
		'{\n    "mcpServers": { "other": { "command": "x" } },\n    "more": 1\n}',
	);
	writeFileSync(join(root, ".codex", "config.toml"), 'model = "m"\n[mcp_servers.other]\ncommand = "x"');
	writeFileSync(join(root, "CLAUDE.md"), "# Mine\n");
	expect(apply(root).every(({ next }) => next !== null)).toBe(true);

	const config = JSON.parse(text(root, ".mcp.json"));
	expect(config).toMatchObject({ more: 1, mcpServers: { other: { command: "x" } } });
	expect(config.mcpServers.crosstie).toEqual({ type: "stdio", command: "crosstie", args: ["mcp"] });
	expect(text(root, ".mcp.json")).toContain('\n    "more": 1');
	expect(text(root, ".codex/config.toml")).toBe(
		'model = "m"\n[mcp_servers.other]\ncommand = "x"\n\n[mcp_servers.crosstie]\ncommand = "crosstie"\nargs = ["mcp"]\n',
	);
	expect(text(root, "CLAUDE.md")).toBe("# Mine\n\n@AGENTS.md\n");
	expect(text(root, "AGENTS.md")).toContain("`recall`");
	expect(apply(root).every(({ next, problem }) => next === null && !problem)).toBe(true);
});

test("a file with comments in it is left alone", () => {
	const root = temp();
	const mine = '{\n  // mine\n  "mcpServers": {}\n}';
	writeFileSync(join(root, ".mcp.json"), mine);
	expect(apply(root)[0]).toMatchObject({ next: null, problem: expect.stringContaining("by hand") });
	expect(text(root, ".mcp.json")).toBe(mine);
});

test("the short command is used only when it is this copy", () => {
	const folder = temp();
	const cli = join(folder, "cli.ts");
	writeFileSync(cli, "");
	const [mine, other] = [temp(), temp()];
	symlinkSync(cli, join(mine, "crosstie"));
	writeFileSync(join(other, "crosstie"), "");
	expect(command(cli, `/nowhere::${mine}`)).toEqual(["crosstie"]);
	expect(command(cli, other)).toEqual(["node", cli]);
});
