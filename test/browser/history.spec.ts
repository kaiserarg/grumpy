import type { Plan } from "../../src/gate/messages";
import type { AgentToken, Device } from "../../src/gate/records";
import { fakeGate, operation, server } from "./fake-gate";
import { expect, inspect, item, type Meet, menu, test } from "./people";

const agent = (id: string, name: string, lastUsedAt: number | null): AgentToken => ({
	id,
	name,
	serverIds: null,
	createdBy: "Ann",
	createdAt: 1,
	lastUsedAt,
});
const device = { id: "d1", key: "phone-key", name: "Phone", person: "Ann", mine: true } as Device;
const about = (devices: string[]) => ({
	hostname: "web-1",
	version: "0.1.0",
	policyHash: "",
	policy: { version: 1 as const, rules: [] },
	databases: [],
	devices,
	paused: false,
});
const update = {
	kind: "database.update" as const,
	database: "shop",
	table: { schema: "public", name: "orders" },
	where: [{ column: "status", is: "=" as const, value: "pending" }],
	set: { status: "shipped" },
};

async function start(meet: Meet) {
	const ann = await meet("Ann", { workspace: "Ann Co" });
	return { ...ann, home: `/w/${ann.workspaceId}`, gate: await fakeGate(ann.page, ann.workspaceId) };
}

test("setup shows how far it really is, then goes away", async ({ meet }) => {
	const { page, home, gate } = await start(meet);
	await page.goto(home);
	const setup = page.getByRole("region", { name: "Setup" });
	await expect(setup).toContainText("0 of 3 done");
	await inspect(page, "Home");

	gate.servers = [server({ about: about([]) })];
	gate.agents = [agent("t1", "Claude Code", null)];
	gate.devices = [device];
	await page.reload();
	await expect(setup).toContainText("1 of 3 done");
	await expect(setup).toContainText("no server trusts it yet");
	await inspect(page, "Home");

	// The agent's first question arrives while the page is open.
	gate.agents = [agent("t1", "Claude Code", Date.now())];
	gate.servers = [server({ about: about(["phone-key"]) })];
	const look = { kind: "file.list" as const, path: "/srv/app" };
	gate.tell(operation({ summary: "List /srv/app", operation: look, state: "done" }));
	await expect(setup).toHaveCount(0);
	await expect(page.getByText("No changes yet")).toBeVisible();
	await expect(item(page, "List /srv/app")).toHaveCount(0);
});

test("home shows what waits, live, and which servers are there", async ({ meet }) => {
	const { page, home, gate } = await start(meet);
	gate.servers = [
		server(),
		server({ id: "s2", name: "database-2", online: false }),
		server({ id: "s3", name: "new-3", enrolledAt: null, online: false }),
	];
	gate.online = ["s1"];
	await page.goto(home);
	const servers = page.getByRole("region", { name: "Servers" }).getByRole("listitem");
	await expect(servers).toContainText(["Online", "Offline", "Not connected yet"]);
	const waiting = page.getByRole("region", { name: "Waiting for you" });
	await expect(waiting).toHaveCount(0);

	const asked = operation({ summary: "Change 37 rows in shop/public.orders" });
	gate.tell(asked);
	await expect(waiting).toContainText("1 waiting for approval");
	await expect(waiting.getByRole("link", { name: asked.summary })).toHaveAttribute(
		"href",
		`${home}/approvals/${asked.id}`,
	);
	await inspect(page, "Home");
	await expect(page).toHaveTitle(/^\(1\) Home/);
	gate.tell({ ...asked, state: "denied", decidedBy: "Ann", updatedAt: Date.now() + 1 });
	await expect(waiting).toHaveCount(0);
	await expect(page).toHaveTitle(/^Home/);
	await expect(page.getByRole("region", { name: "Last changes" })).toContainText("Denied by Ann.");
});

test("history has filters, pages and an empty state", async ({ meet }) => {
	const { page, home, gate } = await start(meet);
	await page.goto(home);
	await menu(page, "History");
	await expect(page.getByText("Nothing yet")).toBeVisible();
	await inspect(page, "History");

	gate.servers = [server(), server({ id: "s2", name: "database-2" })];
	gate.agents = [agent("t1", "Claude Code", 1), agent("t2", "Codex", 1)];
	const now = Date.now();
	gate.operations = Array.from({ length: 60 }, (_, n) =>
		operation({
			id: `op${n}`,
			summary: `Read file number ${n};`,
			operation: { kind: "file.read", path: `/srv/${n}`, offset: 0, length: 10 },
			state: "done",
			createdAt: now - n * 3_600_000,
			updatedAt: now - n * 3_600_000,
			...(n === 3 && { askedBy: "Codex", serverId: "s2", serverName: "database-2" }),
			...(n === 4 && {
				state: "refused" as const,
				answer: {
					state: "refused" as const,
					decision: {
						outcome: "never" as const,
						critical: false,
						reason: "/etc/shadow is always protected.",
						ruleId: null,
					},
				},
			}),
		}),
	);
	await page.reload();
	const rows = page.getByRole("main").getByRole("listitem");
	await expect(rows).toHaveCount(50);
	await expect(item(page, "number 4;")).toContainText("/etc/shadow is always protected.");
	await inspect(page, "History");
	await page.getByRole("button", { name: "Show older" }).click();
	await expect(rows).toHaveCount(60);
	await expect(page.getByText("The Free plan shows the last 7 days.")).toBeVisible();
	await expect(page.getByRole("button", { name: "Show older" })).toHaveCount(0);

	await page.getByLabel("Show", { exact: true }).selectOption("Only changes");
	await expect(page.getByText("Nothing matches")).toBeVisible();
	await page.getByLabel("Show", { exact: true }).selectOption("Everything");
	await page.getByLabel("Agent", { exact: true }).selectOption("Codex");
	await expect(rows).toHaveCount(1);
	await page.getByLabel("Server", { exact: true }).selectOption("web-1");
	await expect(page.getByText("Nothing matches")).toBeVisible();
	await page.getByRole("button", { name: "Clear the filters" }).click();
	await page.getByLabel("State", { exact: true }).selectOption("Didn't happen");
	await expect(rows).toHaveCount(1);
	// The view is in the address.
	await page.reload();
	await expect(rows).toHaveCount(1);

	// Something new that doesn't fit the filter stays out.
	gate.tell(operation({ summary: "Something else", state: "waiting" }));
	gate.tell(operation({ summary: "Refused just now", state: "refused" }));
	await expect(rows).toHaveCount(2);
	await expect(rows.first()).toContainText("Refused just now");
});

test("undo asks once, says what it does, and opens the new operation", async ({ meet }) => {
	const { page, home, gate } = await start(meet);
	const done = operation({
		summary: "Change 37 rows in shop/public.orders",
		operation: update,
		state: "done",
		decidedBy: "Ann",
		undoable: true,
		plan: { rows: 37 } as Plan,
	});
	const conflict = operation({
		summary: "Undo: Change 2 rows in shop/public.items",
		operation: { kind: "undo", operationId: "gone" },
		state: "failed",
		answer: {
			state: "failed",
			message: "2 rows were changed since, so nothing was restored:\nid 4\nid 9",
		},
		createdAt: Date.now() - 1000,
	});
	gate.operations = [done, conflict];
	await page.goto(`${home}/history`);
	await expect(item(page, "public.items")).toContainText("id 9");
	await expect(item(page, "public.items").getByRole("button")).toHaveCount(0);

	const button = page.getByRole("button", { name: `Undo: ${done.summary}` });
	await button.click();
	const question = page.getByRole("alertdialog");
	await expect(question).toContainText("all 37 rows in orders on web-1");
	await expect(question).toContainText("emails already sent");
	await question.getByRole("button", { name: "Cancel" }).click();
	expect(gate.asked.filter((asked) => asked.startsWith("POST"))).toEqual([]);

	await button.click();
	await question.getByRole("button", { name: "Prepare the undo" }).click();
	await expect(page).toHaveURL(`${home}/approvals/undo-${done.id}`);
	expect(gate.asked.filter((asked) => asked.startsWith("POST"))).toHaveLength(1);
});

test("a lost connection is made again, and what was missed is shown", async ({ meet }) => {
	const { page, home, gate } = await start(meet);
	const asked = operation({ summary: "Delete /srv/old" });
	gate.operations = [asked];
	await page.goto(`${home}/history`);
	await expect(item(page, "/srv/old")).toContainText("Waiting for approval");
	await gate.cut();
	gate.tell({ ...asked, state: "expired", updatedAt: Date.now() + 1 });
	gate.connect();
	await expect(item(page, "/srv/old")).toContainText("Expired");
	gate.tell(operation({ summary: "Live again" }));
	await expect(item(page, "Live again")).toBeVisible();
});

test("text from an agent can't break a list or hide what it is", async ({ meet }) => {
	const { page, home, gate } = await start(meet);
	const long = `Delete /srv/${"very-long-name/".repeat(80)}`;
	gate.operations = [
		operation({ summary: long, askedBy: "A".repeat(80), createdAt: Date.now() - 1000 }),
		operation({ summary: "Delete /srv/\u202Egpj.exe", state: "done" }),
	];
	for (const path of ["", "/history"]) {
		await page.goto(home + path);
		await expect(item(page, "very-long-name")).toBeVisible();
		await expect(item(page, "‹U+202E›gpj.exe")).toBeVisible();
		expect((await item(page, "very-long-name").boundingBox())?.height).toBeLessThan(200);
		await inspect(page, path ? "History" : "Home");
	}
});
