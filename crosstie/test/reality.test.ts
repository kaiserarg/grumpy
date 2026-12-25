// Git as people really use it: histories that were rewritten, merged badly, or cut short.

import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import { sh, temp } from "./repo.ts";
import { World } from "./world.ts";

vi.setConfig({ testTimeout: 60_000 });

const lines = (first: string, last: string, middle = "line\n".repeat(12)) =>
	`port ${first}\n${middle}host ${last}\n`;
/** Runs git where it is expected to stop at a conflict. */
function stops(w: World, ...args: string[]) {
	expect(() => w.git(...args)).toThrow();
}
const quiet = ["-c", "core.editor=true"];

describe("the same work under another id", () => {
	test("a rebase and a cherry-pick with a conflict on the way", async () => {
		const w = new World({ "app.txt": "port 1\nhost local\n" });
		w.git("switch", "-qc", "feature");
		const change = w.commit("Port 2", { "app.txt": "port 2\nhost local\n" });
		const plain = w.learn("Two is a good port.");
		const tied = w.learn("The port is 2.", { ties: ["app.txt#port"] });
		w.git("switch", "-q", "main");
		w.commit("Remote host", { "app.txt": "port 1\nhost remote\n" });
		w.git("switch", "-qc", "release");
		stops(w, "cherry-pick", change);
		expect(await w.state(plain)).toBe("elsewhere");
		w.write("app.txt", "port 2\nhost remote\n");
		w.git("add", "-A");
		w.git(...quiet, "cherry-pick", "--continue");
		expect(await w.state(plain)).toBe("holds");
		expect(await w.state(tied)).toBe("holds");
		w.git("revert", "--no-edit", "HEAD");
		expect(await w.state(plain)).toBe("undone");

		w.git("switch", "-q", "feature");
		stops(w, "rebase", "main");
		w.write("app.txt", "port 2\nhost remote\n");
		w.git("add", "-A");
		w.git(...quiet, "rebase", "--continue");
		expect(await w.state(plain)).toBe("holds");
		expect(await w.state(plain, "main")).toBe("elsewhere");
	});

	test("two commits of one second with one message are not the same work", async () => {
		const w = new World();
		const when = { GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z" };
		const make = (branch: string, file: string) => {
			w.git("switch", "-qc", branch, "main");
			w.write(file, "x\n");
			w.git("add", "-A");
			w.git("commit", "-qm", "wip", `--date=${when.GIT_AUTHOR_DATE}`);
		};
		make("a", "a.txt");
		const one = w.learn("A.");
		make("b", "b.txt");
		w.git("switch", "-q", "main");
		w.commit("x");
		w.git("cherry-pick", "b");
		expect(await w.state(one)).toBe("elsewhere");
	});

	test("a rebase that puts commits together, onto a main that moved, and one that drops a commit", async () => {
		const w = new World();
		w.git("switch", "-qc", "feature");
		w.commit("Parser", { "parser.txt": "a 1\n" });
		const first = w.learn("First.");
		w.commit("fixup! Parser", { "parser.txt": "a 2\n" });
		const second = w.learn("Second.");
		w.commit("Trial", { "trial.txt": "t\n" });
		const trial = w.learn("Trial.");
		w.git("switch", "-q", "main");
		w.commit("main", { "main.txt": "m\n" });
		w.git("switch", "-qc", "all", "feature");
		w.git("-c", "sequence.editor=true", "rebase", "-q", "-i", "--autosquash", "main");
		const all = async () => Promise.all([first, second, trial].map((id) => w.state(id)));
		expect(await all()).toEqual(["holds", "holds", "holds"]);

		w.git("switch", "-q", "feature");
		w.git("-c", "sequence.editor=sed -i /Trial/d", "rebase", "-q", "-i", "--autosquash", "main");
		w.git("branch", "-D", "all");
		// The parser came along. What the dropped commit taught didn't.
		expect((await all())[0]).toBe("holds");
		expect((await all())[2]).toBe("elsewhere");
	});

	test("a branch squashed by hand, or after its branch was deleted", async () => {
		const w = new World();
		w.git("switch", "-qc", "feature");
		w.commit("one", { "one.txt": "1\n" });
		const one = w.learn("One.");
		w.commit("two", { "two.txt": "2\n" });
		w.commit("three", { "one.txt": "3\n" });
		w.git("reset", "-q", "--soft", "main");
		w.git("commit", "-qm", "All of it");
		expect(await w.state(one)).toBe("holds");

		w.git("switch", "-qc", "other", "main");
		w.commit("four", { "four.txt": "4\n" });
		const four = w.learn("Four.");
		w.commit("five", { "five.txt": "5\n" });
		w.git("switch", "-q", "main");
		w.commit("main", { "main.txt": "m\n" });
		w.git("merge", "-q", "--squash", "other");
		w.commit("other (#5)");
		w.git("branch", "-D", "other");
		expect(await w.state(four)).toBe("holds");
	});

	test("cherry-pick -x says where it came from, also when little is left of it", async () => {
		const w = new World({ "app.txt": "port 1\nhost local\n" });
		const change = w.commit("Port 2", { "app.txt": "port 2\nhost local\n", "b.txt": "b\n" });
		const port = w.learn("Two is a good port.");
		w.git("switch", "-qc", "release", "HEAD~1");
		w.commit("r", { "app.txt": "port 7\nhost local\n" });
		stops(w, "cherry-pick", "-x", change);
		w.write("app.txt", "port 2 for now\nhost local\n");
		rmSync(join(w.root, "b.txt"), { force: true });
		w.git("add", "-A");
		w.git("commit", "-q", "--no-edit", "--date=2026-01-01T00:00:00Z", "--cleanup=whitespace");
		expect(w.git("log", "-1", "--format=%B")).toContain("cherry picked from");
		expect(await w.state(port)).toBe("holds");

		// The revert was made on main, and picked with a conflict too: it names the commit of main.
		w.git("switch", "-q", "main");
		w.git("revert", "--no-edit", change);
		const back = w.head();
		w.git("switch", "-q", "release");
		stops(w, "cherry-pick", "-x", back);
		w.write("app.txt", "port 7 again\nhost local\n");
		w.git("add", "-A");
		w.git(...quiet, "cherry-pick", "--continue");
		expect(await w.state(port)).toBe("undone");
	});

	test("an amended commit of a rebase, and one amended after a push", async () => {
		const w = new World();
		w.git("switch", "-qc", "feature");
		w.commit("one", { "one.txt": "1\n" });
		const one = w.learn("One.");
		w.git("switch", "-q", "main");
		w.commit("main", { "main.txt": "m\n" });
		w.git("switch", "-q", "feature");
		w.git("rebase", "-q", "main");
		w.write("one.txt", "1, better\n");
		w.git("commit", "-qa", "--amend", "-m", "one, better");
		expect(await w.state(one)).toBe("holds");
		// Someone else, who has both ids but not our reflog.
		const clone = join(temp(), "c");
		w.git("branch", "old", "ORIG_HEAD");
		sh(w.root, "clone", "-q", w.root, clone);
		const { standings } = await w.open(clone);
		expect((await standings.at(w.events))[0]!.state).not.toBe("undone");
	});
});

describe("reverts", () => {
	test("a revert of a revert of a revert, with work in between and conflicts", async () => {
		const w = new World({ "app.txt": lines("1", "a") });
		const change = w.commit("Port 2", { "app.txt": lines("2", "a") });
		const port = w.learn("Two is a good port.");
		const states: string[] = [];
		for (const last of ["b", "c", "d"]) {
			w.commit(`host ${last}`, { "app.txt": lines(states.length % 2 ? "1" : "2", last) });
			w.git("revert", "--no-edit", states.length ? "HEAD~1" : change);
			states.push(await w.state(port));
		}
		expect(states).toEqual(["undone", "holds", "undone"]);
	});

	test("a revert that had a conflict still says what it takes back", async () => {
		const w = new World({ "app.txt": "port 1\nhost local\n" });
		const change = w.commit("Port 2", { "app.txt": "port 2\nhost local\n" });
		const port = w.learn("Two is a good port.");
		w.commit("Remote", { "app.txt": "port 2\nhost remote\n" });
		stops(w, "revert", "--no-edit", change);
		w.write("app.txt", "port 1\nhost remote\n");
		w.git("add", "-A");
		w.git(...quiet, "revert", "--continue");
		expect(await w.state(port)).toBe("undone");
		// Taken back by hand, in other words and another shape.
		w.commit("Two after all", { "app.txt": "port 2\nhost remote\n" });
		expect(await w.state(port)).toBe("holds");
	});

	test("several commits taken back in one", async () => {
		const w = new World();
		w.commit("one", { "one.txt": "1\n" });
		const one = w.learn("One.");
		w.commit("two", { "two.txt": "2\n" });
		const two = w.learn("Two.");
		w.commit("three", { "three.txt": "3\n" });
		const three = w.learn("Three.");
		w.git("revert", "--no-commit", "HEAD~2..HEAD");
		w.commit("Back to one");
		expect(await w.state(one)).toBe("holds");
		expect(await w.state(two)).toBe("undone");
		expect(await w.state(three)).toBe("undone");
		w.git("revert", "--no-edit", "HEAD");
		expect(await w.state(two)).toBe("holds");
	});

	test("GitHub's button: a pull request that only names the number of the other", async () => {
		const w = new World({ "app.txt": "port 1\nhost local\n" });
		w.commit("Port 2 (#12)", { "app.txt": "port 2\nhost local\n", "b.txt": "b\n" });
		const port = w.learn("Two is a good port.");
		w.commit("Port 2 again (#120)", { "c.txt": "b\n" });
		const other = w.learn("Other.");
		w.commit("host", { "app.txt": "port 2\nhost remote\n" });
		// Not an exact inverse: somebody kept b.txt.
		w.commit('Revert "Port 2" (#13)\n\nReverts someone/app#12', { "app.txt": "port 1\nhost remote\n" });
		expect(await w.state(port)).toBe("undone");
		expect(await w.state(other)).toBe("holds");
		w.commit('Revert "Revert "Port 2"" (#14)\n\nReverts someone/app#13', {
			"app.txt": "port 2\nhost remote\n",
		});
		expect(await w.state(port)).toBe("holds");
	});

	test("a revert that takes back only a part leaves the rest standing", async () => {
		const w = new World();
		const change = w.commit("both", { "app.txt": "port 2\nhost local\n", "b.txt": "b 1\n" });
		const port = w.learn("The port is 2.", { ties: ["app.txt#port"] });
		const b = w.learn("b is 1.", { ties: ["b.txt#b"] });
		w.git("revert", "--no-edit", change);
		w.git("checkout", change, "--", "b.txt");
		w.git("commit", "-q", "--amend", "--no-edit");
		expect(await w.state(port)).toBe("undone");
		expect(await w.state(b)).toBe("holds");
	});

	test("a file that was renamed before its commit was reverted", async () => {
		const w = new World({ "app.txt": lines("1", "a") });
		const change = w.commit("Port 2", { "app.txt": lines("2", "a") });
		const port = w.learn("The port is 2.", { ties: ["app.txt#port"] });
		w.git("mv", "app.txt", "main.txt");
		w.commit("Another name");
		w.git("revert", "--no-edit", change);
		expect(w.git("show", "HEAD:main.txt")).toMatch(/^port 1/);
		expect(await w.state(port)).toBe("undone");
	});
});

describe("less than everything", () => {
	test("commit dates that are wrong", async () => {
		const w = new World();
		const dated = (date: string, message: string, files: Record<string, string>) => {
			for (const [path, text] of Object.entries(files)) w.write(path, text);
			w.git("add", "-A");
			process.env.GIT_COMMITTER_DATE = date;
			try {
				w.git("commit", "-qm", message, `--date=${date}`);
			} finally {
				delete process.env.GIT_COMMITTER_DATE;
			}
			return w.head();
		};
		const change = dated("2035-01-01T00:00:00Z", "one", { "one.txt": "1\n" });
		const one = w.learn("One.");
		for (let i = 0; i < 8; i++) dated("2001-01-01T00:00:00Z", `old ${i}`, { "o.txt": `${i}\n` });
		w.git("switch", "-qc", "side");
		dated("1999-01-01T00:00:00Z", "side", { "s.txt": "s\n" });
		const side = w.learn("Side.");
		w.git("switch", "-q", "main");
		dated("2040-01-01T00:00:00Z", "main", { "m.txt": "m\n" });
		expect(await w.state(one)).toBe("holds");
		expect(await w.state(side)).toBe("elsewhere");
		w.git("revert", "--no-edit", change);
		expect(await w.state(one)).toBe("undone");
		expect(await w.state(one, "side")).toBe("holds");
	});

	test("a shallow clone that knows the revert but not what it reverted", async () => {
		const w = new World();
		const change = w.commit("one", { "one.txt": "1\n" });
		const one = w.learn("One.");
		const tied = w.learn("File one says 1.", { ties: ["one.txt"] });
		w.commit("two", { "two.txt": "2\n" });
		w.git("revert", "--no-edit", change);
		const clone = join(temp(), "c");
		execFileSync("git", ["clone", "-q", "--depth", "1", `file://${w.root}`, clone], { stdio: "pipe" });
		const { standings } = await w.open(clone);
		const states = new Map((await standings.at(w.events)).map((s) => [s.piece.id, s.state]));
		expect(states.get(one)).not.toBe("holds");
		expect(states.get(tied)).not.toBe("holds");
	});

	test("in the middle of a rebase, then aborted", async () => {
		const w = new World({ "app.txt": "port 1\n" });
		w.git("switch", "-qc", "f");
		w.commit("a", { "a.txt": "a\n" });
		const a = w.learn("A.");
		w.commit("p", { "app.txt": "port 2\n" });
		const p = w.learn("P.");
		w.git("switch", "-q", "main");
		w.commit("m", { "app.txt": "port 3\n" });
		w.git("switch", "-q", "f");
		expect(() => w.git("rebase", "main")).toThrow();
		expect(await w.state(a)).toBe("holds");
		expect(await w.state(p)).toBe("elsewhere");
		w.git("rebase", "--abort");
		expect(await w.state(p)).toBe("holds");
	});

	test("commits that git has thrown away, and a commit graph", async () => {
		const w = new World();
		w.git("switch", "-qc", "f");
		w.commit("a", { "a.txt": "a 1\n" });
		const a = w.learn("A.");
		const tied = w.learn("A is 1.", { ties: ["a.txt#a"] });
		w.write("a.txt", "a 1\nb\n");
		w.git("commit", "-qa", "--amend", "-m", "aa");
		w.git("reflog", "expire", "--expire=now", "--all");
		w.git("gc", "-q", "--prune=now");
		expect(await w.state(a)).toBe("elsewhere");
		expect(await w.state(tied)).toBe("holds");
		w.git("commit-graph", "write", "--reachable");
		expect(await w.state(tied)).toBe("holds");
	});

	test("an octopus merge, and one that kept nothing of the other side", async () => {
		const w = new World();
		for (const b of ["a", "b", "c"]) {
			w.git("switch", "-qc", b, "main");
			w.commit(b, { [`${b}.txt`]: `${b} 1\n` });
			w.learn(`On ${b}.`, { ties: [`${b}.txt#${b}`] });
		}
		w.git("switch", "-q", "main");
		w.git("merge", "-q", "--no-edit", "a", "b");
		w.git("merge", "-q", "--no-edit", "-s", "ours", "c");
		expect((await w.standing()).map((s) => s.state)).toEqual(["holds", "holds", "check"]);
		// Keeps the first parent, which is a. The files are as they were there.
		w.git("revert", "--no-edit", "-m", "1", "HEAD~1");
		expect((await w.standing()).map((s) => s.state)).toEqual(["holds", "undone", "undone"]);
	});

	test("an orphan branch", async () => {
		const w = new World();
		const main = w.learn("Main.");
		w.git("switch", "-q", "--orphan", "pages");
		expect(await w.state(main)).toBe("elsewhere");
		w.commit("pages", { "index.html": "x\n" });
		const pages = w.learn("Pages.");
		expect(await w.state(main)).toBe("elsewhere");
		w.git("switch", "-q", "main");
		expect(await w.state(pages)).toBe("elsewhere");
	});
});
