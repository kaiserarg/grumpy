import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { open } from "../src/index.ts";
import { by, repo, sh, temp } from "./repo.ts";

async function start(files: Record<string, string>) {
	const root = repo(files);
	const memory = await open(root);
	onTestFinished(() => memory.close());
	const learn = async (claim: string, more: object = {}) =>
		(await memory.remember({ kind: "fact", claim, by, ...more })).piece.id;
	return {
		root,
		memory,
		learn,
		write: (path: string, text: string) => writeFileSync(join(root, path), text),
	};
}

test("tied code as the piece saw it, also when it was written before the commit", async () => {
	const { root, memory, learn, write } = await start({
		"a.ts": "export const port = 1;\nexport const b = 2;\n",
	});
	write("a.ts", "export const port = 5;\nexport const b = 2;\n");
	const id = await learn("The port is 5.", { ties: ["a.ts#port"] });
	const was = "export const port = 5;";
	expect(await memory.code(id)).toMatchObject([{ path: "a.ts", was, now: was }]);
	sh(root, "commit", "-qam", "port 5");
	write("a.ts", "// new\nexport const port = 6;\n");
	expect(await memory.code(id)).toMatchObject([{ was, now: "export const port = 6;" }]);
	write("a.ts", "// nothing\n");
	expect(await memory.code(id)).toMatchObject([{ was, now: null }]);
	expect(await memory.code(id, "HEAD")).toMatchObject([{ was, now: was }]);
});

test("a link that leads out of the repository isn't followed", async () => {
	const { root, memory, learn, write } = await start({ "a.txt": "one\n" });
	mkdirSync(join(root, "in"));
	write("in/b.txt", "inside\n");
	sh(root, "add", "-A");
	sh(root, "commit", "-qm", "in");
	const id = await learn("The file says inside.", { ties: ["in/b.txt"] });
	const outside = temp();
	writeFileSync(join(outside, "b.txt"), "secret\n");
	sh(root, "rm", "-rq", "in");
	symlinkSync(outside, join(root, "in"));
	expect(JSON.stringify(await memory.code(id))).not.toContain("secret");
});

test("a withdrawal can be looked at first", async () => {
	const { memory, learn } = await start({ "a.txt": "one\n" });
	const run = { ...by, run: "r1" };
	const below = await learn("The queue keeps its order.", { by: run });
	const above = await learn("Workers may rely on the first job being oldest.", { from: [below] });
	const top = await learn("The report lists jobs by age.", { from: [above] });
	const falls = await memory.withdrawing({ run: "r1" });
	expect(falls.taken).toEqual([below]);
	expect(new Set(falls.falls)).toEqual(new Set([above, top]));
	expect((await memory.standing()).map(({ state }) => state)).toEqual(["holds", "holds", "holds"]);
	expect(new Set(await memory.withdraw({ run: "r1" }, "Wrong", by))).toEqual(new Set([below, above, top]));
	expect(await memory.withdrawing({ run: "r1" })).toEqual({ taken: [], falls: [] });
});
