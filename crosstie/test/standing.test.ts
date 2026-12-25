import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { sh, temp } from "./repo.ts";
import { World } from "./world.ts";

// Each test runs git dozens of times, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });

test("switching branch switches memory, and merging merges it", async () => {
	const w = new World();
	const start = w.learn("Everyone knows this.");
	w.git("switch", "-qc", "left");
	w.commit("left", { "left.txt": "x 1\n" });
	const left = w.learn("Left knows this.");
	w.git("switch", "-q", "main");
	w.git("switch", "-qc", "right");
	w.commit("right", { "right.txt": "x 1\n" });
	const right = w.learn("Right knows this.");

	expect(await w.state(start)).toBe("holds");
	expect(await w.state(right)).toBe("holds");
	expect(await w.one(left)).toMatchObject({
		state: "elsewhere",
		because: expect.stringMatching(/branch that isn't part/),
	});
	expect(await w.state(left, "left")).toBe("holds");
	expect(await w.state(right, "left")).toBe("elsewhere");
	w.git("merge", "-q", "--no-edit", "left");
	expect(await w.state(left)).toBe("holds");
	expect(await w.state(right)).toBe("holds");
});

test("a change to the tied code asks for a check, other changes don't", async () => {
	const w = new World();
	const port = w.learn("The port is 8787.", { ties: ["app.txt#port"] });
	const on = w.commit("host", { "app.txt": "port 8787\nhost remote\n" });
	expect(await w.state(port)).toBe("holds");
	w.commit("port", { "app.txt": "port 9000\nhost remote\n" });
	const standing = await w.one(port);
	expect(standing).toMatchObject({ state: "check", cause: { ties: [{ symbol: "port" }] } });
	expect(standing.because).toMatch(/^app\.txt#port changed since commit [0-9a-f]{7}\.$/);
	expect(await w.state(port, on)).toBe("holds");

	w.confirm(port, ["app.txt#port"]);
	expect(await w.one(port)).toMatchObject({ state: "holds", confirmed: { how: "read", at: w.head() } });
	rmSync(join(w.root, "app.txt"));
	expect((await w.one(port)).because).toMatch(/is gone/);
});

test("a revert takes what was learned with it, and what rested on that, and landing it again brings it back", async () => {
	const w = new World();
	const unrelated = w.learn("The host is local.", { ties: ["app.txt#host"] });
	const change = w.commit("port", { "app.txt": "port 9000\nhost local\n" });
	const port = w.learn("The port is 9000.");
	// Learned at the same moment, about code the revert doesn't touch.
	const beside = w.learn("The host is still local.", { ties: ["app.txt#host"] });
	w.commit("later", { "b.txt": "b\n" });
	const above = w.learn("The proxy must point at 9000.", { from: [port] });
	const top = w.learn("The docs say 9000.", { from: [above] });

	w.git("revert", "--no-edit", change);
	const reverted = w.head();
	expect(await w.one(port)).toMatchObject({ state: "undone", cause: { commit: reverted } });
	expect(await w.one(above)).toMatchObject({ state: "shaken", cause: { pieces: [port] } });
	expect(await w.state(top)).toBe("shaken");
	expect(await w.state(unrelated)).toBe("holds");
	expect(await w.state(beside)).toBe("holds");
	expect(await w.state(top, "HEAD~1")).toBe("holds");

	w.git("revert", "--no-edit", "HEAD");
	expect(await w.state(port)).toBe("holds");
	expect(await w.state(top)).toBe("holds");
	w.git("revert", "--no-edit", "HEAD");
	expect(await w.state(port)).toBe("undone");
	w.git("cherry-pick", change);
	expect(await w.state(port)).toBe("holds");
});

test("a revert that doesn't say so is found by its patch, and so is one that is done again", async () => {
	const w = new World();
	w.commit("port", { "app.txt": "port 9000\nhost local\n" });
	const port = w.learn("The port is 9000.");
	// Another change to the same file in between, far away, so the files as a whole are never the same again.
	const far = (port: string, last: string) => `port ${port}\nhost local\n${"line\n".repeat(20)}${last}\n`;
	w.commit("grow", { "app.txt": far("9000", "x") });
	w.commit("grow more", { "app.txt": far("9000", "y") });
	w.commit("more", { "app.txt": far("9000", "x") });
	const y = w.learn("Learned after y went away.");
	w.commit("y again", { "app.txt": far("9000", "y") });
	expect(await w.state(y)).toBe("undone");
	expect(await w.state(port)).toBe("holds");
});

test("an inverse patch counts when the file changed elsewhere in between", async () => {
	const file = (first: string, last: string) => `port ${first}\n${"line\n".repeat(20)}end ${last}\n`;
	const w = new World({ "app.txt": file("1", "1") });
	w.commit("port 2", { "app.txt": file("2", "1") });
	const port = w.learn("The port is 2.");
	w.commit("end", { "app.txt": file("2", "2") });
	w.commit("back to the old port", { "app.txt": file("1", "2") });
	expect(await w.state(port)).toBe("undone");
	w.commit("port 2, really", { "app.txt": file("2", "2") });
	expect(await w.state(port)).toBe("holds");
});

test("work remembered before it was committed goes with its commit", async () => {
	const w = new World();
	w.write("app.txt", "port 9000\nhost local\n");
	const port = w.learn("The port is 9000.", { ties: ["app.txt#port"], slot: "port", value: "9000" });
	expect(await w.state(port)).toBe("holds");
	// Still working on it: that is a change, not another branch.
	w.write("app.txt", "port 9001\nhost local\n");
	expect(await w.state(port)).toBe("check");
	w.write("app.txt", "port 9000\nhost local\n");
	w.git("switch", "-qc", "feature");
	const change = w.commit("port");
	expect(await w.state(port)).toBe("holds");

	w.git("switch", "-q", "main");
	w.commit("other", { "b.txt": "b\n" });
	expect(await w.one(port)).toMatchObject({
		state: "elsewhere",
		because: expect.stringMatching(/wasn't committed yet/),
	});

	w.git("merge", "-q", "--no-edit", "feature");
	expect(await w.state(port)).toBe("holds");
	w.commit("next", { "app.txt": "port 9002\nhost local\n" });
	expect(await w.state(port)).toBe("check");
	w.git("reset", "-q", "--hard", "HEAD~1");
	w.git("revert", "--no-edit", change);
	expect(await w.state(port)).toBe("undone");
});

test("the revert of a merge undoes its whole branch, and only that", async () => {
	const w = new World();
	const before = w.learn("Before.");
	w.git("switch", "-qc", "feature");
	w.commit("one", { "one.txt": "1\n" });
	const one = w.learn("One.");
	w.commit("two", { "two.txt": "2\n" });
	const two = w.learn("Two.");
	w.git("switch", "-q", "main");
	w.commit("main", { "main.txt": "m\n" });
	const main = w.learn("Main.");
	w.git("merge", "-q", "--no-ff", "--no-edit", "feature");
	const merged = w.head();
	w.git("revert", "--no-edit", "-m", "1", merged);
	const states = async () => Promise.all([before, one, two, main].map((id) => w.state(id)));
	expect(await states()).toEqual(["holds", "undone", "undone", "holds"]);
	w.git("revert", "--no-edit", "HEAD");
	expect(await states()).toEqual(["holds", "holds", "holds", "holds"]);
	// And one that doesn't say what it is.
	w.git("revert", "--no-commit", "HEAD");
	w.git("revert", "--quit");
	w.commit("clean up");
	expect(await states()).toEqual(["holds", "undone", "undone", "holds"]);
});

test("a cherry-pick and a rebase bring along what was learned", async () => {
	const w = new World();
	w.git("switch", "-qc", "feature");
	const picked = w.commit("one", { "one.txt": "1\n" });
	const one = w.learn("One.");
	w.commit("two", { "two.txt": "2\n" });
	const two = w.learn("Two.");
	w.git("switch", "-q", "main");
	w.commit("main", { "main.txt": "m\n" });
	w.git("cherry-pick", picked);
	expect(await w.state(one)).toBe("holds");
	expect(await w.state(two)).toBe("elsewhere");
	w.git("revert", "--no-edit", "HEAD");
	expect(await w.state(one)).toBe("undone");
	w.git("reset", "-q", "--hard", "HEAD~2");
	w.git("switch", "-q", "feature");
	w.git("rebase", "-q", "main");
	w.git("branch", "-f", "main");
	w.git("switch", "-q", "main");
	expect(await w.state(one)).toBe("holds");
	expect(await w.state(two)).toBe("holds");
});

/** Two commits with something learned on each, squashed onto a main that moved on. */
function squashed(change?: Record<string, string>) {
	const w = new World();
	w.git("switch", "-qc", "feature");
	const first = w.commit("one", { "one.txt": "1\n" });
	const one = w.learn("One.");
	w.commit("slip", { "slip.txt": "s\n" });
	const slip = w.learn("Slip.");
	w.git("revert", "--no-edit", "HEAD");
	const last = w.commit("two", { "two.txt": "two 2\n" });
	const two = w.learn("Two.");
	const tied = w.learn("Two is 2.", { ties: ["two.txt#two"] });
	w.git("switch", "-q", "main");
	w.commit("main", { "main.txt": "m\n" });
	w.git("merge", "-q", "--squash", "feature");
	const squash = w.commit("feature, squashed", change);
	return { w, one, two, slip, tied, first, last, squash };
}

test("a squashed branch is recognised by its whole change, also when the branch is gone", async () => {
	const { w, one, two, slip, squash } = squashed();
	w.git("branch", "-D", "feature");
	expect(await w.state(one)).toBe("holds");
	expect(await w.state(two)).toBe("holds");
	expect(await w.state(slip)).toBe("undone");
	w.git("revert", "--no-edit", squash);
	expect(await w.state(one)).toBe("undone");
});

test("a squash that was changed on the way in needs a landed event or a tie", async () => {
	const { w, one, two, tied, first, last, squash } = squashed({ "extra.txt": "e\n" });
	expect(await w.one(one)).toMatchObject({
		state: "elsewhere",
		because: expect.stringMatching(/squashed, git kept no sign/),
	});
	expect(await w.state(tied)).toBe("holds");
	w.add({ t: "landed", from: [first, last], to: squash });
	expect(await w.state(one)).toBe("holds");
	expect(await w.state(two)).toBe("holds");
	w.git("revert", "--no-edit", squash);
	expect(await w.state(two)).toBe("undone");
});

test("a landed commit that was squashed again is followed", async () => {
	const { w, one, first, squash } = squashed({ "extra.txt": "e\n" });
	w.add({ t: "landed", from: [first], to: squash });
	w.git("switch", "-qc", "release", "HEAD~2");
	const end = w.commit("everything, squashed again", { "all.txt": "a\n" });
	expect(await w.state(one)).toBe("elsewhere");
	w.add({ t: "landed", from: [squash], to: end });
	expect(await w.state(one)).toBe("holds");
});

test("amending a commit keeps what was learned on it", async () => {
	const w = new World();
	w.commit("one", { "one.txt": "1\n" });
	const one = w.learn("One.");
	w.write("one.txt", "1 and a half\n");
	w.git("commit", "-qa", "--amend", "-m", "one and a half");
	expect(await w.state(one)).toBe("holds");
	w.git("commit", "-q", "--amend", "-m", "again");
	expect(await w.state(one)).toBe("holds");
});

test("an abandoned revert on a branch isn't a revert here, and doing old work again on a branch isn't either", async () => {
	const w = new World();
	const change = w.commit("port", { "app.txt": "port 9000\nhost local\n" });
	const port = w.learn("The port is 9000.");
	w.git("revert", "--no-edit", change);
	w.git("switch", "-qc", "retry");
	w.git("cherry-pick", change);
	const retry = w.learn("On retry the port is 9000 again.");
	w.git("switch", "-q", "main");
	w.commit("b", { "b.txt": "b\n" });
	expect(await w.state(port)).toBe("undone");
	expect(await w.state(retry)).toBe("elsewhere");
	expect(await w.state(port, "retry")).toBe("holds");

	w.git("switch", "-qc", "abandoned", change);
	w.git("revert", "--no-edit", change);
	expect(await w.state(port, change)).toBe("holds");
	expect(await w.state(port, "abandoned")).toBe("undone");
});

test("confirmations and refutations count on their own branch only", async () => {
	const w = new World();
	const port = w.learn("The app has a port.", { ties: ["app.txt#port"] });
	const other = w.learn("The app has a host.");
	w.git("switch", "-qc", "a");
	w.commit("a", { "app.txt": "port 1\nhost local\n" });
	w.confirm(port, ["app.txt#port"]);
	w.refute(other);
	w.git("switch", "-q", "main");
	w.git("switch", "-qc", "b");
	w.commit("b", { "app.txt": "port 2\nhost local\n" });
	expect(await w.state(port, "a")).toBe("holds");
	expect(await w.state(port, "b")).toBe("check");
	expect(await w.state(port, "main")).toBe("holds");
	expect(await w.one(other, "a")).toMatchObject({
		state: "refuted",
		because: "It was found to be false: I tried it.",
	});
	expect(await w.state(other, "b")).toBe("holds");
	w.git("switch", "-q", "a");
	w.confirm(other);
	expect(await w.state(other, "a")).toBe("holds");
});

test("the newest value of a slot follows the history first, then the clock", async () => {
	const w = new World();
	const late = { on: "2030-01-01T00:00:00.000Z" };
	const old = w.learn("The port is 1.", { slot: "port", value: "1" }, late);
	w.commit("x");
	const now = w.learn("The port is 2.", { slot: "port", value: "2" });
	expect(await w.one(old)).toMatchObject({
		state: "replaced",
		because: "A newer piece says that port is 2, not 1.",
		cause: { pieces: [now] },
	});
	w.git("switch", "-qc", "side", "HEAD~1");
	w.commit("side");
	const side = w.learn("The port is 3.", { slot: "port", value: "3" });
	expect(await w.state(now)).toBe("elsewhere");
	expect(await w.state(old)).toBe("replaced");
	w.git("merge", "-q", "--no-edit", "main");
	expect(await w.state(now)).toBe("replaced");
	expect(await w.state(side)).toBe("holds");
	w.refute(side);
	expect(await w.state(now)).toBe("holds");
});

test("a confirmation after a premise fell keeps a piece standing", async () => {
	const w = new World();
	const port = w.learn("The port is 8787.", { ties: ["app.txt#port"] });
	const proxy = w.learn("The proxy works.", { from: [port] });
	w.confirm(proxy);
	w.write("app.txt", "port 1\nhost local\n");
	expect(await w.state(proxy)).toBe("shaken");
	w.confirm(proxy, [], { on: new Date(Date.now() + 5000).toISOString() });
	expect(await w.state(proxy)).toBe("holds");
	w.commit("port 1");
	w.confirm(proxy);
	expect(await w.state(proxy)).toBe("holds");
	w.commit("port 2", { "app.txt": "port 2\nhost local\n" });
	expect(await w.state(proxy)).toBe("shaken");
});

test("an old commit, a detached HEAD, and names that don't exist", async () => {
	const w = new World();
	const first = w.head();
	const early = w.learn("Early.");
	w.commit("x", { "app.txt": "port 1\nhost local\n" });
	const later = w.learn("Later.");
	w.git("checkout", "-q", "--detach", first);
	expect(await w.state(early)).toBe("holds");
	expect(await w.one(later)).toMatchObject({
		state: "elsewhere",
		because: expect.stringMatching(/^It was learned later/),
	});
	w.commit("on no branch", { "c.txt": "c\n" });
	const loose = w.learn("Loose.");
	expect(await w.state(loose)).toBe("holds");
	expect(await w.state(loose, "main")).toBe("elsewhere");
	await expect(w.standing("nope")).rejects.toThrow('There is no commit "nope"');
	await expect(w.standing("--all")).rejects.toThrow("There is no commit");
});

test("a repository without a commit, and its first commit", async () => {
	const w = new World();
	rmSync(join(w.root, ".git"), { recursive: true });
	w.git("init", "-q", "-b", "main");
	const port = w.learn("The port is 8787.", { ties: ["app.txt#port"] });
	const plain = w.learn("Plain.");
	expect(await w.state(port)).toBe("holds");
	w.commit("first");
	expect(await w.state(port)).toBe("holds");
	expect(await w.state(plain)).toBe("holds");
	w.commit("port", { "app.txt": "port 1\n" });
	expect(await w.state(port)).toBe("check");
});

test("a shallow clone says that it can't tell, until it can", async () => {
	const w = new World();
	const old = w.learn("Old.");
	const tied = w.learn("The port is 8787.", { ties: ["app.txt#port"] });
	w.commit("two", { "b.txt": "b\n" });
	w.commit("three", { "c.txt": "c\n" });
	const fresh = w.learn("Fresh.");
	const clone = join(temp(), "clone");
	execFileSync("git", ["clone", "-q", "--depth", "1", `file://${w.root}`, clone], { stdio: "pipe" });
	const { standings } = await w.open(clone);
	const states = async () => new Map((await standings.at(w.events)).map((s) => [s.piece.id, s]));
	const before = await states();
	expect(before.get(old)).toMatchObject({ state: "check", because: expect.stringMatching(/shallow/) });
	expect(before.get(tied)!.state).toBe("holds");
	expect(before.get(fresh)!.state).toBe("holds");
	sh(clone, "fetch", "-q", "--unshallow");
	expect((await states()).get(old)!.state).toBe("holds");
});

test("commits that this repository never had", async () => {
	const w = new World();
	const lost = w.learn("Lost.", {}, { at: "1".repeat(40) });
	const tied = w.learn("The host is local.", { ties: ["app.txt#host"] }, { at: "2".repeat(40) });
	expect(await w.one(lost)).toMatchObject({
		state: "elsewhere",
		because: expect.stringMatching(/doesn't have/),
	});
	expect(await w.state(tied)).toBe("holds");
});

test("a damaged cache is made again", async () => {
	const w = new World();
	const port = w.learn("The port is 8787.", { ties: ["app.txt#port"] });
	expect(await w.state(port)).toBe("holds");
	const file = join(w.root, ".git", "crosstie", "commits.db");
	for (const end of ["-wal", "-shm"]) rmSync(file + end, { force: true });
	writeFileSync(file, "not a database, but long enough to be looked at as if it were one".repeat(40));
	const { standings } = await w.open();
	expect((await standings.at(w.events))[0]!.state).toBe("holds");
});

test("settings of the person don't change what is seen", async () => {
	const w = new World();
	for (const [name, value] of [
		["diff.noprefix", "true"],
		["diff.external", "false"],
		["log.showSignature", "true"],
		["diff.context", "0"],
		["color.ui", "always"],
		["log.diffMerges", "combined"],
		["status.showUntrackedFiles", "no"],
	]) {
		w.git("config", name!, value!);
	}
	const change = w.commit("a b\tc", { 'some dir/é "x".txt': "x 1\n-- not a header\n" });
	const piece = w.learn("X.", { ties: ['some dir/é "x".txt#x'] });
	w.commit("other", { "o.txt": "o\n" });
	w.git("rm", "-q", "-r", "some dir");
	w.commit("away");
	expect(await w.state(piece)).toBe("undone");
	w.git("checkout", change, "--", "some dir");
	w.commit("and back");
	expect(await w.state(piece)).toBe("holds");
});
